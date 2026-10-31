# Write the pstack todo record so /track can draw it

The pstack-track plugin adds `/track`, a pane that draws the pstack todo checklist at `.audit/<task-slug>.todo.md`. Follow this format only when this session keeps that checklist, or when the owner runs `/pstack:arena`, `/pstack:architect`, or `/pstack:swarm` directly (see "Keep a record when the owner runs a skill directly"). The pane focuses on the most recently changed record that this session wrote, has no `中止:` line, and still has an unticked step or an open task. Until this session writes a record, it focuses on the most recently changed record in that state from any session. When every record this session wrote is finished or stopped, or no record is in that state, the pane says no task is in progress. It names the records in progress that other sessions wrote on a line under the title, and lists every record it does not draw under `▸ ほかのタスク`. Write and change the record only with the Write and Edit tools, never through Bash (`sed -i`, `cat >>`, or a heredoc). The pane knows a record as this session's only from those tools.

## Write the heading and header lines

Start the file with the heading, then these four lines:

```markdown
# 作業の見える化 /track の試作 (Prototype playbook)
目的: いま何のタスクのどの段階かを、ひと目で分かるようにする
開始: 2026-10-27 12:02
依頼: pstack の動きを図で見せる mod を試作する
決めたこと: 文章でなく図で示す · 全部日本語 · Esc では閉じない
```

- Write the task title in Japanese. Keep the playbook name in the parentheses in English, exactly as poteto-mode names it, such as `Feature`, `Prototype`, `Bug fix`, or `Investigation`. For a skill run directly, name the skill instead, as the last section shows. The pane maps that name to its stage labels.
- Write `開始:` as `YYYY-MM-DD HH:MM` in local time. The pane reads each round's time against this date.
- Join the `決めたこと:` items with ` · `. Add an item when the owner settles a decision.

## Tick the playbook steps as you go

Copy the playbook steps in verbatim, in English, as poteto-mode requires. Tick each step as soon as it is done. The first unticked step is the current stage on the pane's stage rail. Tick a skipped step too, and keep its `skip: <reason>` line under it, indented two spaces.

## Record each round under `## Task`

Under `## Task`, open one `### 第 N 回 HH:MM` section per round, numbered from 1, with the time the round opened. Start each round with its own `依頼:` and `目的:` lines, then list its tasks.

```markdown
## Task

### 第 1 回 12:02
依頼: playbook トラッカーを試作する。文脈は文章でなく図で見せる
目的: 見ただけで何をしているかが分かる図を作る
- [x] 試作の mod /track を作る
  記号のレールと木の 2 案。状況は .audit の記録から読む
- [x] Operator: 本番のセッションで /track を開いて判断する
  あなた: 凡例も見出しもなく、段階名が略語で分からない

### 第 2 回 12:12
依頼: 表示と説明を増やして分かりやすくする
目的: 記号と略語の意味を、図の中で読めるようにする
- [ ] 日本語の見出しと凡例を足す
- [ ] Operator: 詳しい表示を見て判断する
```

- Write task text and notes in Japanese.
- Write a note on the line under its task, indented exactly two spaces. The pane drops a line indented three or more spaces.
- Start a task that waits on the owner with `Operator:`. The pane counts each open `Operator:` task as waiting on the owner.

## Open a new round on each correction

When the owner asks for a correction:

1. Write the owner's words as a note on the finished `Operator:` task, after `あなた: `.
2. Open the next round with `### 第 N 回 HH:MM` at the current time, with its own `依頼:` and `目的:`.
3. Untick the steps from the build step on: step 3 in Prototype, step 4 in Feature, and step 3 in Bug fix. The stage rail moves back to the build step.

## Write `中止:` when the owner stops the task

When the owner stops the task, or changes direction and drops it, write a `中止:` line with the reason among the header lines, after `決めたこと:`:

```markdown
中止: README の手順に切り替えた (readme-setup)
```

Leave the unfinished steps and tasks unticked. Do not tick them or add `skip:` lines to close the record. The pane then marks the task `✕ 中止` in its list of tasks and never picks it as the current task.

## Keep a record when the owner runs a skill directly

When the owner runs `/pstack:arena`, `/pstack:architect`, or `/pstack:swarm` directly and no playbook record covers the work, keep `.audit/<task-slug>.todo.md` in the same format. Write it when the skill opens its todolist, before the first phase.

End the heading with `(Arena skill)`, `(Architect skill)`, or `(Swarm skill)`. Write the header lines as above. Then copy the skill's phases as numbered steps, in English, in this order:

- Arena: `1. Frame`, `2. Fan out`, `3. Cross-judge`, `4. Pick`, `5. Graft`, `6. Verify`. The arena skill names its phases A to F without numbers. Number them 1 to 6.
- Architect: `1. Ground`, `2. Sketch`, `3. Agree`, `4. Implement`, `5. Scrap`.
- Swarm: `1. Frame`, `2. Fan out`, `3. Aggregate`, `4. Report`.

```markdown
# /track の表示の案を比べる (Arena skill)
目的: いちばん読みやすい表示の案を選ぶ
開始: 2026-10-27 17:30
依頼: /track の表示の案を arena で比べる
決めたこと: 席は 3 つ

- [x] 1. Frame
- [ ] 2. Fan out
- [ ] 3. Cross-judge
- [ ] 4. Pick
- [ ] 5. Graft
- [ ] 6. Verify
```

Tick and skip the phases as you tick and skip playbook steps. When one of these skills runs inside a playbook step, do not open a second record. The playbook's record covers it.

## Write each `Agent` description in Japanese

Write the `description` of every `Agent` tool call in Japanese, such as `段階名の表を埋める`, whether or not this session keeps a record. The pane draws each subagent as a card on its 済み | 動いている board, and the card shows that description beside the agent type and the model.
