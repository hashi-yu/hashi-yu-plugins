import base64
import json
import unittest

from tools import upstream_check as uc

BASE = "a" * 40
HEAD = "b" * 40

CONFIG = uc.parse_config(
    {
        "repo": "owner/upstream",
        "branch": "main",
        "reviewed": BASE,
        "dependencies": ["plugins/pstack/skills/arena/", "plugins/pstack/models.json"],
        "overlap_keywords": ["opencode", "External Model"],
        "roles": ["arena runners", "interrogate reviewers"],
        "roles_file": "plugins/pstack/models.json",
    }
)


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


def compare_payload(files, commits=None, total_commits=None, status="ahead"):
    commits = [commit(HEAD, "Change things\n\nBody")] if commits is None else commits
    return {
        "status": status,
        "total_commits": len(commits) if total_commits is None else total_commits,
        "base_commit": {"sha": BASE},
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


if __name__ == "__main__":
    unittest.main()
