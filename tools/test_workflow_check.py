import contextlib
import io
import json
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from tools import workflow_check as wc

SKILL_MD = """# Poteto mode

## Playbooks

- **Bug fix.** A reported defect to reproduce.
- **Authoring or modifying a skill.** Writing a SKILL.md. File: `playbooks/authoring-a-skill.md`.
- **Opening a PR.** Invoked at the end of every other playbook.

**Project playbooks.** A repository can add playbooks of its own.

## Models

- **Not a playbook.** Listed after the section ends.
"""

PLAYBOOKS = {
    "bug-fix.md": "### Bug fix\n\n1. Reproduce.\n2. Root-cause.\n   3. An indented line is not a step.\n3. Fix.\n",
    "authoring-a-skill.md": "### Authoring\n\n1. Write it.\n2. Validate it.\n",
    "opening-a-pr.md": "### Opening a PR\n\n- **Commits.** Commit liberally.\n",
}

SKILL_PHASES = {"arena": 2, "architect": 1, "swarm": 3}


def stages(n):
    return [{"short": f"段{i}", "what": "する"} for i in range(n)]


def good_table():
    return {
        "Bug fix": {"name": "不具合修正", "summary": "直す", "steps": stages(3)},
        "Authoring or modifying a skill": {"name": "スキル作成", "summary": "書く", "steps": stages(2)},
        "Opening a PR": {"name": "PR を開く", "summary": "開く"},
        "Arena": {"name": "アリーナ", "summary": "比べる", "steps": stages(2)},
        "Architect": {"name": "設計", "summary": "描く", "steps": stages(1)},
        "Swarm": {"name": "並列作業", "summary": "分ける", "steps": stages(3)},
        "Retired": {"name": "引退", "summary": "上流にない項目は比べない", "steps": stages(9)},
    }


def table_source(table):
    head = "export type WorkflowInfo = { name: string }\n\nexport const WORKFLOWS: Record<string, WorkflowInfo> = "
    return head + json.dumps(table, ensure_ascii=False, indent=2) + "\n"


class WorkflowCheckTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.skills = Path(tmp.name) / "skills"
        playbooks = self.skills / "poteto-mode" / "playbooks"
        playbooks.mkdir(parents=True)
        (self.skills / "poteto-mode" / "SKILL.md").write_text(SKILL_MD, encoding="utf-8")
        for name, text in PLAYBOOKS.items():
            (playbooks / name).write_text(text, encoding="utf-8")
        for skill, phases in SKILL_PHASES.items():
            (self.skills / skill).mkdir()
            body = "".join(f"## Phase {chr(65 + i)}: Step\n\nText.\n\n" for i in range(phases))
            (self.skills / skill / "SKILL.md").write_text(f"# {skill}\n\n{body}## Models\n", encoding="utf-8")
        self.table = Path(tmp.name) / "workflows.ts"
        self.write_table(good_table())

    def write_table(self, table):
        self.table.write_text(table_source(table), encoding="utf-8")

    def run_check(self):
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(wc, "TABLE", self.table), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = wc.main([str(self.skills)])
        return code, out.getvalue().splitlines(), err.getvalue()

    def test_a_matching_table_exits_0_and_counts_every_workflow(self):
        code, out, err = self.run_check()
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(out, ["表は上流の 6 件と合っています。"])

    def test_a_playbook_missing_from_the_table_is_reported_with_both_counts(self):
        table = good_table()
        del table["Bug fix"]
        self.write_table(table)
        code, out, _ = self.run_check()
        self.assertEqual(code, 1)
        self.assertEqual(out, ["Bug fix: 表にありません（表の段階名 0 個、上流の段階 3 個）"])

    def test_a_skill_missing_from_the_table_is_reported(self):
        table = good_table()
        del table["Swarm"]
        self.write_table(table)
        code, out, _ = self.run_check()
        self.assertEqual(code, 1)
        self.assertEqual(out, ["Swarm: 表にありません（表の段階名 0 個、上流の段階 3 個）"])

    def test_an_entry_without_a_name_is_reported(self):
        table = good_table()
        del table["Opening a PR"]["name"]
        table["Architect"]["name"] = ""
        self.write_table(table)
        code, out, _ = self.run_check()
        self.assertEqual(code, 1)
        self.assertEqual(
            out,
            [
                "Opening a PR: 日本語の名前がありません（表の段階名 0 個、上流の段階 0 個）",
                "Architect: 日本語の名前がありません（表の段階名 1 個、上流の段階 1 個）",
            ],
        )

    def test_a_wrong_stage_count_is_reported_for_a_playbook_and_a_skill(self):
        table = good_table()
        table["Bug fix"]["steps"] = stages(4)
        table["Arena"]["steps"] = stages(1)
        self.write_table(table)
        code, out, _ = self.run_check()
        self.assertEqual(code, 1)
        self.assertEqual(
            out,
            [
                "Bug fix: 段階名の数が上流と違います（表の段階名 4 個、上流の段階 3 個）",
                "Arena: 段階名の数が上流と違います（表の段階名 1 個、上流の段階 2 個）",
            ],
        )

    def test_an_added_upstream_step_is_reported(self):
        path = self.skills / "poteto-mode" / "playbooks" / "authoring-a-skill.md"
        path.write_text(path.read_text(encoding="utf-8") + "3. Open a PR.\n", encoding="utf-8")
        code, out, _ = self.run_check()
        self.assertEqual(code, 1)
        self.assertEqual(
            out, ["Authoring or modifying a skill: 段階名の数が上流と違います（表の段階名 2 個、上流の段階 3 個）"]
        )

    def test_a_playbook_with_numbered_steps_and_no_labels_is_reported(self):
        table = good_table()
        del table["Authoring or modifying a skill"]["steps"]
        self.write_table(table)
        code, out, _ = self.run_check()
        self.assertEqual(code, 1)
        self.assertEqual(out, ["Authoring or modifying a skill: 段階名がありません（表の段階名 0 個、上流の段階 2 個）"])

    def test_a_missing_playbook_file_exits_2(self):
        (self.skills / "poteto-mode" / "playbooks" / "authoring-a-skill.md").unlink()
        code, out, err = self.run_check()
        self.assertEqual((code, out), (2, []))
        self.assertIn("authoring-a-skill.md", err)

    def test_a_missing_skill_file_exits_2(self):
        (self.skills / "swarm" / "SKILL.md").unlink()
        code, out, err = self.run_check()
        self.assertEqual((code, out), (2, []))
        self.assertIn("swarm", err)

    def test_a_missing_skills_folder_exits_2(self):
        self.skills = self.skills.parent / "nowhere"
        code, out, err = self.run_check()
        self.assertEqual((code, out), (2, []))
        self.assertIn("nowhere", err)

    def test_a_playbook_list_with_no_entries_exits_2(self):
        (self.skills / "poteto-mode" / "SKILL.md").write_text("# Poteto mode\n\n## Playbooks\n\n## Models\n", encoding="utf-8")
        code, out, err = self.run_check()
        self.assertEqual((code, out), (2, []))
        self.assertIn("no playbooks", err)

    def test_a_table_that_does_not_parse_exits_2(self):
        source = table_source(good_table())
        for broken in (
            source.replace('"Bug fix"', "'Bug fix'"),
            source.replace("export const WORKFLOWS", "const TABLE"),
            table_source([]),
            table_source({"Bug fix": {"name": "不具合修正", "steps": 3}}),
        ):
            with self.subTest(broken=broken[:40]):
                self.table.write_text(broken, encoding="utf-8")
                code, out, err = self.run_check()
                self.assertEqual((code, out), (2, []))
                self.assertIn("workflow_check:", err)

    def test_a_missing_table_exits_2(self):
        self.table.unlink()
        code, out, err = self.run_check()
        self.assertEqual((code, out), (2, []))
        self.assertIn("workflows.ts", err)

    def test_the_shipped_table_parses(self):
        self.assertIn("Feature", wc.read_table(wc.TABLE))


if __name__ == "__main__":
    unittest.main()
