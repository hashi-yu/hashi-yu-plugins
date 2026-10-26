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
    }
)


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


def render(payload):
    report = uc.parse_compare(payload, CONFIG, HEAD)
    return report, uc.render_markdown(report)


def section(markdown, heading):
    start = markdown.index(f"## {heading}\n")
    end = markdown.find("\n## ", start + 1)
    return markdown[start : end if end != -1 else None]


class UpstreamCheckTest(unittest.TestCase):
    def test_dependency_path_change_is_listed_under_its_section(self):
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
        self.assertEqual(uc.exit_code(report), uc.EXIT_NEW_COMMITS)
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

    def test_keyword_on_added_line_is_an_overlap_hit_case_insensitively(self):
        _, md = render(
            compare_payload(
                [file_change("docs/providers.md", "@@ -0,0 +1,2 @@\n+Run panels on OpenCode Go\n+plain line")]
            )
        )
        overlap = section(md, "重なりの可能性（キーワード）")
        self.assertIn("`opencode`: 1 行", overlap)
        self.assertIn("`docs/providers.md`: `Run panels on OpenCode Go`", overlap)
        self.assertIn("変更はありません。", section(md, "依存ファイルの変更"))

    def test_keyword_on_removed_or_context_line_is_not_a_hit(self):
        _, md = render(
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

    def test_no_new_commits_exits_zero(self):
        report, md = render(compare_payload([], commits=[], status="identical"))
        self.assertEqual(uc.exit_code(report), uc.EXIT_UP_TO_DATE)
        self.assertIn("新しいコミットはありません。やることはありません。", md)
        self.assertNotIn("## 次にやること", md)

    def test_truncated_commit_and_file_lists_are_noted(self):
        files = [file_change(f"src/f{i}.txt", "@@ -1 +1 @@\n+x") for i in range(uc.COMPARE_FILE_LIMIT)]
        _, md = render(compare_payload(files, total_commits=400))
        self.assertIn("400 件中 1 件だけです", md)
        self.assertIn(f"上限の {uc.COMPARE_FILE_LIMIT} 件です", md)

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
        }
        with self.assertRaises(uc.UpstreamCheckError):
            uc.parse_config({**good, "extra": 1})
        with self.assertRaises(uc.UpstreamCheckError):
            uc.parse_config({**good, "reviewed": "abc1234"})


if __name__ == "__main__":
    unittest.main()
