#!/usr/bin/env bash
# Runs one external pstack panel seat on Pi. See hooks/external-seats.md in this plugin.
set -euo pipefail

if [ $# -lt 4 ]; then
  echo "usage: $0 <write|readonly> <provider/model> <workdir> <prompt-file> [effort]" >&2
  exit 2
fi
mode=$1 model=$2 workdir=$3 prompt_file=$4 effort=${5:-session}

# -nc keeps the child from loading this project's CLAUDE.md, which is written for Claude Code.
args=(-p --no-session --no-context-files --no-approve --model "$model")
case $mode in
  write) ;;
  readonly) args+=(--tools read,grep,find,ls) ;;
  *) echo "mode must be write or readonly, got: $mode" >&2; exit 2 ;;
esac
if [ "$effort" != session ]; then
  args+=(--thinking "$effort")
fi

prompt=$(cat "$prompt_file")
cd "$workdir"
exec pi "${args[@]}" -- "$prompt" < /dev/null
