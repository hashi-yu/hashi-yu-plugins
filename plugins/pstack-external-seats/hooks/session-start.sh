#!/bin/sh
set -eu

if [ -z "${CLAUDE_PLUGIN_ROOT:-}" ]; then
  echo "session-start.sh: CLAUDE_PLUGIN_ROOT is not set" >&2
  exit 1
fi
rule="$CLAUDE_PLUGIN_ROOT/hooks/external-seats.md"
if [ ! -r "$rule" ]; then
  printf 'session-start.sh: cannot read %s\n' "$rule" >&2
  exit 1
fi

# The path goes through the environment and is spliced in with index/substr,
# because awk's -v expands backslashes and sub/gsub expand & in a replacement.
PI_RUNNER="$CLAUDE_PLUGIN_ROOT/scripts/pi-runner.sh" awk '
  {
    out = ""
    rest = $0
    while ((i = index(rest, "{{PI_RUNNER}}")) > 0) {
      out = out substr(rest, 1, i - 1) ENVIRON["PI_RUNNER"]
      rest = substr(rest, i + length("{{PI_RUNNER}}"))
    }
    print out rest
  }
' < "$rule"
