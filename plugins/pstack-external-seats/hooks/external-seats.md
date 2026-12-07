## External seats on pstack panels and roles

Every pstack panel here gets one external seat per entry in this list, after its Claude entries from the sheet: {{EXTERNAL_MODELS}}. Each entry names its runner and the model ID that runner takes:

| Entry | Runner |
| --- | --- |
| `opencode:provider/model` | the OpenCode client |
| `pi:provider/model` | Pi |
| `dsh:provider/model` | DeepSeek Harness, `dsh --profile headless` |
| `cursor:model` | the Cursor CLI, `cursor-agent` |
| `codex:model` | Codex, `codex exec` |
| `agy:model` | the Antigravity CLI, `agy` |

The `Agent` tool's `model` takes only Claude families, so these seats run outside Claude Code through `{{SEAT_RUNNER}}`. The sheet and every `Agent` call keep Claude slugs; the external entries go only to the script.

| Sheet line | Seat mode | How the seats join |
| --- | --- | --- |
| `arena runners` | `write` | added to the runner fan-out |
| `architect runners` | `write` | added to the runner fan-out |
| `interrogate reviewers` | `write` | added to the adversary fan-out, each in its own worktree with the scope's uncommitted changes copied in |
| `arena cross-judge pool` | `readonly` | candidates for the one judge, chosen by arena's rule |

{{ROLE_SEATS}}

Dispatch each seat like this:

1. Write the seat's prompt to a file: the same task, grounding, and output instructions its Claude peers get. The child loads no `CLAUDE.md`, no skill, and no subagent definition, so the prompt carries every convention the seat needs. Where the Claude seat would load a skill, a rubric, or a subagent definition (a `poteto-agent` delegate reads poteto-mode's `SKILL.md`; a thermos reviewer reads its thermo-nuclear rubric; the no-comments reviewer reads the comment-sicko definition), give the seat that file's absolute path and tell it to read the file in full first. A `readonly` seat may have no shell, so give it the diff as a file path it can read.
2. Give a `write` seat its own worktree or output directory before dispatch. A write seat runs with no permission gate on any runner, so that directory is the seat's only isolation. Tell a write seat not to commit: its changes stay uncommitted in that directory, where you review them like a subagent's.
3. Run `{{SEAT_RUNNER}} <write|readonly> <entry> <workdir> <prompt-file> <effort>` via Bash with `run_in_background: true`, in the same message as the panel's `Agent` calls. `<entry>` is the entry as written, runner prefix included. `<effort>` is the level the Claude seats get; `session` omits it. Pi and Codex seats use the effort; the other runners ignore it.
4. Every seat except Pi writes each event as it arrives, one JSON line per event, to `<workdir>/.seat-events-<runner>-<model>.jsonl` with each `/` in the model ID written as `+`, so `opencode:opencode/glm-5.3-flash-free` logs to `.seat-events-opencode-opencode+glm-5.3-flash-free.jsonl`. Read a seat's file to follow it while it runs. These files are logs, not the seats' artifacts, so leave every `.seat-events-*.jsonl` out of anything you graft or commit. A seat still running after 30 minutes is killed and exits 124; the `SEAT_TIMEOUT` environment variable sets another limit in seconds.
5. Read the seat's final message from the command's output and its artifacts by path, like any candidate. Name the entry in the verdict so per-model attribution holds. When a seat exits non-zero or returns nothing, report it and finish the panel on the remaining seats. A role with no seat left falls back to its sheet line, and the report says so.
