#!/usr/bin/env python3
"""Renders the role_seats option as the section of external-seats.md that moves sheet lines to external seats.

usage: role_seats.py <entry-regex> <entry-forms>, with the option in $CLAUDE_PLUGIN_OPTION_ROLE_SEATS.
The option reads "sheet line=entry entry; sheet line=entry", such as
"feature, refactoring=codex:gpt-6.1-sol; thermos reviewers=agy:gemini-4-neon-high".
"""
import os
import re
import sys

# The sheet lines of pstack's models.json. Seats on a line that changes code run in write mode in
# their own worktrees; a panel line seats all of its entries, and a pool line offers them as candidates.
LINES = {
    "feature, refactoring": "write", "bug-fix": "write", "perf-issue": "write", "hillclimb": "write",
    "judgment and prose": "readonly", "strongest judgment": "readonly",
    "how explorer": "readonly", "how explainer": "readonly",
    "why investigators": "readonly", "why synthesizer": "readonly",
    "reflect tooling": "readonly", "reflect judgment, divergent, synthesizer": "readonly",
    "swarm workers": "write", "thermos reviewers": "readonly", "no-comments reviewer": "readonly",
    "arena runners": "write", "architect runners": "write", "interrogate reviewers": "write",
    "arena cross-judge pool": "readonly",
}
PANELS = {"arena runners", "architect runners", "interrogate reviewers"}
POOLS = {"arena cross-judge pool"}

HEADER = """### Sheet lines moved to external seats

These sheet lines run on external seats in place of their Claude entries. Where a pstack skill would spawn an `Agent` for one of these lines, run the seats through the script instead, with the task, grounding, and output instructions that `Agent` would get, and spawn no Claude subagent for that line. How many seats run depends on the line's kind:

- `panel`: every seat joins the fan-out, and the line gets none of the panel seats above.
- `pool`: the seats are the candidates, tried in order by the skill's own rule.
- `single`: each `Agent` the skill would spawn for the line runs on the first seat. A skill that spawns two subagents on one line, as thermos does, runs two seats on that entry. When a seat fails, run it again on the next entry; when every entry has failed, spawn the Claude subagent the sheet line names and say so.

Check each seat's result yourself before you use it, as you would a subagent's.

| Sheet line | Seats | Kind | Seat mode |
| --- | --- | --- | --- |"""


def rows(value, entry, forms):
    seen = set()
    for pair in filter(None, (p.strip() for p in value.split(";"))):
        line, sep, seats = pair.partition("=")
        line, seats = " ".join(line.split()), seats.split()
        if not sep or not seats:
            raise ValueError(f"role_seats pairs must look like sheet line=entry entry: {pair}")
        if line not in LINES:
            raise ValueError(f"role_seats names {line!r}, which is no pstack-models.md line; "
                             f"the lines are: {'; '.join(LINES)}")
        bad = [seat for seat in seats if not entry.fullmatch(seat)]
        if bad:
            raise ValueError(f"role_seats entries must look like {forms}: {' '.join(bad)}")
        if line in seen:
            raise ValueError(f"role_seats names {line} twice")
        seen.add(line)
        kind = "panel" if line in PANELS else "pool" if line in POOLS else "single"
        yield f"| `{line}` | {', '.join(f'`{seat}`' for seat in seats)} | `{kind}` | `{LINES[line]}` |"


def main():
    entry, forms = re.compile(sys.argv[1]), sys.argv[2]
    try:
        table = list(rows(os.environ.get("CLAUDE_PLUGIN_OPTION_ROLE_SEATS", ""), entry, forms))
    except ValueError as err:
        print(f"session-start.sh: {err}", file=sys.stderr)
        return 1
    if table:
        print("\n".join([HEADER, *table]))
    return 0


if __name__ == "__main__":
    sys.exit(main())
