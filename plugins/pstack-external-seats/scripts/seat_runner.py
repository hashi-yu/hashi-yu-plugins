#!/usr/bin/env python3
"""Runs one external pstack seat on OpenCode, Pi, DeepSeek Harness, the Cursor CLI, Codex, or Antigravity. See hooks/external-seats.md in this plugin.

usage: seat_runner.py <write|readonly> <opencode|pi|dsh:provider/model or cursor|codex|agy:model> <workdir> <prompt-file> <effort>
"""
import json
import os
import random
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
from dataclasses import dataclass
from pathlib import Path

ENTRY = re.compile(r"^(?:(opencode|pi|dsh):([A-Za-z0-9._-]+/[A-Za-z0-9._-]+)|(cursor|codex|agy):([A-Za-z0-9._-]+))$")
ENTRY_FORMS = "opencode:provider/model, pi:provider/model, dsh:provider/model, cursor:model, codex:model, or agy:model"
MODES = ("write", "readonly")
DEFAULT_TIMEOUT = 1800
START_ATTEMPTS = 3

OPENCODE_AGENTS = {
    "readonly": ("pstack-readonly", {
        "edit": "deny", "bash": "deny", "task": "deny", "subagent": "deny", "question": "deny",
        "execute": "deny", "webfetch": "deny", "websearch": "deny",
    }),
    "write": ("pstack-write", {"question": "deny", "task": "deny", "subagent": "deny"}),
}

CURSOR_DENY = {
    "readonly": ["Write(**)", "Shell(*)", "WebFetch(*)", "Mcp(*:*)"],
    "write": [],
}


@dataclass(frozen=True)
class Seat:
    mode: str
    runner: str
    model: str
    workdir: Path
    prompt: str
    effort: str
    timeout: float


class UsageError(Exception):
    pass


class SeatFailed(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def parse_args(argv, env):
    if len(argv) != 5:
        raise UsageError(__doc__.strip().splitlines()[-1])
    mode, entry, workdir, prompt_file, effort = argv
    if mode not in MODES:
        raise UsageError(f"mode must be write or readonly, got: {mode}")
    match = ENTRY.fullmatch(entry)
    if not match:
        raise UsageError(
            f"entry must look like {ENTRY_FORMS}, got: {entry}")
    if not Path(workdir).is_dir():
        raise UsageError(f"workdir is not a directory: {workdir}")
    try:
        prompt = Path(prompt_file).read_text()
    except OSError as err:
        raise UsageError(f"cannot read prompt file: {err}") from err
    try:
        timeout = float(env.get("SEAT_TIMEOUT", DEFAULT_TIMEOUT))
    except ValueError as err:
        raise UsageError(f"SEAT_TIMEOUT must be a number of seconds: {err}") from err
    runner, model = (match[1], match[2]) if match[1] else (match[3], match[4])
    return Seat(mode, runner, model, Path(workdir), prompt, effort, timeout)


def find_binary(env_var, name, fallback):
    for candidate in (os.environ.get(env_var), shutil.which(name), str(Path.home() / fallback)):
        if candidate and os.access(candidate, os.X_OK):
            return candidate
    raise UsageError(f"{name} not found in ${env_var}, on PATH, or at ~/{fallback}")


def pi_command(seat, _scratch):
    args = ["pi", "-p", "--no-session", "--no-context-files", "--no-approve", "--model", seat.model]
    if seat.mode == "readonly":
        args += ["--tools", "read,grep,find,ls"]
    if seat.effort != "session":
        args += ["--thinking", seat.effort]
    return args + ["--", seat.prompt], {}


def read_pi_output(stdout, _seat):
    return stdout.read(), []


def events_file(seat):
    return seat.workdir / f".seat-events-{seat.runner}-{seat.model.replace('/', '+')}.jsonl"


def logged_events(stdout, seat):
    with open(events_file(seat), "w") as log:
        for line in iter(stdout.readline, ""):
            log.write(line)
            log.flush()
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


# OpenCode's model#variant names differ per model and are unmeasured, so effort is ignored here.
def opencode_command(seat, _scratch):
    agent, permission = OPENCODE_AGENTS[seat.mode]
    config = {"agent": {agent: {
        "mode": "primary", "description": f"{seat.mode} seat for pstack panels", "permission": permission,
    }}}
    args = [find_binary("OPENCODE_BIN", "opencode", ".opencode/bin/opencode"), "run", "--standalone", "--format", "json", "-m", seat.model, "--agent", agent]
    if seat.mode == "write":
        args.append("--auto")
    # opencode run sends the message twice when it follows "--", and reads a message that
    # starts with "-" as a flag, so a leading newline stands in for "--".
    prompt = "\n" + seat.prompt if seat.prompt.startswith("-") else seat.prompt
    return args + [prompt], {"OPENCODE_CONFIG_CONTENT": json.dumps(config)}


def read_opencode_events(stdout, seat):
    final_text, errors = "", []
    for event in logged_events(stdout, seat):
        if event.get("type") == "text":
            final_text = event.get("part", {}).get("text", "")
        elif event.get("type") == "error":
            error = event.get("error", {})
            errors.append(f"{error.get('type', 'error')}: {error.get('message', '')}")
    return final_text, errors


# Two clients that start together open one SQLite database, and the one that loses the race
# for it exits with this error before it makes a session or calls the model, so starting it
# again is safe. A seat with its own database would lose an `opencode auth login`,
# which OpenCode v2 keeps in that database.
OPENCODE_NOT_READY = "Standalone server exited before reporting readiness"


def opencode_not_started(final_text, errors):
    return not final_text and bool(errors) and all(e.endswith(OPENCODE_NOT_READY) for e in errors)


# Cursor model IDs carry the effort in their name, so effort is ignored here. The CLI reads
# its permissions from $CURSOR_CONFIG_DIR/cli-config.json and rewrites that file, so each run
# gets its own directory; the login lives elsewhere and survives the switch. An empty deny
# list also keeps the owner's own ~/.cursor/cli-config.json rules out of a write seat.
def cursor_command(seat, scratch):
    config_dir = scratch / "cursor-config"
    config_dir.mkdir()
    config = {"version": 1, "permissions": {"allow": [], "deny": CURSOR_DENY[seat.mode]}}
    (config_dir / "cli-config.json").write_text(json.dumps(config))
    args = [find_binary("CURSOR_AGENT_BIN", "cursor-agent", ".local/bin/cursor-agent"),
            "-p", "--output-format", "stream-json", "--force", "--trust",
            "--model", seat.model, "--workspace", str(seat.workdir.resolve()), "--", seat.prompt]
    return args, {"CURSOR_CONFIG_DIR": str(config_dir)}


# The result event's text joins every assistant message with no separator, preamble
# included, so the final answer is the last assistant message.
def read_cursor_events(stdout, seat):
    result, last_text = None, ""
    for event in logged_events(stdout, seat):
        if event.get("type") == "assistant":
            content = (event.get("message") or {}).get("content") or []
            last_text = "".join(c.get("text", "") for c in content if c.get("type") == "text") or last_text
        elif event.get("type") == "result":
            result = event
    if result is None:
        return "", ["ended without a result event"]
    if result.get("is_error"):
        return "", [f"result event reported an error: {result.get('result', '')}"]
    return last_text or result.get("result", ""), []


# Codex's workspace-write sandbox also opens /tmp and $TMPDIR, so a seat whose workdir sits under
# either could write beside it; both are closed. A write seat leaves commits to Claude, because a
# worktree's git directory lies outside the workdir.
def codex_command(seat, _scratch):
    sandbox = "workspace-write" if seat.mode == "write" else "read-only"
    args = [find_binary("CODEX_BIN", "codex", ".local/bin/codex"), "exec", "--ephemeral", "--skip-git-repo-check",
            "--json", "-s", sandbox, "-C", str(seat.workdir.resolve()), "-m", seat.model,
            "-c", 'approval_policy="never"',
            "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
            "-c", "sandbox_workspace_write.exclude_slash_tmp=true"]
    if seat.effort != "session":
        args += ["-c", f'model_reasoning_effort="{seat.effort}"']
    return args + ["--", seat.prompt], {}


def read_codex_events(stdout, seat):
    final_text, errors = "", []
    for event in logged_events(stdout, seat):
        kind = event.get("type")
        item = event.get("item") or {}
        if kind == "item.completed" and item.get("type") == "agent_message":
            final_text = item.get("text", "")
        elif kind == "error":
            errors.append(f"error: {event.get('message', '')}")
        elif kind == "turn.failed":
            errors.append(f"turn failed: {(event.get('error') or {}).get('message', '')}")
    return final_text, errors


# Antigravity model IDs carry the effort in their name, so effort is ignored here. Plan mode
# leaves the workdir untouched; a write seat skips the permission prompts it could not answer.
def agy_command(seat, _scratch):
    args = [find_binary("AGY_BIN", "agy", ".local/bin/agy"), "--output-format", "stream-json", "--model", seat.model]
    # Plan mode is a slash command, so a readonly seat keeps slash command expansion on.
    if seat.mode == "write":
        args += ["--dangerously-skip-permissions", "--sandbox", "--disable-slash-commands"]
    else:
        args += ["--mode", "plan"]
    # -p reads the next argument as its prompt even when it starts with "-", so it is attached with "=".
    return args + [f"--print={seat.prompt}"], {}


def read_agy_events(stdout, seat):
    result = None
    for event in logged_events(stdout, seat):
        if event.get("event") == "result":
            result = event.get("result") or {}
    if result is None:
        return "", ["ended without a result event"]
    if result.get("status") != "SUCCESS":
        return "", [f"result status {result.get('status')}: {result.get('error', '')}"]
    return result.get("response", ""), []


# DeepSeek Harness takes its model from a profile layer, not a flag, so each run gets a patch.
# Its effort is part of the profile too, so effort is ignored here. DeepSeek's own route belongs to
# dsh-llm-deepseek; any other provider is a pi-ai route, such as opencode-go, which the patch adds
# as a provider row so that pi-ai finds its key in that provider's own variable (OPENCODE_API_KEY).
DSH_NATIVE = "deepseek-official"


def dsh_patch(provider, model):
    patch = f"- id: agent-default-model\n  config:\n    provider: {provider}\n    model: {model}\n"
    if provider != DSH_NATIVE:
        patch += ("- insert:\n    - id: llm-pi-ai-seat\n      name: '@deepseek-ai/dsh-llm-pi-ai/provider'\n"
                  f"      config:\n        provider: {provider}\n")
    return patch


def dsh_command(seat, scratch):
    patch = scratch / "dsh-model.yml"
    patch.write_text(dsh_patch(*seat.model.split("/", 1)))
    mode = "workspace-write" if seat.mode == "write" else "read-only"
    args = [find_binary("DSH_BIN", "dsh", ".local/bin/dsh"), "--profile", "headless", "--patch", str(patch),
            "--json", "--permission-mode", mode, "--approval-policy", "never"]
    return args + ["--", seat.prompt], {}


def read_dsh_events(stdout, seat):
    final = None
    for event in logged_events(stdout, seat):
        if event.get("type") == "final":
            final = event
    if final is None:
        return "", ["ended without a final event"]
    reason = final.get("reason") or {}
    if reason.get("kind") == "error":
        error = reason.get("error") or {}
        return "", [f"{error.get('code', 'error')}: {error.get('message', '')}"]
    return final.get("text", ""), []


RUNNERS = {
    "pi": (pi_command, read_pi_output, None),
    "opencode": (opencode_command, read_opencode_events, opencode_not_started),
    "cursor": (cursor_command, read_cursor_events, None),
    "codex": (codex_command, read_codex_events, None),
    "agy": (agy_command, read_agy_events, None),
    "dsh": (dsh_command, read_dsh_events, None),
}


def kill_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    # macOS answers EPERM, not ESRCH, when every process left in the group is a zombie.
    except (ProcessLookupError, PermissionError):
        pass


def start_once(seat, scratch, command, read_output, name, timeout):
    argv, extra_env = command(seat, scratch)
    # A new session puts the child and anything it spawns (opencode --standalone starts a
    # server) in one process group, so a timeout or a stop can kill all of it. OpenCode
    # takes its project directory from $PWD, not from the real working directory.
    env = {**os.environ, **extra_env, "PWD": str(seat.workdir.resolve())}
    try:
        proc = subprocess.Popen(
            argv, cwd=seat.workdir, env=env, stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE, text=True, start_new_session=True,
        )
    except OSError as err:
        print(f"seat_runner.py: cannot start {argv[0]}: {err}", file=sys.stderr)
        raise SeatFailed(127) from err

    def stop(signum, _frame):
        kill_group(proc)
        sys.exit(128 + signum)

    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(signum, stop)

    timed_out = threading.Event()

    def expire():
        timed_out.set()
        kill_group(proc)

    timer = threading.Timer(timeout, expire)
    timer.start()
    try:
        final_text, errors = read_output(proc.stdout, seat)
        returncode = proc.wait()
    except OSError as err:
        print(f"seat_runner.py: {name}: cannot write its event log: {err}", file=sys.stderr)
        raise SeatFailed(1) from err
    finally:
        timer.cancel()
        if proc.returncode is None:
            kill_group(proc)
            proc.wait()

    if timed_out.is_set():
        print(f"seat_runner.py: {name} exceeded {seat.timeout:g}s; killed its process group", file=sys.stderr)
        raise SeatFailed(124)
    return returncode, final_text, errors


def run(seat, scratch):
    command, read_output, not_started = RUNNERS[seat.runner]
    name = f"{seat.runner}:{seat.model}"
    deadline = time.monotonic() + seat.timeout
    for attempt in range(1, START_ATTEMPTS + 1):
        returncode, final_text, errors = start_once(
            seat, scratch, command, read_output, name, deadline - time.monotonic())
        if attempt == START_ATTEMPTS or not (not_started and not_started(final_text, errors)):
            break
        delay = random.uniform(0.5, 2)
        if time.monotonic() + delay >= deadline:
            break
        print(f"seat_runner.py: {name} did not start; starting it again in {delay:.1f}s", file=sys.stderr)
        time.sleep(delay)
    for error in errors:
        print(f"seat_runner.py: {name}: {error}", file=sys.stderr)
    if returncode != 0:
        return 128 - returncode if returncode < 0 else returncode
    if errors:
        return 1
    if not final_text.strip():
        print(f"seat_runner.py: {name} returned no text", file=sys.stderr)
        return 1
    print(final_text.rstrip("\n"))
    return 0


def main():
    try:
        # The signal handler exits through SystemExit, so this directory goes on every exit path.
        with tempfile.TemporaryDirectory(prefix="seat-") as scratch:
            return run(parse_args(sys.argv[1:], os.environ), Path(scratch))
    except UsageError as err:
        print(f"seat_runner.py: {err}", file=sys.stderr)
        return 2
    except SeatFailed as failed:
        return failed.code


if __name__ == "__main__":
    sys.exit(main())
