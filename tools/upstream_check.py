"""Report what changed upstream in pstack-claude since the last reviewed commit.

Exit codes: 0 when upstream's head is the base, 10 when the range needs the
owner's review, 11 when it does not (report on stdout for all three), 2 on any
error (message on stderr).
"""

import argparse
import base64
import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from enum import Enum, IntEnum
from pathlib import Path

EXIT_ERROR = 2

DEFAULT_CONFIG = Path(__file__).resolve().parent.parent / "upstream-watch.json"

# GitHub's compare API returns at most 300 files and does not say how many it dropped.
COMPARE_FILE_LIMIT = 300
# Keeps the report under GitHub's 65536-character issue body limit.
MAX_COMMITS_SHOWN = 50
MAX_HITS_SHOWN_PER_KEYWORD = 5
MAX_LINE_CHARS = 160

CONFIG_KEYS = {
    "repo",
    "branch",
    "reviewed",
    "dependencies",
    "overlap_keywords",
    "roles",
    "roles_file",
}
REPO_RE = re.compile(r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$")
FULL_SHA_RE = re.compile(r"^[0-9a-f]{40}$")
SHA_RE = re.compile(r"^[0-9a-f]{7,40}$")
NO_COMMON_ANCESTOR = "no-common-ancestor"


class UpstreamCheckError(Exception):
    pass


class NotFoundError(UpstreamCheckError):
    pass


class NoCommonAncestorError(NotFoundError):
    pass


class Result(IntEnum):
    """The value is the process exit code."""

    UP_TO_DATE = 0
    SIGNAL = 10
    QUIET = 11


class Reason(Enum):
    BASE_OFF_HISTORY = "履歴外の基点"
    OVERLAP = "重なりの可能性"
    BROKEN_DEPENDENCY = "依存の破損"
    INCOMPLETE_SCAN = "未検査の差分"


@dataclass(frozen=True)
class WatchConfig:
    repo: str
    branch: str
    reviewed: str
    dependencies: tuple[str, ...]
    overlap_keywords: tuple[str, ...]
    roles: tuple[str, ...]
    roles_file: str


@dataclass(frozen=True)
class RolesFound:
    missing: tuple[str, ...]


@dataclass(frozen=True)
class RolesFileMissing:
    path: str


@dataclass(frozen=True)
class RolesFileUnparsable:
    path: str
    error: str


RoleCheck = RolesFound | RolesFileMissing | RolesFileUnparsable


@dataclass(frozen=True)
class Commit:
    sha: str
    title: str
    author: str
    date: str


@dataclass(frozen=True)
class DependencyChange:
    path: str
    status: str
    previous_path: str | None


@dataclass(frozen=True)
class OverlapHit:
    keyword: str
    path: str
    line: str


@dataclass(frozen=True)
class Report:
    repo: str
    branch: str
    base: str
    head: str
    status: str
    total_commits: int
    commits: tuple[Commit, ...]
    dependency_changes: tuple[DependencyChange, ...]
    overlap_hits: tuple[OverlapHit, ...]
    unscanned_paths: tuple[str, ...]
    files_truncated: bool
    roles: RoleCheck

    @property
    def base_off_history(self) -> bool:
        return self.status in ("behind", "diverged", NO_COMMON_ANCESTOR)

    @property
    def commits_truncated(self) -> bool:
        return self.total_commits > len(self.commits)

    @property
    def scan_incomplete(self) -> bool:
        return self.commits_truncated or self.files_truncated or bool(self.unscanned_paths)

    @property
    def roles_broken(self) -> bool:
        return not isinstance(self.roles, RolesFound) or bool(self.roles.missing)


def parse_config(raw: object) -> WatchConfig:
    if not isinstance(raw, dict):
        raise UpstreamCheckError("upstream-watch.json: top level must be an object")
    keys = set(raw)
    if keys != CONFIG_KEYS:
        missing = sorted(CONFIG_KEYS - keys)
        unknown = sorted(keys - CONFIG_KEYS)
        raise UpstreamCheckError(
            f"upstream-watch.json: missing keys {missing}, unknown keys {unknown}"
        )
    if not isinstance(raw["repo"], str) or not REPO_RE.match(raw["repo"]):
        raise UpstreamCheckError("upstream-watch.json: repo must look like owner/name")
    if not isinstance(raw["branch"], str) or not raw["branch"]:
        raise UpstreamCheckError("upstream-watch.json: branch must be a non-empty string")
    if not isinstance(raw["reviewed"], str) or not FULL_SHA_RE.match(raw["reviewed"]):
        raise UpstreamCheckError("upstream-watch.json: reviewed must be a full 40-character SHA")
    if not isinstance(raw["roles_file"], str) or not raw["roles_file"]:
        raise UpstreamCheckError("upstream-watch.json: roles_file must be a non-empty string")
    for key in ("dependencies", "overlap_keywords", "roles"):
        value = raw[key]
        if not isinstance(value, list) or not value or not all(
            isinstance(item, str) and item for item in value
        ):
            raise UpstreamCheckError(
                f"upstream-watch.json: {key} must be a non-empty list of non-empty strings"
            )
    return WatchConfig(
        repo=raw["repo"],
        branch=raw["branch"],
        reviewed=raw["reviewed"],
        dependencies=tuple(raw["dependencies"]),
        overlap_keywords=tuple(raw["overlap_keywords"]),
        roles=tuple(raw["roles"]),
        roles_file=raw["roles_file"],
    )


def check_roles(contents: object | None, config: WatchConfig) -> RoleCheck:
    """Read a contents-API payload for roles_file; None means the file is gone upstream."""
    if contents is None:
        return RolesFileMissing(config.roles_file)
    try:
        data = json.loads(base64.b64decode(contents["content"]))
        upstream_roles = {entry["role"] for entry in data["roles"]}
    except (KeyError, TypeError, ValueError) as error:
        return RolesFileUnparsable(config.roles_file, repr(error))
    return RolesFound(tuple(role for role in config.roles if role not in upstream_roles))


def parse_compare(payload: dict, config: WatchConfig, head: str, roles: RoleCheck) -> Report:
    commits = tuple(
        Commit(
            sha=c["sha"],
            title=c["commit"]["message"].splitlines()[0] if c["commit"]["message"] else "",
            author=(c.get("author") or {}).get("login") or c["commit"]["author"]["name"],
            date=c["commit"]["author"]["date"],
        )
        for c in payload["commits"]
    )
    files = payload.get("files") or []

    dependency_changes = []
    overlap_hits: list[OverlapHit] = []
    unscanned = []
    for f in files:
        path = f["filename"]
        previous = f.get("previous_filename")
        if any(p.startswith(config.dependencies) for p in (path, previous) if p):
            dependency_changes.append(DependencyChange(path, f["status"], previous))
        patch = f.get("patch")
        if patch is None:
            if f.get("changes", 0):
                unscanned.append(path)
            continue
        for line in added_lines(patch):
            folded = line.casefold()
            overlap_hits += [
                OverlapHit(keyword, path, line.strip())
                for keyword in config.overlap_keywords
                if keyword.casefold() in folded
            ]

    return Report(
        repo=config.repo,
        branch=config.branch,
        base=payload["base_commit"]["sha"],
        head=head,
        status=payload["status"],
        total_commits=payload["total_commits"],
        commits=commits,
        dependency_changes=tuple(dependency_changes),
        overlap_hits=tuple(dict.fromkeys(overlap_hits)),
        unscanned_paths=tuple(unscanned),
        files_truncated=len(files) >= COMPARE_FILE_LIMIT,
        roles=roles,
    )


def unrelated_report(config: WatchConfig, base: str, head: str, roles: RoleCheck) -> Report:
    return Report(
        repo=config.repo,
        branch=config.branch,
        base=base,
        head=head,
        status=NO_COMMON_ANCESTOR,
        total_commits=0,
        commits=(),
        dependency_changes=(),
        overlap_hits=(),
        unscanned_paths=(),
        files_truncated=False,
        roles=roles,
    )


def added_lines(patch: str) -> list[str]:
    return [
        line[1:]
        for line in patch.splitlines()
        if line.startswith("+") and not line.startswith("+++")
    ]


def signal_reasons(report: Report) -> tuple[Reason, ...]:
    """Dependency changes are context for the owner and never a reason on their own."""
    checks = {
        Reason.BASE_OFF_HISTORY: report.base_off_history,
        Reason.OVERLAP: bool(report.overlap_hits),
        Reason.BROKEN_DEPENDENCY: report.roles_broken,
        Reason.INCOMPLETE_SCAN: report.scan_incomplete,
    }
    return tuple(reason for reason, hit in checks.items() if hit)


def classify(report: Report) -> Result:
    if report.status == "identical":
        return Result.UP_TO_DATE
    return Result.SIGNAL if signal_reasons(report) else Result.QUIET


def render_markdown(report: Report) -> str:
    base7, head7 = report.base[:7], report.head[:7]
    compare_url = f"https://github.com/{report.repo}/compare/{report.base}...{report.head}"
    unrelated = report.status == NO_COMMON_ANCESTOR
    unchecked = "共通の祖先がないため比較できず、検査していません。"
    count = "" if unrelated else f"（新しいコミット {report.total_commits} 件）"
    out = [
        f"# pstack upstream: {base7}...{head7}",
        "",
        f"対象は `{report.repo}` の `{report.branch}` です。",
        "",
        f"範囲: [`{base7}...{head7}`]({compare_url}){count}",
    ]

    notes = []
    if unrelated:
        notes.append(
            f"基点 `{base7}` と `{report.branch}` の先頭 `{head7}` には共通の祖先がありません。"
            "上流で履歴が書き換えられた可能性があります。"
            "比較の API がコミットとファイルを返さないため、依存ファイル、キーワード、コミットは検査していません。"
            "上流の履歴を直接確認してください。"
        )
    elif report.base_off_history:
        notes.append(
            f"基点 `{base7}` は `{report.branch}` の履歴にありません（status: {report.status}）。"
            "上流で履歴が書き換えられた可能性があります。"
        )
    if report.commits_truncated:
        notes.append(
            f"API が返したコミットは {report.total_commits} 件中 {len(report.commits)} 件だけです。"
            "残りは比較リンクで確認してください。"
        )
    if report.files_truncated:
        notes.append(
            f"API が返したファイルは上限の {COMPARE_FILE_LIMIT} 件です。"
            "それ以降のファイルは検査していません。比較リンクで確認してください。"
        )
    if report.unscanned_paths:
        paths = "、".join(md_code(p) for p in report.unscanned_paths)
        notes.append(f"差分が返らなかったため、キーワードを検査していないファイル: {paths}")
    if notes:
        out += [""] + [f"> 注意: {n}" for n in notes]
    result = classify(report)
    if result is Result.UP_TO_DATE:
        return "\n".join(out + ["", "新しいコミットはありません。やることはありません。", ""])

    if result is Result.SIGNAL:
        reasons = "、".join(reason.value for reason in signal_reasons(report))
        out += ["", f"判定: 要確認（{reasons}）"]
    else:
        out += ["", "判定: 確認不要。要確認にする変更はありませんでした。"]

    out += [
        "",
        "## 依存ファイルの変更",
        "",
        "このアドオンのルールが前提にしているファイルです。参考情報で、これだけでは要確認になりません。",
        "",
    ]
    if unrelated:
        out.append(unchecked)
    elif report.dependency_changes:
        for change in report.dependency_changes:
            line = f"- {md_code(change.path)}（{change.status}）"
            if change.previous_path and change.previous_path != change.path:
                line += f"、旧パス {md_code(change.previous_path)}"
            out.append(line)
    else:
        out.append("変更はありません。")

    out += [
        "",
        "## 重なりの可能性（キーワード）",
        "",
        "差分の追加行からキーワードを探します。見つかった場合、上流がこのアドオンと同じ機能を持ち始めた可能性があります。",
        "",
    ]
    if unrelated:
        out.append(unchecked)
    elif report.overlap_hits:
        for keyword in dict.fromkeys(hit.keyword for hit in report.overlap_hits):
            hits = [hit for hit in report.overlap_hits if hit.keyword == keyword]
            out.append(f"- {md_code(keyword)}: {len(hits)} 行")
            for hit in hits[:MAX_HITS_SHOWN_PER_KEYWORD]:
                out.append(f"  - {md_code(hit.path)}: {md_code(shorten(hit.line))}")
            if len(hits) > MAX_HITS_SHOWN_PER_KEYWORD:
                out.append(f"  - ほか {len(hits) - MAX_HITS_SHOWN_PER_KEYWORD} 行")
    else:
        out.append("キーワードは見つかりませんでした。")

    out += [
        "",
        "## 依存の破損（ロール）",
        "",
        "このアドオンのルールが外部の席を足すロールです。上流の先頭のロール一覧と照らし合わせました。",
        "",
    ]
    match report.roles:
        case RolesFileMissing(path):
            out.append(f"{md_code(path)} が上流にありません。")
        case RolesFileUnparsable(path, error):
            out.append(f"{md_code(path)} を読めませんでした（{md_code(error)}）。")
        case RolesFound(missing) if missing:
            out += [f"- {md_code(role)} が上流のロール一覧にありません。" for role in missing]
        case RolesFound():
            out.append("すべてのロールが上流にあります。")

    out += ["", "## コミット一覧", ""]
    if unrelated:
        out.append(unchecked)
    elif report.commits:
        for c in report.commits[:MAX_COMMITS_SHOWN]:
            url = f"https://github.com/{report.repo}/commit/{c.sha}"
            out.append(f"- [`{c.sha[:7]}`]({url}) {md_code(c.title)}（{c.author}、{c.date[:10]}）")
        if len(report.commits) > MAX_COMMITS_SHOWN:
            out.append(f"- ほか {len(report.commits) - MAX_COMMITS_SHOWN} 件。比較リンクで確認してください。")
    else:
        out.append("新しいコミットはありません。")

    if result is Result.QUIET:
        return "\n".join(
            out
            + [
                "",
                "## 次にやること",
                "",
                "対応は要りません。upstream-watch ワークフローは、この結果のとき `reviewed` を自動で先頭に進めます。",
                "",
            ]
        )

    out += [
        "",
        "## 次にやること",
        "",
        f"1. {'上流の履歴を直接確認し' if unrelated else '上の変更を読み'}、次のどれにするか決めます。",
        "   - 上流を採用する。上流の機能で足りるなら、このアドオンの該当部分を削除します。",
        "   - アドオンを直す。上流の変更でルールが合わなくなったら、`external-seats.md` などを直します。",
        "   - 無視する。このアドオンに関係のない変更です。",
        "2. 決めたら、リポジトリのルートで `python3 tools/upstream_check.py --mark-reviewed` を実行します。"
        "`upstream-watch.json` の `reviewed` が上流の先頭に変わります。",
        f"3. 実行時に表示される範囲の終わりが `{head7}` でなければ、その後に上流が進んでいます。"
        "増えたコミットも確認してください。",
        "4. `upstream-watch.json` をコミットして push します。",
        "",
    ]
    return "\n".join(out)


def md_code(text: str) -> str:
    # A code span keeps upstream text inert: no @mentions or cross-repo references in the issue.
    longest = max((len(run) for run in re.findall(r"`+", text)), default=0)
    fence = "`" * (longest + 1)
    pad = " " if text.startswith("`") or text.endswith("`") else ""
    return f"{fence}{pad}{text}{pad}{fence}"


def shorten(line: str) -> str:
    return line if len(line) <= MAX_LINE_CHARS else line[: MAX_LINE_CHARS - 1] + "…"


def write_reviewed(path: Path, raw: dict, head: str) -> bool:
    """Set reviewed to head, keeping the file's 2-space format. Returns whether it wrote."""
    if raw["reviewed"] == head:
        return False
    text = json.dumps({**raw, "reviewed": head}, indent=2, ensure_ascii=False) + "\n"
    tmp = path.with_name(f"{path.name}.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)
    return True


def gh_api(endpoint: str) -> dict:
    try:
        result = subprocess.run(
            ["gh", "api", endpoint], capture_output=True, text=True, check=False
        )
    except FileNotFoundError as error:
        raise UpstreamCheckError("gh CLI not found on PATH") from error
    if result.returncode != 0:
        error = UpstreamCheckError
        if "(HTTP 404)" in result.stderr:
            error = NoCommonAncestorError if "No common ancestor" in result.stderr else NotFoundError
        raise error(f"gh api {endpoint} failed: {result.stderr.strip()}")
    try:
        return json.loads(result.stdout)
    except json.JSONDecodeError as error:
        raise UpstreamCheckError(f"gh api {endpoint} returned invalid JSON: {error}") from error


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--since", help="base commit SHA (default: reviewed in upstream-watch.json)")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    advance = parser.add_mutually_exclusive_group()
    advance.add_argument(
        "--advance-if-quiet",
        dest="advance_on",
        action="store_const",
        const=frozenset({Result.QUIET}),
        default=frozenset(),
        help="set reviewed to head when the new commits need no review",
    )
    advance.add_argument(
        "--mark-reviewed",
        dest="advance_on",
        action="store_const",
        const=frozenset({Result.QUIET, Result.SIGNAL}),
        help="set reviewed to head unless head already is the base",
    )
    args = parser.parse_args(argv)

    try:
        try:
            raw = json.loads(args.config.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as error:
            raise UpstreamCheckError(f"cannot read {args.config}: {error}") from error
        config = parse_config(raw)
        if args.since is not None and not SHA_RE.match(args.since):
            raise UpstreamCheckError(f"--since must be a commit SHA, got: {args.since!r}")
        base = args.since or config.reviewed

        # Pin head to a SHA first: the compare payload names no head commit, and its
        # commit list stops at 250, so the last listed commit is not always the head.
        try:
            head = gh_api(f"repos/{config.repo}/commits/{config.branch}")["sha"]
            try:
                payload = gh_api(f"repos/{config.repo}/compare/{base}...{head}")
            except NoCommonAncestorError:
                payload = None
            try:
                contents = gh_api(f"repos/{config.repo}/contents/{config.roles_file}?ref={head}")
            except NotFoundError:
                contents = None
            roles = check_roles(contents, config)
            report = (
                unrelated_report(config, base, head, roles)
                if payload is None
                else parse_compare(payload, config, head, roles)
            )
        except (KeyError, TypeError, AttributeError, IndexError) as error:
            raise UpstreamCheckError(f"unexpected compare payload: {error!r}") from error
    except UpstreamCheckError as error:
        print(f"upstream_check: {error}", file=sys.stderr)
        return EXIT_ERROR

    print(render_markdown(report))
    result = classify(report)
    if result in args.advance_on:
        try:
            if write_reviewed(args.config, raw, report.head):
                print(f"upstream_check: set reviewed to {report.head} in {args.config}", file=sys.stderr)
        except OSError as error:
            print(f"upstream_check: cannot write {args.config}: {error}", file=sys.stderr)
            return EXIT_ERROR
    return result


if __name__ == "__main__":
    sys.exit(main())
