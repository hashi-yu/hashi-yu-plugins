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

# external_models is a comma-separated list of Pi model IDs. Empty turns the seats off.
models=$(printf '%s' "${CLAUDE_PLUGIN_OPTION_EXTERNAL_MODELS:-}" | tr ',' '\n' |
  sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | grep -v '^$' || true)
[ -n "$models" ] || exit 0
bad=$(printf '%s\n' "$models" | grep -Ev '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$' || true)
if [ -n "$bad" ]; then
  printf 'session-start.sh: external_models entries must look like provider/model: %s\n' \
    "$(printf '%s' "$bad" | tr '\n' ' ')" >&2
  exit 1
fi
list=$(printf '%s\n' "$models" | sed 's/.*/`&`/' | paste -sd, - | sed 's/,/, /g')

# Values go through the environment and are spliced in with index/substr,
# because awk's -v expands backslashes and sub/gsub expand & in a replacement.
PI_RUNNER="$CLAUDE_PLUGIN_ROOT/scripts/pi-runner.sh" EXTERNAL_MODELS="$list" awk '
  function splice(text, key, value,    out, i) {
    out = ""
    while ((i = index(text, key)) > 0) {
      out = out substr(text, 1, i - 1) value
      text = substr(text, i + length(key))
    }
    return out text
  }
  { print splice(splice($0, "{{PI_RUNNER}}", ENVIRON["PI_RUNNER"]), "{{EXTERNAL_MODELS}}", ENVIRON["EXTERNAL_MODELS"]) }
' < "$rule"
