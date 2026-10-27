#!/bin/sh
set -eu

if [ -z "${CLAUDE_PLUGIN_ROOT:-}" ]; then
  echo "session-start.sh: CLAUDE_PLUGIN_ROOT is not set" >&2
  exit 1
fi
rule="$CLAUDE_PLUGIN_ROOT/hooks/record-format.md"
if [ ! -r "$rule" ]; then
  printf 'session-start.sh: cannot read %s\n' "$rule" >&2
  exit 1
fi
cat "$rule"
