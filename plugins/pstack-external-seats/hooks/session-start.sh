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

# The entry shape seat_runner.py and the /seats pane accept.
ENTRY_RE='^((opencode|pi|dsh):[A-Za-z0-9._-]+/[A-Za-z0-9._-]+|(cursor|codex|agy):[A-Za-z0-9._-]+)$'
FORMS='opencode:provider/model, pi:provider/model, dsh:provider/model, cursor:model, codex:model, or agy:model'

entries() {
  printf '%s' "$1" | tr ',' '\n' | sed 's/^[[:space:]]*//; s/[[:space:]]*$//' | grep -v '^$' || true
}

# external_models is a comma-separated list of entries. Claude Code exports the option only once
# the user saves a value, so an unset option, and one with no entries, falls back to the plugin.json default.
models=$(entries "${CLAUDE_PLUGIN_OPTION_EXTERNAL_MODELS:-}")
if [ -z "$models" ]; then
  default=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["userConfig"]["external_models"]["default"])' \
    "$CLAUDE_PLUGIN_ROOT/.claude-plugin/plugin.json")
  models=$(entries "$default")
fi
if [ -z "$models" ]; then
  echo "session-start.sh: no external models configured and no default in plugin.json" >&2
  exit 1
fi
bad=$(printf '%s\n' "$models" | grep -Ev "$ENTRY_RE" || true)
if [ -n "$bad" ]; then
  printf 'session-start.sh: external_models entries must look like %s: %s\n' \
    "$FORMS" "$(printf '%s' "$bad" | tr '\n' ' ')" >&2
  exit 1
fi
list=$(printf '%s\n' "$models" | sed 's/.*/`&`/' | paste -sd, - | sed 's/,/, /g')

# role_seats moves whole sheet lines to external seats; role_seats.py renders its section.
roles=$(python3 "$CLAUDE_PLUGIN_ROOT/hooks/role_seats.py" "$ENTRY_RE" "$FORMS")

# Values go through the environment and are spliced in with index/substr,
# because awk's -v expands backslashes and sub/gsub expand & in a replacement.
SEAT_RUNNER="$CLAUDE_PLUGIN_ROOT/scripts/seat_runner.py" EXTERNAL_MODELS="$list" ROLE_SEATS="$roles" awk '
  function splice(text, key, value,    out, i) {
    out = ""
    while ((i = index(text, key)) > 0) {
      out = out substr(text, 1, i - 1) value
      text = substr(text, i + length(key))
    }
    return out text
  }
  # With no role_seats the placeholder goes, and so does the blank line after it.
  $0 == "{{ROLE_SEATS}}" { if (ENVIRON["ROLE_SEATS"] != "") print ENVIRON["ROLE_SEATS"]; else drop = 1; next }
  drop && $0 == "" { drop = 0; next }
  { print splice(splice($0, "{{SEAT_RUNNER}}", ENVIRON["SEAT_RUNNER"]), "{{EXTERNAL_MODELS}}", ENVIRON["EXTERNAL_MODELS"]) }
' < "$rule"
