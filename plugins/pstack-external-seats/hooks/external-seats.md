## External seats on pstack panels

Every pstack panel here gets three external seats after its Claude entries from the sheet: `opencode-go/deepseek-v4-pro`, `opencode-go/grok-4.7`, `opencode-go/kimi-k3`. The `Agent` tool's `model` takes only Claude families, so these seats run on Pi, which is signed in to OpenCode Go, through `{{PI_RUNNER}}`. The sheet and every `Agent` call keep Claude slugs; the external IDs go only to the script.

| Sheet line | Seat mode | How the seats join |
| --- | --- | --- |
| `arena runners` | `write` | added to the runner fan-out |
| `architect runners` | `write` | added to the runner fan-out |
| `interrogate reviewers` | `readonly` | labeled after the Claude reviewers |
| `arena cross-judge pool` | `readonly` | candidates for the one judge, chosen by arena's rule |

Dispatch each seat like this:

1. Write the seat's prompt to a file: the same task, grounding, and output instructions its Claude peers get. The child loads no `CLAUDE.md`, so the prompt carries every convention the seat needs. A `readonly` seat has no shell, so give it the diff as a file path it can read.
2. Give a `write` seat its own worktree or output directory before dispatch. Pi runs with no permission gate, so that directory is the seat's only isolation.
3. Run `{{PI_RUNNER}} <write|readonly> <model> <workdir> <prompt-file> <effort>` via Bash with `run_in_background: true`, in the same message as the panel's `Agent` calls. `<effort>` is the level the Claude seats get; `session` omits it.
4. Read the seat's final message from the command's output and its artifacts by path, like any candidate. Name the model in the verdict so per-model attribution holds. When a seat exits non-zero or returns nothing, report it and finish the panel on the remaining seats.
