import base64
import contextlib
import io
import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools import upstream_check as uc

BASE = "a" * 40
HEAD = "b" * 40

RAW_CONFIG = {
    "repo": "owner/upstream",
    "branch": "main",
    "reviewed": BASE,
    "dependencies": ["plugins/pstack/skills/arena/", "plugins/pstack/models.json"],
    "overlap_keywords": ["opencode", "External Model"],
    "roles": ["arena runners", "interrogate reviewers"],
    "roles_file": "plugins/pstack/models.json",
}
CONFIG = uc.parse_config(RAW_CONFIG)


def roles_contents(*names):
    data = {"tiers": {}, "roles": [{"role": name, "models": "judge"} for name in names]}
    return {"type": "file", "encoding": "base64", "content": base64.b64encode(json.dumps(data).encode()).decode()}


ALL_ROLES = uc.check_roles(roles_contents("feature, refactoring", "arena runners", "interrogate reviewers"), CONFIG)


def commit(sha, message):
    return {
        "sha": sha,
        "author": {"login": "someone"},
        "commit": {"message": message, "author": {"name": "Someone", "date": "2026-10-20T00:00:00Z"}},
    }


def compare_payload(files, commits=None, total_commits=None, status="ahead", base=BASE):
    commits = [commit(HEAD, "Change things\n\nBody")] if commits is None else commits
    return {
        "status": status,
        "total_commits": len(commits) if total_commits is None else total_commits,
        "base_commit": {"sha": base},
        "commits": commits,
        "files": files,
    }


def file_change(filename, patch, status="modified", **extra):
    return {"filename": filename, "status": status, "patch": patch, "changes": 1, **extra}


def render(payload, roles=ALL_ROLES):
    report = uc.parse_compare(payload, CONFIG, HEAD, roles)
    return report, uc.render_markdown(report)


def section(markdown, heading):
    start = markdown.index(f"## {heading}\n")
    end = markdown.find("\n## ", start + 1)
    return markdown[start : end if end != -1 else None]


class UpstreamCheckTest(unittest.TestCase):
    def test_dependency_change_without_other_signals_is_quiet(self):
        report, md = render(
            compare_payload(
                [
                    file_change("plugins/pstack/skills/arena/SKILL.md", "@@ -1 +1 @@\n-old\n+new"),
                    file_change("README.md", "@@ -1 +1 @@\n-old\n+new"),
                ]
            )
        )
        deps = section(md, "依存ファイルの変更")
        self.assertIn("`plugins/pstack/skills/arena/SKILL.md`", deps)
        self.assertNotIn("README.md", deps)
        self.assertEqual(uc.classify(report), uc.Result.QUIET)
        self.assertEqual(uc.Result.QUIET, 11)
        self.assertIn("判定: 確認不要", md)
        self.assertIn("すべてのロールが上流にあります。", section(md, "依存の破損（ロール）"))
        self.assertTrue(md.startswith(f"# pstack upstream: {BASE[:7]}...{HEAD[:7]}\n"))
        self.assertIn(f"https://github.com/owner/upstream/compare/{BASE}...{HEAD}", md)

    def test_rename_away_from_a_dependency_counts_as_a_dependency_change(self):
        _, md = render(
            compare_payload(
                [
                    file_change(
                        "plugins/pstack/skills/tournament/SKILL.md",
                        "",
                        status="renamed",
                        previous_filename="plugins/pstack/skills/arena/SKILL.md",
                    )
                ]
            )
        )
        deps = section(md, "依存ファイルの変更")
        self.assertIn("`plugins/pstack/skills/tournament/SKILL.md`", deps)
        self.assertIn("`plugins/pstack/skills/arena/SKILL.md`", deps)

    def test_keyword_on_added_line_is_a_signal_case_insensitively(self):
        report, md = render(
            compare_payload(
                [file_change("docs/providers.md", "@@ -0,0 +1,2 @@\n+Run panels on OpenCode Go\n+plain line")]
            )
        )
        overlap = section(md, "重なりの可能性（キーワード）")
        self.assertIn("`opencode`: 1 行", overlap)
        self.assertIn("`docs/providers.md`: `Run panels on OpenCode Go`", overlap)
        self.assertIn("変更はありません。", section(md, "依存ファイルの変更"))
        self.assertEqual(uc.classify(report), uc.Result.SIGNAL)
        self.assertEqual(uc.Result.SIGNAL, 10)
        self.assertIn("判定: 要確認（重なりの可能性）", md)

    def test_committed_config_ignores_opencode_the_runtime_but_catches_opencode_go(self):
        with open(uc.DEFAULT_CONFIG, encoding="utf-8") as f:
            config = uc.parse_config(json.load(f))
        runtime = compare_payload([file_change("docs/runtimes.md", "@@ -0,0 +1 @@\n+pstack runs on OpenCode too")])
        report = uc.parse_compare(runtime, config, HEAD, ALL_ROLES)
        self.assertEqual(report.overlap_hits, ())
        self.assertEqual(uc.classify(report), uc.Result.QUIET)
        seats = compare_payload([file_change("docs/seats.md", "@@ -0,0 +1 @@\n+add opencode-go/qwen-9 seats")])
        hits = uc.parse_compare(seats, config, HEAD, ALL_ROLES).overlap_hits
        self.assertEqual([hit.keyword for hit in hits], ["opencode-go"])

    def test_keyword_on_removed_or_context_line_is_not_a_hit(self):
        report, md = render(
            compare_payload(
                [
                    file_change(
                        "docs/providers.md",
                        "@@ -1,3 +1,2 @@\n an external model stays\n-opencode removed\n+unrelated",
                    )
                ]
            )
        )
        overlap = section(md, "重なりの可能性（キーワード）")
        self.assertIn("キーワードは見つかりませんでした。", overlap)
        self.assertNotIn("docs/providers.md", overlap)
        self.assertEqual(uc.classify(report), uc.Result.QUIET)

    def test_no_new_commits_exits_zero(self):
        report, md = render(compare_payload([], commits=[], status="identical"))
        self.assertEqual(uc.classify(report), uc.Result.UP_TO_DATE)
        self.assertEqual(uc.Result.UP_TO_DATE, 0)
        self.assertIn("新しいコミットはありません。やることはありません。", md)
        self.assertNotIn("## 次にやること", md)

    def test_each_kind_of_incomplete_scan_is_a_signal(self):
        plain = [file_change("src/a.txt", "@@ -1 +1 @@\n+x")]
        cases = {
            "400 件中 1 件だけです": compare_payload(plain, total_commits=400),
            f"上限の {uc.COMPARE_FILE_LIMIT} 件です": compare_payload(
                [file_change(f"src/f{i}.txt", "@@ -1 +1 @@\n+x") for i in range(uc.COMPARE_FILE_LIMIT)]
            ),
            "`big.bin`": compare_payload([{"filename": "big.bin", "status": "modified", "changes": 9}]),
        }
        for note, payload in cases.items():
            with self.subTest(note=note):
                report, md = render(payload)
                self.assertEqual(uc.classify(report), uc.Result.SIGNAL)
                self.assertIn("判定: 要確認（未検査の差分）", md)
                self.assertIn(note, md)
        report, _ = render(compare_payload(plain))
        self.assertEqual(uc.classify(report), uc.Result.QUIET)

    def test_role_missing_upstream_is_a_signal(self):
        roles = uc.check_roles(roles_contents("arena runners", "interrogate critics"), CONFIG)
        report, md = render(compare_payload([]), roles)
        self.assertEqual(uc.classify(report), uc.Result.SIGNAL)
        self.assertIn("判定: 要確認（依存の破損）", md)
        broken = section(md, "依存の破損（ロール）")
        self.assertIn("`interrogate reviewers` が上流のロール一覧にありません。", broken)
        self.assertNotIn("arena runners", broken)

    def test_missing_or_unreadable_roles_file_is_a_signal(self):
        cases = {
            "が上流にありません。": None,
            "を読めませんでした": {"content": base64.b64encode(b"{not json").decode()},
            "を読めませんでした（": [{"name": "models.json"}],
        }
        for note, contents in cases.items():
            with self.subTest(note=note):
                report, md = render(compare_payload([]), uc.check_roles(contents, CONFIG))
                self.assertEqual(uc.classify(report), uc.Result.SIGNAL)
                self.assertIn(f"`plugins/pstack/models.json` {note}", md)

    def test_base_off_upstream_history_is_a_signal(self):
        cases = {
            "diverged": compare_payload([file_change("src/a.txt", "@@ -1 +1 @@\n+x")], status="diverged"),
            "behind": compare_payload([], commits=[], status="behind"),
        }
        for status, payload in cases.items():
            with self.subTest(status=status):
                report, md = render(payload)
                self.assertEqual(uc.classify(report), uc.Result.SIGNAL)
                self.assertIn("判定: 要確認（履歴外の基点）", md)
                self.assertIn(f"基点 `{BASE[:7]}` は `main` の履歴にありません（status: {status}）", md)
        report = uc.unrelated_report(CONFIG, "acbfadf", HEAD, ALL_ROLES)
        md = uc.render_markdown(report)
        self.assertEqual(uc.classify(report), uc.Result.SIGNAL)
        self.assertIn("判定: 要確認（履歴外の基点）", md)
        self.assertIn(f"基点 `acbfadf` と `main` の先頭 `{HEAD[:7]}` には共通の祖先がありません。", md)
        self.assertNotIn("新しいコミット 0 件", md)

    def test_no_common_ancestor_report_does_not_claim_no_changes(self):
        md = uc.render_markdown(uc.unrelated_report(CONFIG, "acbfadf", HEAD, ALL_ROLES))
        for absent in ("変更はありません", "キーワードは見つかりませんでした", "新しいコミットはありません", "探しました", "上の変更を読み"):
            self.assertNotIn(absent, md)
        for heading in ("依存ファイルの変更", "重なりの可能性（キーワード）", "コミット一覧"):
            self.assertIn("検査していません", section(md, heading))

    def test_roles_do_not_matter_without_new_commits(self):
        report, _ = render(compare_payload([], commits=[], status="identical"), uc.check_roles(None, CONFIG))
        self.assertEqual(uc.classify(report), uc.Result.UP_TO_DATE)

    def test_upstream_text_cannot_mention_users(self):
        _, md = render(compare_payload([], commits=[commit(HEAD, "Thanks @someone, see `x`")]))
        self.assertIn("`` Thanks @someone, see `x` ``", section(md, "コミット一覧"))

    def test_config_rejects_unknown_keys_and_short_reviewed_sha(self):
        good = {
            "repo": "o/r",
            "branch": "main",
            "reviewed": BASE,
            "dependencies": ["a/"],
            "overlap_keywords": ["k"],
            "roles": ["r"],
            "roles_file": "m.json",
        }
        with self.assertRaises(uc.UpstreamCheckError):
            uc.parse_config({**good, "extra": 1})
        with self.assertRaises(uc.UpstreamCheckError):
            uc.parse_config({**good, "reviewed": "abc1234"})
        with self.assertRaises(uc.UpstreamCheckError):
            uc.parse_config({**good, "roles": []})


def fake_upstream(files):
    """Stand in for gh api: upstream main is at HEAD, and BASE...HEAD changes files."""

    def gh_api(endpoint):
        if endpoint == "repos/owner/upstream/commits/main":
            return {"sha": HEAD}
        if endpoint == f"repos/owner/upstream/compare/{BASE}...{HEAD}":
            return compare_payload(files)
        if endpoint == f"repos/owner/upstream/compare/{HEAD}...{HEAD}":
            return compare_payload([], commits=[], status="identical", base=HEAD)
        if endpoint == f"repos/owner/upstream/contents/plugins/pstack/models.json?ref={HEAD}":
            return roles_contents("arena runners", "interrogate reviewers")
        raise AssertionError(f"unexpected endpoint {endpoint}")

    return gh_api


QUIET_FILES = [file_change("plugins/pstack/skills/arena/SKILL.md", "@@ -1 +1 @@\n-old\n+new")]
SIGNAL_FILES = [file_change("docs/seats.md", "@@ -0,0 +1 @@\n+an external model seat")]


class AdvanceReviewedTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.config = Path(tmp.name) / "upstream-watch.json"
        self.original = json.dumps(RAW_CONFIG, indent=2) + "\n"
        self.config.write_text(self.original, encoding="utf-8")

    def run_main(self, files, *flags):
        with mock.patch.object(uc, "gh_api", fake_upstream(files)), contextlib.redirect_stdout(
            io.StringIO()
        ), contextlib.redirect_stderr(io.StringIO()):
            return uc.main(["--config", str(self.config), *flags])

    def test_advance_if_quiet_writes_head_only_on_a_quiet_result(self):
        self.assertEqual(self.run_main(SIGNAL_FILES, "--advance-if-quiet"), uc.Result.SIGNAL)
        self.assertEqual(self.config.read_text(encoding="utf-8"), self.original)

        self.assertEqual(self.run_main(QUIET_FILES, "--advance-if-quiet"), uc.Result.QUIET)
        self.assertEqual(self.config.read_text(encoding="utf-8"), self.original.replace(BASE, HEAD))

    def test_no_flag_never_writes(self):
        self.assertEqual(self.run_main(QUIET_FILES), uc.Result.QUIET)
        self.assertEqual(self.config.read_text(encoding="utf-8"), self.original)

    def test_mark_reviewed_writes_head_on_a_signal_and_a_rerun_writes_nothing(self):
        self.assertEqual(self.run_main(SIGNAL_FILES, "--mark-reviewed"), uc.Result.SIGNAL)
        marked = self.config.read_text(encoding="utf-8")
        self.assertEqual(marked, self.original.replace(BASE, HEAD))
        mtime = os.stat(self.config).st_mtime_ns

        self.assertEqual(self.run_main(SIGNAL_FILES, "--mark-reviewed"), uc.Result.UP_TO_DATE)
        self.assertEqual(self.config.read_text(encoding="utf-8"), marked)
        self.assertEqual(os.stat(self.config).st_mtime_ns, mtime)
        self.assertEqual(sorted(p.name for p in self.config.parent.iterdir()), ["upstream-watch.json"])

    def run_main_against_gh(self, compare_stderr, *flags):
        def run(command, **kwargs):
            endpoint = command[2]
            if endpoint == "repos/owner/upstream/commits/main":
                return subprocess.CompletedProcess(command, 0, json.dumps({"sha": HEAD}), "")
            if endpoint == f"repos/owner/upstream/compare/{BASE}...{HEAD}":
                return subprocess.CompletedProcess(command, 1, "", compare_stderr)
            if endpoint == f"repos/owner/upstream/contents/plugins/pstack/models.json?ref={HEAD}":
                contents = roles_contents("arena runners", "interrogate reviewers")
                return subprocess.CompletedProcess(command, 0, json.dumps(contents), "")
            raise AssertionError(f"unexpected endpoint {endpoint}")

        stdout = io.StringIO()
        with mock.patch.object(uc.subprocess, "run", run), contextlib.redirect_stdout(
            stdout
        ), contextlib.redirect_stderr(io.StringIO()):
            return uc.main(["--config", str(self.config), *flags]), stdout.getvalue()

    def test_no_common_ancestor_is_a_signal_that_keeps_the_base(self):
        stderr = f"gh: No common ancestor between {BASE} and {HEAD}. (HTTP 404)\n"
        result, md = self.run_main_against_gh(stderr, "--advance-if-quiet")
        self.assertEqual(result, uc.Result.SIGNAL)
        self.assertIn("判定: 要確認（履歴外の基点）", md)
        self.assertIn("すべてのロールが上流にあります。", section(md, "依存の破損（ロール）"))
        self.assertEqual(self.config.read_text(encoding="utf-8"), self.original)

    def test_a_base_unknown_upstream_is_still_an_error(self):
        result, md = self.run_main_against_gh("gh: Not Found (HTTP 404)\n", "--advance-if-quiet")
        self.assertEqual(result, uc.EXIT_ERROR)
        self.assertEqual(md, "")
        self.assertEqual(self.config.read_text(encoding="utf-8"), self.original)

    def test_the_two_flags_cannot_be_combined(self):
        with self.assertRaises(SystemExit):
            self.run_main(QUIET_FILES, "--advance-if-quiet", "--mark-reviewed")


if __name__ == "__main__":
    unittest.main()
