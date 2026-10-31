"""Collect a pull request's earlier Codex review rounds, with the replies on each finding, for the next review's prompt.

Exit codes: 0 with the section on stdout, 2 when the comments cannot be fetched or read
(message on stderr).
"""

import argparse
import base64
import binascii
import json
import re
import subprocess
import sys
from pathlib import Path

EXIT_ERROR = 2

BOT = "github-actions[bot]"
DECIDERS = ("OWNER", "MEMBER", "COLLABORATOR")
SECTION_LIMIT = 40000
SHORT_LIMIT = 10000
TEXT_LIMIT = 2000
SHORT_DETAIL_LIMIT = 250
SHORT_REPLY_LIMIT = 300
REPLY_LIMIT = 3
STDERR_LINES = 5
NONE_TEXT = "前の回の指摘はありません。"

REVIEW_RE = re.compile(r"<!-- codex-review:v1 ([A-Za-z0-9+/=]+) -->")
FINDING_RE = re.compile(r"<!-- codex-finding:v1 (\{.*\}) -->\s*$")


class PriorFindingsError(Exception):
    pass


def by_bot(comment: dict) -> bool:
    user = comment.get("user") or {}
    return user.get("login") == BOT and user.get("type") == "Bot"


def clip(text: str, limit: int = TEXT_LIMIT) -> str:
    return text if len(text) <= limit else text[:limit] + "…（以下略）"


def decode_state(body: str) -> dict | None:
    marker = REVIEW_RE.search(body)
    if not marker:
        return None
    try:
        state = json.loads(base64.b64decode(marker.group(1), validate=True))
    except (binascii.Error, ValueError):
        return None
    if not isinstance(state, dict) or state.get("status") != "completed":
        return None
    if not isinstance(state.get("request_id"), str) or not isinstance(state.get("issues"), list):
        return None
    return state


def finding_key(body: str) -> tuple[str, int] | None:
    marker = FINDING_RE.search(body)
    if not marker:
        return None
    try:
        key = json.loads(marker.group(1))
    except ValueError:
        return None
    if not isinstance(key, dict) or not isinstance(key.get("request_id"), str) or type(key.get("index")) is not int:
        return None
    return key["request_id"], key["index"]


def collect(issue_comments: list, review_comments: list) -> list:
    rounds = {}
    for comment in sorted(issue_comments, key=lambda c: c["created_at"]):
        state = decode_state(comment.get("body") or "") if by_bot(comment) else None
        if state is None or state["request_id"] in rounds:
            continue
        rounds[state["request_id"]] = {
            "request_id": state["request_id"],
            "reviewed_commit": state.get("head_sha", ""),
            "reviewed_at": comment["created_at"],
            "findings": [
                {
                    "index": index,
                    "severity": issue.get("severity", ""),
                    "file": issue.get("file", ""),
                    "detail": clip(issue.get("detail", "")),
                    "line_comment": False,
                    "replies": [],
                }
                for index, issue in enumerate(state["issues"])
                if isinstance(issue, dict)
            ],
        }

    threads = {}
    for comment in review_comments:
        if comment.get("in_reply_to_id") is not None or not by_bot(comment):
            continue
        key = finding_key(comment.get("body") or "")
        if key is None or key[0] not in rounds:
            continue
        request_id, index = key
        finding = next((f for f in rounds[request_id]["findings"] if f["index"] == index), None)
        if finding is None:
            continue
        finding["line_comment"] = True
        threads[comment["id"]] = finding

    for comment in sorted(review_comments, key=lambda c: c["created_at"]):
        finding = threads.get(comment.get("in_reply_to_id"))
        if finding is None or comment.get("author_association") not in DECIDERS:
            continue
        finding["replies"].append({
            "author": (comment.get("user") or {}).get("login", ""),
            "author_association": comment.get("author_association", ""),
            "at": comment["created_at"],
            "body": clip(comment.get("body") or ""),
        })
    for finding in threads.values():
        del finding["replies"][:-REPLY_LIMIT]

    return [{"round": number, **entry} for number, entry in enumerate(rounds.values(), 1)]


def short_records(entry: dict) -> list:
    return [
        {
            "round": entry["round"],
            "request_id": entry["request_id"],
            "reviewed_commit": entry["reviewed_commit"],
            "index": finding["index"],
            "file": finding["file"],
            "detail": clip(finding["detail"], SHORT_DETAIL_LIMIT),
            "last_reply": clip(finding["replies"][-1]["body"], SHORT_REPLY_LIMIT),
        }
        for finding in entry["findings"]
        if finding["replies"]
    ]


def dump(value: list) -> str:
    return json.dumps(value, ensure_ascii=False, indent=2)


def render(rounds: list, limit: int = SECTION_LIMIT, short_limit: int = SHORT_LIMIT) -> str:
    if not rounds:
        return NONE_TEXT + "\n"
    kept, short, dropped = list(rounds), [], 0
    while len(kept) > 1 and len(dump(kept)) > limit:
        short += short_records(kept.pop(0))
        while len(dump(short)) > short_limit:
            short.pop(0)
            dropped += 1
    lines = []
    shortened = len(rounds) - len(kept)
    if shortened:
        lines.append(f"長さの上限（{limit:,} 文字）を超えるので、古い {shortened} 回分は、返信のある指摘だけを短い記録にしました。")
        if dropped:
            lines.append(f"短い記録も上限（{short_limit:,} 文字）を超えるので、古い {dropped} 件を省きました。")
        lines += ["", "```json", dump(short), "```", ""]
    lines += ["```json", dump(kept), "```"]
    return "\n".join(lines) + "\n"


def gh_list(path: str) -> list:
    try:
        out = subprocess.run(
            ["gh", "api", "--paginate", "--slurp", path],
            check=True, capture_output=True, text=True,
        ).stdout
        pages = json.loads(out)
    except subprocess.CalledProcessError as error:
        said = error.stderr.strip().splitlines()[-STDERR_LINES:]
        raise PriorFindingsError("\n".join([f"cannot read {path}: gh exited with status {error.returncode}", *said])) from error
    except (OSError, ValueError) as error:
        raise PriorFindingsError(f"cannot read {path}: {error}") from error
    if not isinstance(pages, list) or not all(isinstance(page, list) for page in pages):
        raise PriorFindingsError(f"{path}: expected pages of comment lists")
    return [comment for page in pages for comment in page]


def read_list(path: Path) -> list:
    try:
        comments = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise PriorFindingsError(f"cannot read {path}: {error}") from error
    if not isinstance(comments, list):
        raise PriorFindingsError(f"{path}: expected a list of comments")
    return comments


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--repo", help="owner/name; fetch the comments with gh")
    parser.add_argument("--pr", type=int, help="pull request number; fetch the comments with gh")
    parser.add_argument("--issue-comments", type=Path, help="saved issues/<pr>/comments list, instead of fetching")
    parser.add_argument("--review-comments", type=Path, help="saved pulls/<pr>/comments list, instead of fetching")
    args = parser.parse_args(argv)
    try:
        if args.repo and args.pr:
            issue_comments = gh_list(f"repos/{args.repo}/issues/{args.pr}/comments?per_page=100")
            review_comments = gh_list(f"repos/{args.repo}/pulls/{args.pr}/comments?per_page=100")
        elif args.issue_comments and args.review_comments:
            issue_comments = read_list(args.issue_comments)
            review_comments = read_list(args.review_comments)
        else:
            parser.error("give --repo and --pr, or --issue-comments and --review-comments")
        sys.stdout.write(render(collect(issue_comments, review_comments)))
    except PriorFindingsError as error:
        print(error, file=sys.stderr)
        return EXIT_ERROR
    return 0


if __name__ == "__main__":
    sys.exit(main())
