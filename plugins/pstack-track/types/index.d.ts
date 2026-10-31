// The state contract: every type the pstack-track atoms hold. Self-contained by the validator's rule, so the hooks
// import their state types from here.

// The .audit record (record.ts parses it).
export type StepState = 'done' | 'skipped' | 'current' | 'todo'
/** text is the step line as written; note joins the indented lines under it, the skip: reason among them. */
export type Step = { state: StepState; text: string; note: string }
export type Task = { text: string; done: boolean; ask: boolean; note: string }
export type Round = { n: number; at: number; request: string; purpose: string; tasks: Task[] }
export type Track = {
  file: string
  title: string
  request: string
  purpose: string
  decisions: string[]
  startedAt: number
  workflow: string
  steps: Step[]
  rounds: Round[]
  mtimeMs: number
  cancelled: string | null
}

// What ran this session (activity.ts reduces it).
export type Ms = number
/** The id agent.spawn answers and every loop event carries. Branded so a tool_use_id cannot stand in for it. */
export type AgentId = string & { readonly __brand: 'AgentId' }
/** The Agent or Bash tool call's id: the join between tool.call (effort, requested model) and agent.spawn. */
export type ToolUseId = string & { readonly __brand: 'ToolUseId' }
export type ActorId = 'main' | AgentId
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max'
/** live: the hooks saw it. replayed: rebuilt from the transcript after --continue, so it has no times. */
export type Origin = 'live' | 'replayed'

/** Mirrors the engine's TurnCompleteReason; activity.ts asserts the two stay equal. */
export type EndReason = 'answer' | 'aborted' | 'refusal' | 'error'

export type Running = { state: 'running' }
export type Done = {
  state: 'done'
  /** null on a replayed card: the transcript carries no clock. */
  endedAt: Ms | null
  durationMs: number | null
  /** 'unknown' when no turn.complete was heard: a replayed launch whose result the transcript does not hold. */
  reason: EndReason | 'unknown'
  report: string
  reportChars: number
}

export type AgentCard = {
  id: AgentId
  toolUseId: ToolUseId | null
  parent: ActorId
  /** agent.spawn's resolved subagentType: 'pstack:poteto-agent', 'general-purpose', 'Explore', 'fork', ... '?' on a stub. */
  type: string
  name: string | null
  /** The resolved model id from agent.spawn's answer; modelAlias() shortens it for the card. '' on a stub. */
  model: string
  /** Request-only: tool.call Agent's effort. null renders as 既定, never as a level. */
  effort: Effort | null
  description: string
  brief: string
  briefChars: number
  background: boolean
  startedAt: Ms | null
  run: Running | Done
  lastCall: { at: Ms; text: string } | null
  written: string[]
  /** The rebuild could not confirm every write: a write call whose result the transcript did not store, or a
   *  transcript it could not read. written then holds only the confirmed ones. Never set on a live card. */
  unseenWrites: boolean
  origin: Origin
}

export type Seat = {
  toolUseId: ToolUseId
  parent: ActorId
  mode: 'write' | 'readonly'
  /** The list entry as written: 'opencode:prov/model', 'pi:prov/model' or 'cursor:model'. */
  entry: string
  runner: 'opencode' | 'pi' | 'cursor'
  model: string
  effort: string
  promptFile: string
  brief: string | null
  /** From the Bash result; the join to the Stop snapshot's background_tasks[].id. */
  backgroundTaskId: string | null
  startedAt: Ms | null
  /** done.how names the route that ended it, so a wrong guess is visible in the detail. */
  run: Running | { state: 'done'; endedAt: Ms | null; how: 'snapshot' | 'replayed' }
  origin: Origin
}

export type PrAction = 'created' | 'edited' | 'merged' | 'commented' | 'closed' | 'reopened' | 'ready' | 'draft' | 'auto-merge-enabled' | 'auto-merge-disabled'
export type Commit = { kind: 'commit'; toolUseId: ToolUseId; by: ActorId; at: Ms | null; sha: string; branch: string | null; subject: string | null }
export type Pr = { kind: 'pr'; toolUseId: ToolUseId; by: ActorId; at: Ms | null; number: number; url: string | null; action: PrAction }
export type Change = Commit | Pr
export type SkillUse = { toolUseId: ToolUseId; by: ActorId; at: Ms | null; skill: string; args: string | null }
export type Call = { toolUseId: ToolUseId; at: Ms; tool: string; text: string }

export type Main = {
  working: boolean
  since: Ms
  lastCall: { at: Ms; text: string } | null
  calls: Call[]
  written: string[]
}

/** What an agent did before its card existed: a write or a call recorded ahead of its start. The card its start or its
 *  end makes takes it; an agent that never gets a card (a workflow agent, a teammate) is never drawn. */
export type Held = { written: string[]; lastCall: { at: Ms; text: string } | null }

/** What tool.call Agent knew before agent.spawn answered. Kept until the spawn joins it, or dropped after PENDING_TTL_MS. */
export type PendingSpawn = { at: Ms | null; parent: ActorId; effort: Effort | null; requestedModel: string | null; description: string; prompt: string }
export type Rebuilt = { at: Ms; rows: number; agents: number; nestedDenied: number }

export type Activity = {
  agents: Record<AgentId, AgentCard>
  pending: Record<ToolUseId, PendingSpawn>
  /** Kept for CAP.held agents at most, the oldest dropped first. */
  held: Record<AgentId, Held>
  seats: Record<ToolUseId, Seat>
  changes: Change[]
  skills: SkillUse[]
  main: Main
  /** The .audit records this session wrote, by file name, main's and every agent's, in the order first written. The
   *  pane draws one of these before another session's. */
  records: string[]
  /** Set once a transcript replay ran; the 済み head shows 復元 while a replayed card is on the board. */
  rebuilt: Rebuilt | null
}

// The open detail (board.ts presses it).
/** The press keys on the frame (the screen before any press). Pressing one opens its block at the bottom. */
export type FrameKey =
  | 'task'
  | 'steps'
  | `step:${number}`
  | 'rounds'
  | `round:${number}`
  | `task:${number}:${number}`
  | 'decisions'
  | 'elsewhere'
  | 'activity'
  | `agent:${string}`
  | `seats:${string}`
  | 'changes'
  | 'history'
  | 'legend'
  | 'rebuilt'
/** A key drawn inside an open block. Pressing one toggles in place there and leaves the frame's open key alone. */
export type InnerKey = `${FrameKey}/${string}` | `seat:${string}`
export type Key = FrameKey | InnerKey
/** At most one frame block is open (the owner's replace choice), plus what was opened inside it. */
export type Open = { frame: Key | null; inner: Key[] }

declare module 'claude-code' {
  interface PluginState {
    'pstack-track': {
      /** Parsed .audit records, rewritten whole every tick by refresh(). */
      tracks: Shaped<Track[]>
      /** Everything the observers saw. Written only through activity.ts's reduce(). */
      activity: Shaped<Activity>
      /** The open detail: at most one frame key, plus the keys opened inside its block. Written only through board.ts's press(). */
      open: Shaped<Open>
      now: number
      auditDir: string
    }
  }
}
