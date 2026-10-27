"""Check pstack-track's workflow table against the playbooks and skills of a pstack skills/ folder.

Every playbook in poteto-mode's `## Playbooks` list, and the Arena, Architect and
Swarm skills, needs an entry with a name. An entry's stage labels must be as many as
the playbook's numbered lines, or the skill's `## Phase` headings, and a workflow
that has stages needs labels.

Exit codes: 0 when the table matches, 1 on any mismatch (one line each on stdout),
2 when an input is missing or unreadable (message on stderr).
"""

import argparse
import json
import re
import sys
from pathlib import Path

EXIT_MISMATCH = 1
EXIT_ERROR = 2

TABLE = Path(__file__).resolve().parent.parent / "plugins" / "pstack-track" / "hooks" / "workflows.ts"
TABLE_MARK = "export const WORKFLOWS"
SKILLS = ("Arena", "Architect", "Swarm")

BULLET_RE = re.compile(r"^- \*\*(.+?)\.\*\*")
FILE_RE = re.compile(r"File: `playbooks/([^`]+)`")
STEP_RE = re.compile(r"^\d+\. ", re.M)
PHASE_RE = re.compile(r"^## Phase", re.M)


class WorkflowCheckError(Exception):
    pass


def read_text(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8")
    except OSError as error:
        raise WorkflowCheckError(f"cannot read {path}: {error}") from error


def playbook_file(name: str, bullet: str) -> str:
    named = FILE_RE.search(bullet)
    if named:
        return named.group(1)
    return re.sub(r"[^a-z0-9 -]", "", name.lower()).replace(" ", "-") + ".md"


def upstream_stages(skills: Path) -> dict[str, int]:
    lines = read_text(skills / "poteto-mode" / "SKILL.md").splitlines()
    if "## Playbooks" not in lines:
        raise WorkflowCheckError("poteto-mode/SKILL.md has no ## Playbooks section")
    stages = {}
    for line in lines[lines.index("## Playbooks") + 1 :]:
        if line.startswith("## "):
            break
        bullet = BULLET_RE.match(line)
        if bullet:
            name = bullet.group(1)
            text = read_text(skills / "poteto-mode" / "playbooks" / playbook_file(name, line))
            stages[name] = len(STEP_RE.findall(text))
    if not stages:
        raise WorkflowCheckError("poteto-mode/SKILL.md lists no playbooks under ## Playbooks")
    for name in SKILLS:
        stages[name] = len(PHASE_RE.findall(read_text(skills / name.lower() / "SKILL.md")))
    return stages


def read_table(path: Path) -> dict:
    text = read_text(path)
    if TABLE_MARK not in text:
        raise WorkflowCheckError(f"{path} has no {TABLE_MARK}")
    at = text.index(TABLE_MARK)
    try:
        table = json.loads(text[text.index("=", at) + 1 :])
    except ValueError as error:
        raise WorkflowCheckError(f"{path}: the table after {TABLE_MARK} = is not JSON: {error}") from error
    if not isinstance(table, dict) or not all(isinstance(entry, dict) for entry in table.values()):
        raise WorkflowCheckError(f"{path}: the table must be an object of objects")
    if not all(isinstance(entry.get("steps", []), list) for entry in table.values()):
        raise WorkflowCheckError(f"{path}: steps must be a list")
    return table


def mismatches(table: dict, stages: dict[str, int]) -> list[str]:
    out = []
    for name, upstream in stages.items():
        entry = table.get(name)
        labels = len(entry.get("steps", [])) if entry else 0
        counts = f"（表の段階名 {labels} 個、上流の段階 {upstream} 個）"
        if entry is None:
            out.append(f"{name}: 表にありません{counts}")
            continue
        if not entry.get("name"):
            out.append(f"{name}: 日本語の名前がありません{counts}")
        if "steps" in entry and labels != upstream:
            out.append(f"{name}: 段階名の数が上流と違います{counts}")
        elif "steps" not in entry and upstream > 0:
            out.append(f"{name}: 段階名がありません{counts}")
    return out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("skills", type=Path, help="a pstack skills/ folder")
    args = parser.parse_args(argv)
    try:
        stages = upstream_stages(args.skills)
        table = read_table(TABLE)
    except WorkflowCheckError as error:
        print(f"workflow_check: {error}", file=sys.stderr)
        return EXIT_ERROR
    found = mismatches(table, stages)
    for line in found:
        print(line)
    if found:
        return EXIT_MISMATCH
    print(f"表は上流の {len(stages)} 件と合っています。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
