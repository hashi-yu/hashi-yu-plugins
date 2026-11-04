#!/bin/bash
# Setup script for a Claude Code cloud environment. tools/cloud_setup.py fills it in; see docs/cloud.md.
# A non-zero exit stops the session from starting, so each step records its result and the script exits 0.

summary=/root/cloud-setup.txt
log=/root/cloud-setup.log
: >"$summary"
: >"$log"

try() {
  limit=$1 name=$2
  shift 2
  echo "== $name: $*" >>"$log"
  if timeout "$limit" "$@" >>"$log" 2>&1; then
    echo "ok    $name" >>"$summary"
  else
    echo "FAIL  $name (exit $?)" >>"$summary"
  fi
}

reach() {
  code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 "$1" 2>>"$log")
  echo "reach $1 -> ${code:-none}" >>"$summary"
}

{
  echo "user=$(id -un) home=$HOME pwd=$PWD"
  echo "claude=$(command -v claude) node=$(command -v node) python3=$(command -v python3)"
  claude --version
  echo "proxy variables: $(env | grep -ic '^https\{0,1\}_proxy=') no_proxy=${no_proxy:-} NO_PROXY=${NO_PROXY:-}"
} >>"$summary" 2>&1

mkdir -p "$HOME/.claude/skills"
cat >"$HOME/.claude/pstack-models.md" <<'SHEET'
@@SHEET@@
SHEET
echo "ok    sheet $HOME/.claude/pstack-models.md" >>"$summary"

# This repository is private and a setup script cannot clone it, so the script embeds the runner.
mkdir -p /opt/pstack-seats
cat >/opt/pstack-seats/seat_runner.py <<'SEAT_RUNNER_EOF'
@@SEAT_RUNNER@@
SEAT_RUNNER_EOF
chmod +x /opt/pstack-seats/seat_runner.py
echo "ok    seat runner /opt/pstack-seats/seat_runner.py" >>"$summary"

# A cloud session does not expand an @~/ import, but it reads ~/.claude/CLAUDE.md.
cp "$HOME/.claude/pstack-models.md" "$HOME/.claude/CLAUDE.md"
cat >>"$HOME/.claude/CLAUDE.md" <<'SEAT_RULE_EOF'

@@SEAT_RULE@@
SEAT_RULE_EOF
echo "ok    instructions $HOME/.claude/CLAUDE.md" >>"$summary"

# A plugin under ~/.claude/skills/ needs no sign-in. claude plugin install does, and the session has not signed in yet.
rm -rf /opt/pstack-claude "$HOME/.claude/skills/pstack"
try 60 "clone pstack-claude" git clone -q --depth 1 https://github.com/michael-denyer/pstack-claude /opt/pstack-claude
try 10 "place pstack" cp -R /opt/pstack-claude/plugins/pstack "$HOME/.claude/skills/pstack"
try 30 "plugin list" claude plugin list

# npm's opencode-ai and opencode.ai/install are the v1 line.
try 120 "opencode v2" bash -c 'set -o pipefail; curl -fsSL https://opencode.ai/v2/install | bash'
try 10 "opencode version" "$HOME/.opencode/bin/opencode" --version

try 120 "cursor cli" bash -c 'set -o pipefail; curl -fsS https://cursor.com/install | bash'
try 10 "cursor version" "$HOME/.local/bin/cursor-agent" --version

reach https://opencode.ai
reach https://models.opencode.ai
reach https://registry.npmjs.org
reach https://api2.cursor.sh

exit 0
