import importlib.util
import json
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent.parent / "plugins" / "pstack-external-seats"

ACCEPTED = (
    "opencode:opencode/glm-5.3-flash-free", "opencode:opencode/deepseek-v4.1-flash-free",
    "pi:opencode-go/deepseek-v4.1-flash", "pi:opencode-go/kimi-k3", "opencode:a.b/c_d",
    "cursor:grok-4.7-high", "cursor:grok-4.7-low-fast", "cursor:auto",
    "codex:gpt-6.1-sol", "agy:gemini-4-neon-high", "dsh:deepseek-official/deepseek-flash",
)
REFUSED = (
    "opencode-go/grok-4.7", "grok-4.7-high", "codex:openai/gpt-5", ":opencode/glm-5.3-flash-free",
    "OPENCODE:a/b", "pi:grok", "opencode:deepseek", "pi:a/", "opencode:/b", "opencode:a/b/c",
    "opencode:a/b c", "opencode:a/b+c", "opencode:a+b/c", "cursor:grok/4.7", "cursor:grok+4.7", "cursor:",
    "cursor:grok 4.7", "cursor:é", "cursor:auto:x", " cursor:auto", "cursor:auto ", "cursor:auto,pi:x/y",
    "agy:google/gemini", "dsh:deepseek-flash", "dsh:", "codex:", "CODEX:gpt-6.1-sol",
)


def runner_accepts(entries):
    spec = importlib.util.spec_from_file_location("seat_runner", PLUGIN / "scripts" / "seat_runner.py")
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    with tempfile.TemporaryDirectory() as tmp:
        prompt = Path(tmp) / "prompt.md"
        prompt.write_text("x")

        def accepts(entry):
            try:
                runner.parse_args(["readonly", entry, tmp, str(prompt), "high"], {})
            except runner.UsageError:
                return False
            return True

        return [accepts(entry) for entry in entries]


def hook_accepts(entries):
    pattern = re.search(r"^ENTRY_RE=('[^']+')$", (PLUGIN / "hooks" / "session-start.sh").read_text(), re.M)[1]
    return [subprocess.run(["sh", "-c", f'printf "%s\\n" "$1" | grep -Ev {pattern}', "sh", entry],
                           capture_output=True, text=True).stdout == "" for entry in entries]


def pane_accepts(entries):
    literal = re.search(r"^const ENTRY = (/.+/[a-z]*)$", (PLUGIN / "hooks" / "seats.tsx").read_text(), re.M)[1]
    script = f"const ENTRY = {literal}; console.log(JSON.stringify(JSON.parse(process.argv[1]).map(e => ENTRY.test(e))))"
    out = subprocess.run(["node", "-e", script, json.dumps(entries)], capture_output=True, text=True, check=True)
    return json.loads(out.stdout)


class SeatEntryShape(unittest.TestCase):
    def assert_answers(self, validator, entries, expected):
        for entry, answer in zip(entries, validator(list(entries))):
            with self.subTest(validator=validator.__name__, entry=entry):
                self.assertEqual(answer, expected)

    def test_the_runner_the_hook_and_the_pane_accept_the_same_entries(self):
        for validator in (runner_accepts, hook_accepts, pane_accepts):
            self.assert_answers(validator, ACCEPTED, True)
            self.assert_answers(validator, REFUSED, False)

    def test_the_runner_and_the_pane_refuse_an_entry_with_a_newline(self):
        for validator in (runner_accepts, pane_accepts):
            self.assert_answers(validator, ("cursor:auto\n", "\ncursor:auto", "pi:a/b\ncursor:auto"), False)


if __name__ == "__main__":
    unittest.main()
