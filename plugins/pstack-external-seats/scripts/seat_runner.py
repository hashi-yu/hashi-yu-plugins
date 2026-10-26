#!/usr/bin/env python3
"""Runs one external pstack panel seat on OpenCode or Pi. See hooks/external-seats.md in this plugin.

usage: seat_runner.py <write|readonly> <runner:provider/model> <workdir> <prompt-file> <effort>
"""
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import threading
from dataclasses import dataclass
from pathlib import Path

ENTRY = re.compile(r"^(opencode|pi):([A-Za-z0-9._-]+/[A-Za-z0-9._-]+)$")
MODES = ("write", "readonly")
DEFAULT_TIMEOUT = 1800
EVENTS_FILE = ".seat-events.jsonl"

OPENCODE_AGENTS = {
    "readonly": ("pstack-readonly", {
        "edit": "deny", "bash": "deny", "task": "deny", "subagent": "deny", "question": "deny",
        "execute": "deny", "webfetch": "deny", "websearch": "deny",
    }),
    "write": ("pstack-write", {"question": "deny", "task": "deny", "subagent": "deny"}),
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


def parse_args(argv, env):
    if len(argv) != 5:
        raise UsageError(__doc__.strip().splitlines()[-1])
    mode, entry, workdir, prompt_file, effort = argv
    if mode not in MODES:
        raise UsageError(f"mode must be write or readonly, got: {mode}")
    match = ENTRY.match(entry)
    if not match:
        raise UsageError(f"entry must look like opencode:provider/model or pi:provider/model, got: {entry}")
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
    return Seat(mode, match[1], match[2], Path(workdir), prompt, effort, timeout)


def opencode_binary():
    candidates = [os.environ.get("OPENCODE_BIN"), shutil.which("opencode"),
                  str(Path.home() / ".opencode" / "bin" / "opencode")]
    for candidate in candidates:
        if candidate and os.access(candidate, os.X_OK):
            return candidate
    raise UsageError("opencode not found in $OPENCODE_BIN, on PATH, or at ~/.opencode/bin/opencode")


def pi_command(seat):
    args = ["pi", "-p", "--no-session", "--no-context-files", "--no-approve", "--model", seat.model]
    if seat.mode == "readonly":
        args += ["--tools", "read,grep,find,ls"]
    if seat.effort != "session":
        args += ["--thinking", seat.effort]
    return args + ["--", seat.prompt], {}


def read_pi_output(stdout, _seat):
    return stdout.read(), []


# OpenCode's model#variant names differ per model and are unmeasured, so effort is ignored here.
def opencode_command(seat):
    agent, permission = OPENCODE_AGENTS[seat.mode]
    config = {"agent": {agent: {
        "mode": "primary", "description": f"{seat.mode} seat for pstack panels", "permission": permission,
    }}}
    args = [opencode_binary(), "run", "--standalone", "--format", "json", "-m", seat.model, "--agent", agent]
    if seat.mode == "write":
        args.append("--auto")
    # opencode run sends the message twice when it follows "--", and reads a message that
    # starts with "-" as a flag, so a leading newline stands in for "--".
    prompt = "\n" + seat.prompt if seat.prompt.startswith("-") else seat.prompt
    return args + [prompt], {"OPENCODE_CONFIG_CONTENT": json.dumps(config)}


def read_opencode_events(stdout, seat):
    final_text, errors = "", []
    with open(seat.workdir / EVENTS_FILE, "w") as log:
        for line in iter(stdout.readline, ""):
            log.write(line)
            log.flush()
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if event.get("type") == "text":
                final_text = event.get("part", {}).get("text", "")
            elif event.get("type") == "error":
                error = event.get("error", {})
                errors.append(f"{error.get('type', 'error')}: {error.get('message', '')}")
    return final_text, errors


RUNNERS = {
    "pi": (pi_command, read_pi_output),
    "opencode": (opencode_command, read_opencode_events),
}


def kill_group(proc):
    try:
        os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass


def run(seat):
    command, read_output = RUNNERS[seat.runner]
    argv, extra_env = command(seat)
    name = f"{seat.runner}:{seat.model}"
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
        return 127

    def stop(signum, _frame):
        kill_group(proc)
        sys.exit(128 + signum)

    for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGHUP):
        signal.signal(signum, stop)

    timed_out = threading.Event()

    def expire():
        timed_out.set()
        kill_group(proc)

    timer = threading.Timer(seat.timeout, expire)
    timer.start()
    try:
        final_text, errors = read_output(proc.stdout, seat)
        returncode = proc.wait()
    finally:
        timer.cancel()

    if timed_out.is_set():
        print(f"seat_runner.py: {name} exceeded {seat.timeout:g}s; killed its process group", file=sys.stderr)
        return 124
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
        return run(parse_args(sys.argv[1:], os.environ))
    except UsageError as err:
        print(f"seat_runner.py: {err}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
