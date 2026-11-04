#!/usr/bin/env python3
"""Prints the setup script for a Claude Code cloud environment. See docs/cloud.md."""
import os
import subprocess
import sys
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
PLUGIN = TOOLS.parent / "plugins" / "pstack-external-seats"
CLOUD_RUNNER = "/opt/pstack-seats/seat_runner.py"
SEATS = "opencode:opencode-go/deepseek-v4.1-flash, opencode:opencode-go/glm-5.3-flash, cursor:grok-4.7-high"


def seat_rule():
    env = {**os.environ, "CLAUDE_PLUGIN_ROOT": str(PLUGIN), "CLAUDE_PLUGIN_OPTION_EXTERNAL_MODELS": SEATS}
    rule = subprocess.run(["sh", str(PLUGIN / "hooks" / "session-start.sh")],
                          stdout=subprocess.PIPE, text=True, env=env, check=True).stdout
    return rule.replace(str(PLUGIN / "scripts" / "seat_runner.py"), CLOUD_RUNNER).rstrip("\n")


def main():
    config_dir = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    sheet = config_dir / "pstack-models.md"
    if not sheet.is_file():
        print(f"cloud_setup.py: {sheet} not found; run /setup-pstack to create it", file=sys.stderr)
        return 1
    runner = (PLUGIN / "scripts" / "seat_runner.py").read_text().rstrip("\n")
    script = (TOOLS / "cloud_setup_template.sh").read_text()
    script = script.replace("@@SHEET@@", sheet.read_text().rstrip("\n"))
    script = script.replace("@@SEAT_RUNNER@@", runner).replace("@@SEAT_RULE@@", seat_rule())
    sys.stdout.write(script)
    return 0


if __name__ == "__main__":
    sys.exit(main())
