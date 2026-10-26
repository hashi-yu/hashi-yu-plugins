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


def run_hook(plugin_root, models=None):
    env = {k: v for k, v in os.environ.items() if k != "CLAUDE_PLUGIN_OPTION_EXTERNAL_MODELS"}
    env["CLAUDE_PLUGIN_ROOT"] = str(plugin_root)
    if models is not None:
        env["CLAUDE_PLUGIN_OPTION_EXTERNAL_MODELS"] = models
    return subprocess.run(
        ["sh", str(PLUGIN / "hooks" / "session-start.sh")],
        env=env, capture_output=True, text=True, check=False,
    )


class SessionStartHook(unittest.TestCase):
    def test_default_models_are_listed_with_the_runner_path(self):
        result = run_hook(PLUGIN, DEFAULT_MODELS)
        self.assertEqual(result.returncode, 0, result.stderr)
        listed = ", ".join(f"`{m.strip()}`" for m in DEFAULT_MODELS.split(","))
        self.assertIn(f"after its Claude entries from the sheet: {listed}.", result.stdout)
        self.assertIn(f"{PLUGIN}/scripts/pi-runner.sh <write|readonly>", result.stdout)
        self.assertNotIn("{{", result.stdout)

    def test_a_single_configured_model_replaces_the_list(self):
        result = run_hook(PLUGIN, "opencode-go/kimi-k3")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("from the sheet: `opencode-go/kimi-k3`.", result.stdout)
        self.assertNotIn("grok", result.stdout)

    def test_an_empty_or_unset_option_falls_back_to_the_plugin_json_default(self):
        listed = ", ".join(f"`{m.strip()}`" for m in DEFAULT_MODELS.split(","))
        for models in ("", None):
            with self.subTest(models=models):
                result = run_hook(PLUGIN, models)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn(f"from the sheet: {listed}.", result.stdout)

    def test_an_entry_without_a_provider_stops_the_hook(self):
        result = run_hook(PLUGIN, "opencode-go/grok-4.7, deepseek")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stdout, "")
        self.assertIn("deepseek", result.stderr)

    def test_a_plugin_root_with_shell_and_awk_metacharacters_survives(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / "a&b\\c dir" / "pstack-external-seats"
            shutil.copytree(PLUGIN, root)
            result = run_hook(root, DEFAULT_MODELS)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(f"{root}/scripts/pi-runner.sh", result.stdout)


if __name__ == "__main__":
    unittest.main()
