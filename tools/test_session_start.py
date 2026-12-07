import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

PLUGIN = Path(__file__).resolve().parent.parent / "plugins" / "pstack-external-seats"
DEFAULT_MODELS = json.loads((PLUGIN / ".claude-plugin" / "plugin.json").read_text())[
    "userConfig"]["external_models"]["default"]
LISTED_DEFAULT = ", ".join(f"`{m.strip()}`" for m in DEFAULT_MODELS.split(","))


def run_hook(plugin_root, models=None, role_seats=None):
    env = {k: v for k, v in os.environ.items()
           if k not in ("CLAUDE_PLUGIN_OPTION_EXTERNAL_MODELS", "CLAUDE_PLUGIN_OPTION_ROLE_SEATS")}
    env["CLAUDE_PLUGIN_ROOT"] = str(plugin_root)
    if models is not None:
        env["CLAUDE_PLUGIN_OPTION_EXTERNAL_MODELS"] = models
    if role_seats is not None:
        env["CLAUDE_PLUGIN_OPTION_ROLE_SEATS"] = role_seats
    return subprocess.run(
        ["sh", str(PLUGIN / "hooks" / "session-start.sh")],
        env=env, capture_output=True, text=True, check=False,
    )


class SessionStartHook(unittest.TestCase):
    def test_default_models_are_listed_with_the_runner_path(self):
        result = run_hook(PLUGIN, DEFAULT_MODELS)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"after its Claude entries from the sheet: {LISTED_DEFAULT}.", result.stdout)
        self.assertIn(f"{PLUGIN}/scripts/seat_runner.py <write|readonly> <entry>", result.stdout)
        self.assertNotIn("{{", result.stdout)

    def test_the_default_puts_grok_on_the_cursor_runner(self):
        self.assertEqual(DEFAULT_MODELS, "opencode:opencode/deepseek-v4.1-flash-free, "
                                         "opencode:opencode/glm-5.3-flash-free, cursor:grok-4.7-high")

    def test_a_single_configured_model_replaces_the_list(self):
        result = run_hook(PLUGIN, "pi:opencode-go/kimi-k3")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("from the sheet: `pi:opencode-go/kimi-k3`.", result.stdout)
        self.assertNotIn("grok", result.stdout)

    def test_every_runner_entry_form_is_accepted(self):
        models = "opencode:opencode/glm-5.3-flash-free, pi:opencode-go/kimi-k3, cursor:grok-4.7-low-fast"
        result = run_hook(PLUGIN, models)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("from the sheet: `opencode:opencode/glm-5.3-flash-free`, `pi:opencode-go/kimi-k3`, "
                      "`cursor:grok-4.7-low-fast`.", result.stdout)

    def test_an_unset_option_or_one_with_no_entries_falls_back_to_the_plugin_json_default(self):
        for models in ("", None, " ", " , ", ","):
            with self.subTest(models=models):
                result = run_hook(PLUGIN, models)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(f"from the sheet: {LISTED_DEFAULT}.", result.stdout)

    def test_the_default_is_external_models_own_when_another_option_has_a_default(self):
        manifest = json.loads((PLUGIN / ".claude-plugin" / "plugin.json").read_text())
        manifest["userConfig"] = {
            "effort": {"type": "string", "title": "Effort", "description": "Effort.", "default": "high"},
            **manifest["userConfig"],
        }
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "pstack-external-seats"
            shutil.copytree(PLUGIN, root)
            (root / ".claude-plugin" / "plugin.json").write_text(json.dumps(manifest, indent=2))
            result = run_hook(root)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"from the sheet: {LISTED_DEFAULT}.", result.stdout)

    def test_an_entry_without_a_provider_stops_the_hook(self):
        result = run_hook(PLUGIN, "pi:opencode-go/grok-4.7, opencode:deepseek")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn("opencode:deepseek", result.stderr)

    def test_an_entry_without_a_known_runner_stops_the_hook(self):
        for bad in ("opencode-go/grok-4.7", "codex:openai/gpt-5", ":opencode/glm-5.3-flash-free",
                    "grok-4.7-high"):
            with self.subTest(entry=bad):
                result = run_hook(PLUGIN, f"opencode:opencode/glm-5.3-flash-free, {bad}")
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(bad, result.stderr)

    def test_a_cursor_entry_with_a_provider_or_no_model_stops_the_hook(self):
        for bad in ("cursor:grok/4.7", "cursor:", "cursor:grok 4.7"):
            with self.subTest(entry=bad):
                result = run_hook(PLUGIN, f"cursor:grok-4.7-high, {bad}")
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(bad, result.stderr)

    def test_without_role_seats_the_rule_moves_no_sheet_line(self):
        for role_seats in (None, "", " ; "):
            with self.subTest(role_seats=role_seats):
                result = run_hook(PLUGIN, role_seats=role_seats)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertNotIn("Sheet lines moved", result.stdout)
                self.assertNotIn("\n\n\n", result.stdout)

    def test_role_seats_list_each_line_with_its_seats_and_mode(self):
        result = run_hook(PLUGIN, role_seats=(
            "feature,  refactoring=codex:gpt-6.1-sol ; thermos reviewers=agy:gemini-4-neon-high "
            "dsh:deepseek-official/deepseek-pro; arena runners=opencode:opencode/glm-5.3-flash-free"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("| `feature, refactoring` | `codex:gpt-6.1-sol` | `single` | `write` |", result.stdout)
        self.assertIn("| `thermos reviewers` | `agy:gemini-4-neon-high`, `dsh:deepseek-official/deepseek-pro` "
                      "| `single` | `readonly` |", result.stdout)
        self.assertIn("| `arena runners` | `opencode:opencode/glm-5.3-flash-free` | `panel` | `write` |",
                      result.stdout)
        self.assertNotIn("{{", result.stdout)

    def test_a_malformed_role_seats_value_stops_the_hook(self):
        for bad, shown in (("bug-fix=codex:a/b", "codex:a/b"), ("bug-fix codex:gpt-6.1-sol", "bug-fix codex"),
                           ("bug-fix=", "bug-fix="), ("feature=codex:x", "'feature', which is no"),
                           ("Bug-fix=codex:x", "the lines are: feature, refactoring; bug-fix;"),
                           ("bug-fix=codex:x; bug-fix=agy:y", "bug-fix twice")):
            with self.subTest(role_seats=bad):
                result = run_hook(PLUGIN, role_seats=bad)
                self.assertEqual(result.returncode, 1)
                self.assertEqual(result.stdout, "")
                self.assertIn(shown, result.stderr)

    def test_the_role_lines_match_pstacks_sheet(self):
        import importlib.util
        spec = importlib.util.spec_from_file_location("role_seats", PLUGIN / "hooks" / "role_seats.py")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        # The lines of pstack 0.9.128's plugins/pstack/models.json, in its order.
        self.assertEqual(list(module.LINES), [
            "feature, refactoring", "bug-fix", "perf-issue", "hillclimb", "judgment and prose",
            "strongest judgment", "how explorer", "how explainer", "why investigators", "why synthesizer",
            "reflect tooling", "reflect judgment, divergent, synthesizer", "swarm workers", "thermos reviewers",
            "no-comments reviewer", "arena runners", "architect runners", "interrogate reviewers",
            "arena cross-judge pool",
        ])

    def test_a_plugin_root_with_shell_and_awk_metacharacters_survives(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "a&b\\c dir" / "pstack-external-seats"
            shutil.copytree(PLUGIN, root)
            result = run_hook(root, DEFAULT_MODELS)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"{root}/scripts/seat_runner.py", result.stdout)


class Manifests(unittest.TestCase):
    def test_the_plugin_and_its_marketplace_entry_carry_one_version(self):
        plugin = json.loads((PLUGIN / ".claude-plugin" / "plugin.json").read_text())
        marketplace = json.loads((PLUGIN.parent.parent / ".claude-plugin" / "marketplace.json").read_text())
        entry = next(p for p in marketplace["plugins"] if p["name"] == plugin["name"])
        self.assertEqual(entry["version"], plugin["version"])


if __name__ == "__main__":
    unittest.main()
