import json
import os
import signal
import stat
import subprocess
import sys
import tempfile
import time
import unittest
import uuid
from pathlib import Path

RUNNER = (Path(__file__).resolve().parent.parent / "plugins" / "pstack-external-seats"
          / "scripts" / "seat_runner.py")

FAKE = f"""#!{sys.executable}
import glob, json, os, subprocess, sys, time
config_dir = os.environ.get("CURSOR_CONFIG_DIR")
config_file = os.path.join(config_dir, "cli-config.json") if config_dir else None
with open(os.environ["FAKE_RECORD"], "w") as f:
    json.dump({{
        "binary": os.path.basename(sys.argv[0]),
        "argv": sys.argv[1:],
        "cwd": os.getcwd(),
        "pwd_env": os.environ.get("PWD"),
        "stdin": sys.stdin.read(),
        "config": os.environ.get("OPENCODE_CONFIG_CONTENT"),
        "cursor_config_dir": config_dir,
        "cursor_config": json.load(open(config_file)) if config_file and os.path.exists(config_file) else None,
        "dsh_patch": open(sys.argv[sys.argv.index("--patch") + 1]).read() if "--patch" in sys.argv else None,
    }}, f)
with open(os.environ["FAKE_RECORD"] + ".calls", "a") as f:
    f.write("call\\n")
behavior = os.environ.get("FAKE_BEHAVIOR", "ok")
lines = os.environ.get("FAKE_STDOUT", "").splitlines(keepends=True)
if behavior.startswith("not-ready-"):
    calls = len(open(os.environ["FAKE_RECORD"] + ".calls").readlines())
    if behavior == "not-ready-always" or calls <= int(behavior.removeprefix("not-ready-")):
        lines = [os.environ["FAKE_NOT_READY"]]
        os.environ["FAKE_EXIT"] = "1"
for line in lines:
    sys.stdout.write(line)
    sys.stdout.flush()
if behavior == "watch-log":
    def seen():
        logs = glob.glob(".seat-events*.jsonl")
        return open(logs[0]).read() if logs else ""
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline and seen() != "".join(lines):
        time.sleep(0.05)
    with open(os.environ["FAKE_RECORD"] + ".log-seen", "w") as f:
        f.write(seen())
if behavior == "hang":
    child = subprocess.Popen(["sleep", "300"])
    with open(os.environ["FAKE_RECORD"] + ".grandchild", "w") as f:
        f.write(str(child.pid))
    time.sleep(300)
sys.exit(int(os.environ.get("FAKE_EXIT", "0")))
"""


def event(kind, **fields):
    return json.dumps({"type": kind, "timestamp": 1, "sessionID": "ses_x", **fields}) + "\n"


def text_event(text):
    return event("text", part={"type": "text", "text": text})


TOOL_EVENT = event("tool_use", part={"type": "tool", "tool": "read",
                                     "state": {"status": "completed", "input": {}, "output": "x"}})
ERROR_EVENT = event("error", error={"type": "provider.no-route", "message": "Model unavailable: opencode/nope"})
# What OpenCode v2.2.5 prints when its server loses the race for a shared database at startup.
NOT_READY_EVENT = json.dumps({"type": "error", "timestamp": 1, "sessionID": "", "error": {
    "type": "unknown", "message": "Standalone server exited before reporting readiness"}}) + "\n"


def cursor_event(kind, **fields):
    return json.dumps({"type": kind, "session_id": "c1", **fields}) + "\n"


def cursor_result(text, is_error=False):
    return cursor_event("result", subtype="success", is_error=is_error, duration_ms=5, result=text)


CURSOR_INIT = cursor_event("system", subtype="init", model="Grok 4.7")
CURSOR_DENIED = cursor_event("tool_call", subtype="completed", call_id="t1", tool_call={"shellToolCall": {
    "args": {"command": "echo x > probe.txt"}, "result": {"permissionDenied": {}}}})
def cursor_assistant(text):
    return cursor_event("assistant", message={"role": "assistant", "content": [{"type": "text", "text": text}]})


CURSOR_ASSISTANT = cursor_assistant("draft")


# Shaped like what codex exec --json, agy --output-format stream-json, and dsh --json printed live.
def codex_message(text):
    return json.dumps({"type": "item.completed", "item": {"id": "item_0", "type": "agent_message", "text": text}}) + "\n"


CODEX_START = json.dumps({"type": "thread.started", "thread_id": "t1"}) + "\n"
CODEX_DONE = json.dumps({"type": "turn.completed", "usage": {"input_tokens": 1, "output_tokens": 1}}) + "\n"
CODEX_FAILED = json.dumps({"type": "turn.failed", "error": {"message": "model not found"}}) + "\n"


def agy_result(response, status="SUCCESS", error=None):
    result = {"conversation_id": "c1", "status": status, "response": response, "num_turns": 1}
    if error is not None:
        result["error"] = error
    return json.dumps({"event": "result", "result": result}) + "\n"


AGY_INIT = json.dumps({"event": "init", "init": {"model": "gemini-4-neon-low"}}) + "\n"


def dsh_final(text, error=None):
    reason = {"kind": "error", "error": error} if error else {"kind": "done"}
    return json.dumps({"type": "final", "sessionId": "session-1", "reason": reason, "text": text}) + "\n"


DSH_STEP = json.dumps({"type": "status", "phase": "step_start", "turn": 1, "step": 1}) + "\n"


def kill_client_groups_carrying(marker):
    pids = subprocess.run(["pgrep", "-f", marker], capture_output=True, text=True).stdout.split()
    for pid in pids:
        os.killpg(int(pid), signal.SIGKILL)
    return pids


class SeatRunner(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        for name in ("opencode", "pi", "cursor-agent", "codex", "agy", "dsh"):
            self.write_fake(self.bin / name)
        self.workdir = self.tmp / "work"
        self.workdir.mkdir()
        self.prompt = self.tmp / "prompt.md"
        self.prompt.write_text("-starts with a dash\nsecond line")
        self.record = self.tmp / "record.json"

    def write_fake(self, path):
        path.write_text(FAKE)
        path.chmod(path.stat().st_mode | stat.S_IXUSR)

    def run_seat(self, mode, entry, effort="high", stdout="", exit_code=0, behavior="ok", env=None, timeout=20):
        full_env = {k: v for k, v in os.environ.items()
                    if k not in ("OPENCODE_BIN", "CURSOR_AGENT_BIN", "CODEX_BIN", "AGY_BIN", "DSH_BIN",
                                 "CURSOR_CONFIG_DIR", "SEAT_TIMEOUT")}
        full_env.update({
            "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            "FAKE_RECORD": str(self.record),
            "FAKE_STDOUT": stdout,
            "FAKE_EXIT": str(exit_code),
            "FAKE_BEHAVIOR": behavior,
            "FAKE_NOT_READY": NOT_READY_EVENT,
            **(env or {}),
        })
        return subprocess.run(
            [str(RUNNER), mode, entry, str(self.workdir), str(self.prompt), effort],
            env=full_env, input="must not reach the seat", capture_output=True, text=True, timeout=timeout,
            check=False,
        )

    def recorded(self):
        return json.loads(self.record.read_text())

    def calls(self):
        return len(Path(str(self.record) + ".calls").read_text().splitlines())

    def assert_cursor_config_removed(self):
        config_dir = self.recorded()["cursor_config_dir"]
        self.assertIsNotNone(config_dir)
        self.assertFalse(Path(config_dir).exists(), config_dir)

    def test_opencode_write_seat_runs_the_write_agent_with_auto_in_the_workdir(self):
        result = self.run_seat("write", "opencode:opencode/glm-5.3-flash-free",
                               stdout=TOOL_EVENT + text_event("draft") + text_event("final answer"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "final answer\n")
        call = self.recorded()
        self.assertEqual(call["binary"], "opencode")
        self.assertEqual(call["argv"], [
            "run", "--standalone", "--format", "json", "-m", "opencode/glm-5.3-flash-free",
            "--agent", "pstack-write", "--auto", "\n-starts with a dash\nsecond line",
        ])
        self.assertEqual(Path(call["cwd"]).resolve(), self.workdir.resolve())
        self.assertEqual(call["pwd_env"], str(self.workdir.resolve()))
        self.assertEqual(call["stdin"], "")
        agents = json.loads(call["config"])["agent"]
        self.assertEqual(agents["pstack-write"]["permission"],
                         {"question": "deny", "task": "deny", "subagent": "deny"})

    def test_opencode_readonly_seat_runs_a_deny_all_writes_agent_without_auto(self):
        result = self.run_seat("readonly", "opencode:opencode/deepseek-v4.1-flash-free",
                               stdout=text_event("looks fine"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "looks fine\n")
        call = self.recorded()
        self.assertIn("--agent", call["argv"])
        self.assertEqual(call["argv"][call["argv"].index("--agent") + 1], "pstack-readonly")
        self.assertNotIn("--auto", call["argv"])
        permission = json.loads(call["config"])["agent"]["pstack-readonly"]["permission"]
        for tool in ("edit", "bash", "task", "subagent", "question", "execute", "webfetch", "websearch"):
            self.assertEqual(permission[tool], "deny", tool)

    def test_an_opencode_prompt_that_does_not_start_with_a_dash_is_passed_as_is(self):
        self.prompt.write_text("# Task\nreview this")
        self.run_seat("readonly", "opencode:opencode/glm-5.3-flash-free", stdout=text_event("ok"))
        self.assertEqual(self.recorded()["argv"][-1], "# Task\nreview this")

    def test_opencode_ignores_effort(self):
        self.run_seat("write", "opencode:opencode/glm-5.3-flash-free", effort="xhigh", stdout=text_event("ok"))
        self.assertNotIn("xhigh", " ".join(self.recorded()["argv"]))

    def test_opencode_events_are_logged_to_the_workdir(self):
        lines = event("step_start", part={}) + TOOL_EVENT + text_event("done")
        self.run_seat("write", "opencode:opencode/glm-5.3-flash-free", stdout=lines)
        self.assertEqual((self.workdir / ".seat-events-opencode-opencode+glm-5.3-flash-free.jsonl").read_text(), lines)

    def test_opencode_events_reach_the_log_while_the_seat_still_runs(self):
        lines = event("step_start", part={}) + TOOL_EVENT
        self.run_seat("write", "opencode:opencode/glm-5.3-flash-free", stdout=lines + text_event("x"),
                      behavior="watch-log")
        self.assertEqual(Path(str(self.record) + ".log-seen").read_text(), lines + text_event("x"))

    def test_an_opencode_error_event_fails_even_when_opencode_exits_zero(self):
        result = self.run_seat("readonly", "opencode:opencode/nope", stdout=text_event("partial") + ERROR_EVENT)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn("Model unavailable: opencode/nope", result.stderr)

    def test_opencode_exit_code_is_passed_through(self):
        result = self.run_seat("readonly", "opencode:opencode/nope", stdout=ERROR_EVENT, exit_code=3)
        self.assertEqual(result.returncode, 3)

    def test_an_opencode_seat_whose_server_did_not_start_is_started_again(self):
        result = self.run_seat("readonly", "opencode:opencode/glm-5.3-flash-free",
                               stdout=text_event("looks fine"), behavior="not-ready-1")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "looks fine\n")
        self.assertEqual(self.calls(), 2)
        self.assertIn("did not start; starting it again", result.stderr)
        self.assertEqual((self.workdir / ".seat-events-opencode-opencode+glm-5.3-flash-free.jsonl").read_text(),
                         text_event("looks fine"))

    def test_an_opencode_seat_that_never_starts_fails_after_three_attempts(self):
        result = self.run_seat("readonly", "opencode:opencode/glm-5.3-flash-free",
                               stdout=text_event("unreached"), behavior="not-ready-always")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertEqual(self.calls(), 3)
        self.assertIn("Standalone server exited before reporting readiness", result.stderr)

    def test_starting_an_opencode_seat_again_stays_within_the_seat_timeout(self):
        started = time.monotonic()
        result = self.run_seat("readonly", "opencode:opencode/glm-5.3-flash-free",
                               behavior="not-ready-always", env={"SEAT_TIMEOUT": "0.3"})
        self.assertLess(time.monotonic() - started, 0.9)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(self.calls(), 1)
        self.assertIn("Standalone server exited before reporting readiness", result.stderr)

    def test_other_opencode_errors_are_not_retried(self):
        result = self.run_seat("readonly", "opencode:opencode/nope", stdout=ERROR_EVENT, exit_code=1)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(self.calls(), 1)

    def test_a_failed_cursor_seat_is_not_retried(self):
        self.run_seat("readonly", "cursor:grok-4.7-high", stdout=NOT_READY_EVENT, exit_code=1)
        self.assertEqual(self.calls(), 1)

    def test_opencode_with_no_text_fails(self):
        result = self.run_seat("readonly", "opencode:opencode/glm-5.3-flash-free", stdout=TOOL_EVENT)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")

    def test_opencode_bin_wins_over_path(self):
        chosen = self.tmp / "elsewhere" / "my-opencode"
        chosen.parent.mkdir()
        self.write_fake(chosen)
        self.run_seat("write", "opencode:opencode/glm-5.3-flash-free", stdout=text_event("ok"),
                      env={"OPENCODE_BIN": str(chosen)})
        self.assertEqual(self.recorded()["binary"], "my-opencode")

    def test_pi_write_seat_passes_thinking_and_prints_pis_text(self):
        result = self.run_seat("write", "pi:opencode-go/grok-4.7", effort="xhigh", stdout="the pi answer\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "the pi answer\n")
        call = self.recorded()
        self.assertEqual(call["binary"], "pi")
        self.assertEqual(call["argv"], [
            "-p", "--no-session", "--no-context-files", "--no-approve", "--model", "opencode-go/grok-4.7",
            "--thinking", "xhigh", "--", "-starts with a dash\nsecond line",
        ])
        self.assertEqual(Path(call["cwd"]).resolve(), self.workdir.resolve())
        self.assertEqual(call["pwd_env"], str(self.workdir.resolve()))
        self.assertEqual(call["stdin"], "")
        self.assertIsNone(call["config"])
        self.assertEqual(list(self.workdir.glob(".seat-events*")), [])

    def test_pi_readonly_seat_limits_tools_and_session_effort_omits_thinking(self):
        result = self.run_seat("readonly", "pi:opencode-go/grok-4.7", effort="session", stdout="ok\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        argv = self.recorded()["argv"]
        self.assertEqual(argv[argv.index("--tools") + 1], "read,grep,find,ls")
        self.assertNotIn("--thinking", argv)

    def test_pi_failure_exit_code_is_passed_through(self):
        result = self.run_seat("write", "pi:opencode-go/grok-4.7", exit_code=1)
        self.assertEqual(result.returncode, 1)

    def test_cursor_write_seat_runs_cursor_agent_in_the_workspace_with_an_empty_deny_list(self):
        # Shaped like a live run: the result event joins the preamble and the answer.
        stdout = (CURSOR_INIT + cursor_assistant("I'll create it, then confirm.")
                  + cursor_assistant("final answer\n") + cursor_result("I'll create it, then confirm.final answer\n"))
        result = self.run_seat("write", "cursor:grok-4.7-high", effort="xhigh", stdout=stdout)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "final answer\n")
        call = self.recorded()
        self.assertEqual(call["binary"], "cursor-agent")
        self.assertEqual(call["argv"], [
            "-p", "--output-format", "stream-json", "--force", "--trust", "--model", "grok-4.7-high",
            "--workspace", str(self.workdir.resolve()), "--", "-starts with a dash\nsecond line",
        ])
        self.assertEqual(Path(call["cwd"]).resolve(), self.workdir.resolve())
        self.assertEqual(call["pwd_env"], str(self.workdir.resolve()))
        self.assertEqual(call["stdin"], "")
        self.assertEqual(call["cursor_config"], {"version": 1, "permissions": {"allow": [], "deny": []}})
        self.assert_cursor_config_removed()

    def test_cursor_readonly_seat_denies_writes_shell_web_fetch_and_mcp(self):
        result = self.run_seat("readonly", "cursor:grok-4.7-low-fast", stdout=cursor_result("looks fine"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "looks fine\n")
        call = self.recorded()
        self.assertEqual(call["cursor_config"]["permissions"],
                         {"allow": [], "deny": ["Write(**)", "Shell(*)", "WebFetch(*)", "Mcp(*:*)"]})
        self.assertIn("--force", call["argv"])
        self.assertNotIn("--mode", call["argv"])
        self.assert_cursor_config_removed()

    def test_cursor_events_are_logged_to_the_workdir(self):
        lines = CURSOR_INIT + CURSOR_DENIED + cursor_result("done")
        self.run_seat("readonly", "cursor:grok-4.7-low-fast", stdout=lines)
        self.assertEqual((self.workdir / ".seat-events-cursor-grok-4.7-low-fast.jsonl").read_text(), lines)

    def test_cursor_events_reach_the_log_while_the_seat_still_runs(self):
        lines = CURSOR_INIT + CURSOR_DENIED + cursor_result("x")
        self.run_seat("write", "cursor:grok-4.7-high", stdout=lines, behavior="watch-log")
        self.assertEqual(Path(str(self.record) + ".log-seen").read_text(), lines)

    def test_two_seats_in_one_workdir_each_log_to_their_own_file(self):
        opencode_lines = event("step_start", part={}) + text_event("opencode done")
        cursor_lines = CURSOR_INIT + CURSOR_DENIED + cursor_result("cursor done")
        self.run_seat("readonly", "opencode:opencode/glm-5.3-flash-free", stdout=opencode_lines)
        self.run_seat("readonly", "cursor:grok-4.7-high", stdout=cursor_lines)
        logs = {path.name: path.read_text() for path in self.workdir.glob(".seat-events*")}
        self.assertEqual(logs, {
            ".seat-events-opencode-opencode+glm-5.3-flash-free.jsonl": opencode_lines,
            ".seat-events-cursor-grok-4.7-high.jsonl": cursor_lines,
        })

    def test_a_cursor_result_marked_as_an_error_fails(self):
        result = self.run_seat("readonly", "cursor:grok-4.7-high",
                               stdout=CURSOR_INIT + cursor_result("quota exceeded", is_error=True))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn("quota exceeded", result.stderr)
        self.assert_cursor_config_removed()

    def test_a_cursor_run_without_a_result_event_fails(self):
        result = self.run_seat("readonly", "cursor:grok-4.7-high", stdout=CURSOR_INIT + CURSOR_ASSISTANT)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")
        self.assertIn("result event", result.stderr)

    def test_a_cursor_exit_code_is_passed_through_even_after_a_result(self):
        result = self.run_seat("write", "cursor:grok-4.7-high", stdout=cursor_result("partial"), exit_code=3)
        self.assertEqual(result.returncode, 3)
        self.assertEqual(result.stdout, "")

    def test_a_cursor_result_with_no_text_fails(self):
        result = self.run_seat("write", "cursor:grok-4.7-high", stdout=cursor_result("  \n"))
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stdout, "")

    def test_cursor_agent_bin_wins_over_path(self):
        chosen = self.tmp / "elsewhere" / "my-cursor-agent"
        chosen.parent.mkdir()
        self.write_fake(chosen)
        self.run_seat("write", "cursor:grok-4.7-high", stdout=cursor_result("ok"),
                      env={"CURSOR_AGENT_BIN": str(chosen)})
        self.assertEqual(self.recorded()["binary"], "my-cursor-agent")

    def test_a_missing_cursor_agent_exits_2(self):
        empty = self.tmp / "empty-bin"
        empty.mkdir()
        python_dir = str(Path(sys.executable).parent)
        result = self.run_seat("write", "cursor:grok-4.7-high", env={
            "PATH": os.pathsep.join([str(empty), python_dir, "/usr/bin", "/bin"]), "HOME": str(self.tmp)})
        self.assertEqual(result.returncode, 2)
        self.assertIn("cursor-agent not found", result.stderr)
        self.assertFalse(self.record.exists())

    def test_a_hung_cursor_seat_times_out_and_its_config_is_removed(self):
        result = self.run_seat("readonly", "cursor:grok-4.7-high", behavior="hang", env={"SEAT_TIMEOUT": "1"})
        self.assertEqual(result.returncode, 124)
        self.assert_cursor_config_removed()

    def test_a_stopped_cursor_seat_exits_with_the_signal_and_its_config_is_removed(self):
        env = {k: v for k, v in os.environ.items() if k not in ("CURSOR_AGENT_BIN", "SEAT_TIMEOUT")}
        env.update({"PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}", "FAKE_RECORD": str(self.record),
                    "FAKE_BEHAVIOR": "hang"})
        proc = subprocess.Popen([str(RUNNER), "write", "cursor:grok-4.7-high", str(self.workdir),
                                 str(self.prompt), "high"], env=env, stdin=subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        grandchild_file = Path(str(self.record) + ".grandchild")
        deadline = time.monotonic() + 10
        while not grandchild_file.exists() and time.monotonic() < deadline:
            time.sleep(0.05)
        proc.send_signal(signal.SIGTERM)
        self.assertEqual(proc.wait(timeout=10), 128 + signal.SIGTERM)
        proc.stdout.close()
        proc.stderr.close()
        self.assert_cursor_config_removed()
        grandchild = int(grandchild_file.read_text())
        deadline = time.monotonic() + 5
        while True:
            try:
                os.kill(grandchild, 0)
            except ProcessLookupError:
                break
            if time.monotonic() > deadline:
                os.kill(grandchild, signal.SIGKILL)
                self.fail(f"grandchild {grandchild} survived the stop")
            time.sleep(0.05)

    def test_a_hung_seat_is_killed_with_its_process_group_at_the_timeout(self):
        started = time.monotonic()
        result = self.run_seat("write", "opencode:opencode/glm-5.3-flash-free", behavior="hang",
                               env={"SEAT_TIMEOUT": "1"})
        self.assertEqual(result.returncode, 124)
        self.assertLess(time.monotonic() - started, 15)
        self.assertIn("exceeded", result.stderr)
        grandchild = int(Path(str(self.record) + ".grandchild").read_text())
        deadline = time.monotonic() + 5
        while True:
            try:
                os.kill(grandchild, 0)
            except ProcessLookupError:
                break
            if time.monotonic() > deadline:
                os.kill(grandchild, 9)
                self.fail(f"grandchild {grandchild} survived the timeout")
            time.sleep(0.05)

    def test_a_seat_whose_log_cannot_be_opened_stops_its_client_and_fails_in_one_line(self):
        marker = f"seat-log-{uuid.uuid4().hex}"
        self.prompt.write_text(marker)
        self.addCleanup(self.workdir.chmod, 0o755)
        self.addCleanup(kill_client_groups_carrying, marker)
        for case, workdir_mode, model in (("read-only workdir", 0o555, "opencode/glm-5.3-flash-free"),
                                          ("name too long", 0o755, "opencode/" + "m" * 240)):
            with self.subTest(case=case):
                self.workdir.chmod(workdir_mode)
                result = self.run_seat("readonly", f"opencode:{model}", behavior="hang",
                                       env={"SEAT_TIMEOUT": "60"}, timeout=10)
                self.assertEqual(result.returncode, 1)
                self.assertNotIn("Traceback", result.stderr)
                self.assertEqual(len(result.stderr.splitlines()), 1, result.stderr)
                self.assertEqual(kill_client_groups_carrying(marker), [], "the client outlived the runner")

    def test_codex_write_seat_sandboxes_writes_to_the_workdir_and_passes_effort(self):
        result = self.run_seat("write", "codex:gpt-6.1-sol", effort="xhigh",
                               stdout=CODEX_START + codex_message("draft") + codex_message("final answer") + CODEX_DONE)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "final answer\n")
        call = self.recorded()
        self.assertEqual(call["binary"], "codex")
        self.assertEqual(call["argv"], [
            "exec", "--ephemeral", "--skip-git-repo-check", "--json", "-s", "workspace-write",
            "-C", str(self.workdir.resolve()), "-m", "gpt-6.1-sol", "-c", 'approval_policy="never"',
            "-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
            "-c", "sandbox_workspace_write.exclude_slash_tmp=true",
            "-c", 'model_reasoning_effort="xhigh"', "--", "-starts with a dash\nsecond line",
        ])
        self.assertEqual(call["stdin"], "")

    def test_codex_readonly_seat_uses_the_read_only_sandbox_and_session_effort_omits_it(self):
        result = self.run_seat("readonly", "codex:gpt-6-luna", effort="session", stdout=codex_message("looks fine"))
        self.assertEqual(result.returncode, 0, result.stderr)
        argv = self.recorded()["argv"]
        self.assertEqual(argv[argv.index("-s") + 1], "read-only")
        self.assertFalse(any(a.startswith("model_reasoning_effort") for a in argv))

    def test_a_failed_codex_turn_fails_even_when_codex_exits_zero(self):
        result = self.run_seat("readonly", "codex:nope", stdout=CODEX_START + CODEX_FAILED)
        self.assertEqual(result.returncode, 1)
        self.assertIn("codex:nope: turn failed: model not found", result.stderr)

    def test_codex_events_are_logged_to_the_workdir(self):
        lines = CODEX_START + codex_message("done") + CODEX_DONE
        self.run_seat("readonly", "codex:gpt-6.1-sol", stdout=lines)
        self.assertEqual((self.workdir / ".seat-events-codex-gpt-6.1-sol.jsonl").read_text(), lines)

    def test_agy_write_seat_skips_prompts_in_the_sandbox_and_attaches_the_prompt(self):
        result = self.run_seat("write", "agy:gemini-4-neon-high", effort="max",
                               stdout=AGY_INIT + agy_result("final answer\n"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "final answer\n")
        call = self.recorded()
        self.assertEqual(call["binary"], "agy")
        self.assertEqual(call["argv"], [
            "--output-format", "stream-json", "--model", "gemini-4-neon-high",
            "--dangerously-skip-permissions", "--sandbox", "--disable-slash-commands",
            "--print=-starts with a dash\nsecond line",
        ])
        self.assertEqual(Path(call["cwd"]).resolve(), self.workdir.resolve())

    def test_agy_readonly_seat_runs_in_plan_mode_with_slash_commands_on(self):
        result = self.run_seat("readonly", "agy:gemini-4-neon-low", stdout=agy_result("looks fine"))
        self.assertEqual(result.returncode, 0, result.stderr)
        argv = self.recorded()["argv"]
        self.assertEqual(argv[argv.index("--mode") + 1], "plan")
        self.assertNotIn("--disable-slash-commands", argv)
        self.assertNotIn("--dangerously-skip-permissions", argv)

    def test_an_agy_result_that_is_not_a_success_fails(self):
        result = self.run_seat("readonly", "agy:gemini-4-neon-low",
                               stdout=agy_result("", status="ERROR", error="Individual quota reached."))
        self.assertEqual(result.returncode, 1)
        self.assertIn("result status ERROR: Individual quota reached.", result.stderr)

    def test_an_agy_run_without_a_result_event_fails(self):
        result = self.run_seat("readonly", "agy:gemini-4-neon-low", stdout=AGY_INIT)
        self.assertEqual(result.returncode, 1)
        self.assertIn("ended without a result event", result.stderr)

    def test_dsh_write_seat_patches_in_the_model_and_writes_only_the_workspace(self):
        result = self.run_seat("write", "dsh:deepseek-official/deepseek-pro",
                               stdout=DSH_STEP + dsh_final("final answer"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout, "final answer\n")
        call = self.recorded()
        self.assertEqual(call["binary"], "dsh")
        patch = call["argv"][call["argv"].index("--patch") + 1]
        self.assertEqual(call["argv"], [
            "--profile", "headless", "--patch", patch, "--json", "--permission-mode", "workspace-write",
            "--approval-policy", "never", "--", "-starts with a dash\nsecond line",
        ])
        self.assertEqual(call["dsh_patch"], "- id: agent-default-model\n  config:\n"
                                            "    provider: deepseek-official\n    model: deepseek-pro\n")
        self.assertFalse(Path(patch).exists(), patch)

    def test_a_dsh_seat_on_a_pi_ai_provider_adds_that_route(self):
        self.run_seat("readonly", "dsh:opencode-go/deepseek-v4.1-flash", stdout=dsh_final("looks fine"))
        self.assertEqual(self.recorded()["dsh_patch"], (
            "- id: agent-default-model\n  config:\n    provider: opencode-go\n    model: deepseek-v4.1-flash\n"
            "- insert:\n    - id: llm-pi-ai-seat\n      name: '@deepseek-ai/dsh-llm-pi-ai/provider'\n"
            "      config:\n        provider: opencode-go\n"))

    def test_dsh_readonly_seat_uses_the_read_only_preset(self):
        self.run_seat("readonly", "dsh:deepseek-official/deepseek-flash", stdout=dsh_final("looks fine"))
        argv = self.recorded()["argv"]
        self.assertEqual(argv[argv.index("--permission-mode") + 1], "read-only")

    def test_a_dsh_run_that_ends_in_an_error_reports_its_code(self):
        error = {"message": "no API key for provider route", "code": "MISSING_CREDENTIAL"}
        result = self.run_seat("readonly", "dsh:deepseek-official/deepseek-flash", stdout=dsh_final("", error=error),
                               exit_code=1)
        self.assertEqual(result.returncode, 1)
        self.assertIn("MISSING_CREDENTIAL: no API key for provider route", result.stderr)

    def test_malformed_entries_exit_2_without_running_anything(self):
        for entry in ("opencode/glm-5.3-flash-free", "codex:openai/gpt", "pi:grok", "opencode:a/b c",
                      "cursor:grok/4.7", "cursor:", "cursor:grok 4.7", "grok-4.7-high", "cursor:auto\n"):
            with self.subTest(entry=entry):
                result = self.run_seat("write", entry)
                self.assertEqual(result.returncode, 2)
                self.assertIn(entry, result.stderr)
                self.assertFalse(self.record.exists())

    def test_a_model_id_with_a_plus_exits_2_so_no_two_entries_share_a_log(self):
        for entry in ("opencode:a/b+c", "opencode:a+b/c"):
            with self.subTest(entry=entry):
                result = self.run_seat("readonly", entry)
                self.assertEqual(result.returncode, 2)
                self.assertFalse(self.record.exists())

    def test_an_unknown_mode_exits_2(self):
        result = self.run_seat("review", "pi:opencode-go/grok-4.7")
        self.assertEqual(result.returncode, 2)
        self.assertFalse(self.record.exists())


if __name__ == "__main__":
    unittest.main()
