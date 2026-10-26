import json
import os
import stat
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path

RUNNER = (Path(__file__).resolve().parent.parent / "plugins" / "pstack-external-seats"
          / "scripts" / "seat_runner.py")

FAKE = f"""#!{sys.executable}
import json, os, subprocess, sys, time
with open(os.environ["FAKE_RECORD"], "w") as f:
    json.dump({{
        "binary": os.path.basename(sys.argv[0]),
        "argv": sys.argv[1:],
        "cwd": os.getcwd(),
        "pwd_env": os.environ.get("PWD"),
        "stdin": sys.stdin.read(),
        "config": os.environ.get("OPENCODE_CONFIG_CONTENT"),
    }}, f)
behavior = os.environ.get("FAKE_BEHAVIOR", "ok")
lines = os.environ.get("FAKE_STDOUT", "").splitlines(keepends=True)
for line in lines:
    sys.stdout.write(line)
    sys.stdout.flush()
if behavior == "watch-log":
    log = os.path.join(os.getcwd(), ".seat-events.jsonl")
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        if os.path.exists(log) and open(log).read() == "".join(lines):
            break
        time.sleep(0.05)
    with open(os.environ["FAKE_RECORD"] + ".log-seen", "w") as f:
        f.write(open(log).read() if os.path.exists(log) else "")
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


class SeatRunner(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.tmp = Path(tmp.name)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        for name in ("opencode", "pi"):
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
        full_env = {k: v for k, v in os.environ.items() if k not in ("OPENCODE_BIN", "SEAT_TIMEOUT")}
        full_env.update({
            "PATH": f"{self.bin}{os.pathsep}{os.environ['PATH']}",
            "FAKE_RECORD": str(self.record),
            "FAKE_STDOUT": stdout,
            "FAKE_EXIT": str(exit_code),
            "FAKE_BEHAVIOR": behavior,
            **(env or {}),
        })
        return subprocess.run(
            [str(RUNNER), mode, entry, str(self.workdir), str(self.prompt), effort],
            env=full_env, input="must not reach the seat", capture_output=True, text=True, timeout=timeout,
            check=False,
        )

    def recorded(self):
        return json.loads(self.record.read_text())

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
        self.assertEqual((self.workdir / ".seat-events.jsonl").read_text(), lines)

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
        self.assertFalse((self.workdir / ".seat-events.jsonl").exists())

    def test_pi_readonly_seat_limits_tools_and_session_effort_omits_thinking(self):
        result = self.run_seat("readonly", "pi:opencode-go/grok-4.7", effort="session", stdout="ok\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        argv = self.recorded()["argv"]
        self.assertEqual(argv[argv.index("--tools") + 1], "read,grep,find,ls")
        self.assertNotIn("--thinking", argv)

    def test_pi_failure_exit_code_is_passed_through(self):
        result = self.run_seat("write", "pi:opencode-go/grok-4.7", exit_code=1)
        self.assertEqual(result.returncode, 1)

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

    def test_malformed_entries_exit_2_without_running_anything(self):
        for entry in ("opencode/glm-5.3-flash-free", "codex:openai/gpt", "pi:grok", "opencode:a/b c"):
            with self.subTest(entry=entry):
                result = self.run_seat("write", entry)
                self.assertEqual(result.returncode, 2)
                self.assertIn(entry, result.stderr)
                self.assertFalse(self.record.exists())

    def test_an_unknown_mode_exits_2(self):
        result = self.run_seat("review", "pi:opencode-go/grok-4.7")
        self.assertEqual(result.returncode, 2)
        self.assertFalse(self.record.exists())


if __name__ == "__main__":
    unittest.main()
