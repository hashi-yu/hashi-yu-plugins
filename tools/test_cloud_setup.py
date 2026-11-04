import os
import re
import subprocess
import tempfile
import unittest
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
PLUGIN = TOOLS.parent / "plugins" / "pstack-external-seats"
SHEET = "# pstack model configuration\n\nfeature, refactoring: opus\n"


def build(config_dir):
    env = {k: v for k, v in os.environ.items() if k != "CLAUDE_PLUGIN_OPTION_EXTERNAL_MODELS"}
    env["CLAUDE_CONFIG_DIR"] = str(config_dir)
    return subprocess.run(["python3", str(TOOLS / "cloud_setup.py")],
                          env=env, capture_output=True, text=True, check=False)


def heredoc(script, delimiter):
    return re.search(rf"<<'{delimiter}'\n(.*?)\n{delimiter}\n", script, re.S)[1]


class CloudSetup(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.config_dir = Path(directory.name)
        (self.config_dir / "pstack-models.md").write_text(SHEET)
        result = build(self.config_dir)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.script = result.stdout

    def test_the_script_parses_as_bash(self):
        result = subprocess.run(["bash", "-n"], input=self.script, capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_the_runner_is_embedded_unchanged(self):
        runner = (PLUGIN / "scripts" / "seat_runner.py").read_text().rstrip("\n")
        self.assertEqual(heredoc(self.script, "SEAT_RUNNER_EOF"), runner)

    def test_the_sheet_comes_from_the_config_dir(self):
        self.assertEqual(heredoc(self.script, "SHEET"), SHEET.rstrip("\n"))

    def test_the_seat_rule_lists_the_seats_and_the_cloud_runner_path(self):
        rule = heredoc(self.script, "SEAT_RULE_EOF")
        self.assertIn("## External seats on pstack panels", rule)
        self.assertIn("`opencode:opencode-go/deepseek-v4.1-flash`, `opencode:opencode-go/glm-5.3-flash`, "
                      "`cursor:grok-4.7-high`", rule)
        self.assertIn("Run `/opt/pstack-seats/seat_runner.py <write|readonly>", rule)

    def test_no_placeholder_or_build_machine_path_remains(self):
        self.assertNotIn("@@", self.script)
        self.assertNotIn("{{", self.script)
        self.assertNotIn(str(TOOLS.parent), self.script)

    def run_steps(self, steps, stubs):
        bin_dir = self.config_dir / "bin"
        bin_dir.mkdir()
        for name, body in {"timeout": 'shift\nexec "$@"', **stubs}.items():
            stub = bin_dir / name
            stub.write_text(f"#!/bin/sh\n{body}\n")
            stub.chmod(0o755)
        summary = self.config_dir / "summary.txt"
        program = "\n".join([f"summary='{summary}'", f"log='{self.config_dir / 'log.txt'}'",
                             re.search(r"^try\(\) \{.*?^\}$", self.script, re.S | re.M)[0], *steps])
        env = {**os.environ, "HOME": str(self.config_dir), "PATH": f"{bin_dir}:{os.environ['PATH']}"}
        subprocess.run(["bash", "-c", program], env=env, check=True)
        return summary.read_text().splitlines()

    def test_a_failed_download_records_fail(self):
        installs = [line for line in self.script.splitlines() if line.startswith("try 120 ")]
        self.assertEqual(len(installs), 2)
        self.assertEqual(self.run_steps(installs, {"curl": "exit 22"}),
                         ["FAIL  opencode v2 (exit 22)", "FAIL  cursor cli (exit 22)"])

    def test_placing_pstack_works_on_a_second_run(self):
        steps = [line.replace("/opt/", f"{self.config_dir}/opt/") for line in self.script.splitlines()
                 if line.startswith(("rm -rf", 'try 60 "clone', 'try 10 "place'))]
        (self.config_dir / ".claude" / "skills").mkdir(parents=True)
        git = 'for target; do :; done\n[ ! -e "$target" ] && mkdir -p "$target/plugins/pstack"'
        self.assertEqual(self.run_steps(steps * 2, {"git": git}), ["ok    clone pstack-claude", "ok    place pstack"] * 2)

    def test_a_missing_sheet_stops_the_build_and_names_the_fix(self):
        (self.config_dir / "pstack-models.md").unlink()
        result = build(self.config_dir)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn("/setup-pstack", result.stderr)


if __name__ == "__main__":
    unittest.main()
