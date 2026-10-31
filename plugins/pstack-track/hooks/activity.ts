// The domain of "what ran this session": every subagent, external seat, commit, PR and skill the hooks saw, and the
// main loop's state. One value, written only through reduce(). This module imports no engine value: the parsers at
// the bottom take the engine's event objects as plain data and return domain events, so every function here runs
// in a test with no engine.

import type { AgentSpawnInput, AgentSpawnResult, SessionMessage, ToolCallInput, ToolCallResult, TurnCompleteInput, TurnCompleteReason, TurnStartInput } from 'claude-code'
import type { Activity, ActorId, AgentCard, AgentId, Change, Commit, Done, Effort, EndReason, Held, Ms, Origin, Pr, PrAction, Running, Seat, ToolUseId } from '../types'

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
type Assert<T extends true> = T
/** The contract cannot import the engine, so it mirrors TurnCompleteReason as EndReason; this fails tsc if they drift. */
type _EndReasonMirrorsEngine = Assert<Equal<EndReason, TurnCompleteReason>>

/** Every unbounded input is clipped at one of these, so the atom stays small whatever the session does. */
export const CAP = {
  brief: 2000,
  report: 2000,
  call: 120,
  written: 40,
  records: 20,
  changes: 200,
  skills: 100,
  calls: 60,
  agents: 200,
  held: 20,
  seats: 60,
} as const

/** Tools whose calls count as an actor's activity. Read, Grep and Glob are left out: they would redraw the pane on
 *  every file read and tell the owner nothing the description does not. */
export const NOTABLE_TOOLS: readonly string[] = ['Agent', 'Bash', 'Skill', 'Write', 'Edit', 'NotebookEdit', 'AskUserQuestion']

const RUNNING: Running = { state: 'running' }

export const EMPTY: Activity = {
  agents: {},
  pending: {},
  held: {},
  seats: {},
  changes: [],
  skills: [],
  main: { working: false, since: 0, lastCall: null, calls: [], written: [] },
  records: [],
  rebuilt: null,
}

/** The domain events. Each carries its own clock stamp (null from a replay): the reducer never reads a clock. */
export type ActivityEvent =
  | { kind: 'agent.requested'; toolUseId: ToolUseId; at: Ms | null; parent: ActorId; effort: Effort | null; requestedModel: string | null; description: string; prompt: string }
  | { kind: 'agent.started'; toolUseId: ToolUseId | null; agentId: AgentId; at: Ms | null; parent: ActorId; type: string; name: string | null; model: string; description: string; prompt: string; background: boolean; resumed: boolean; origin: Origin }
  | { kind: 'agent.ended'; agentId: AgentId; at: Ms | null; durationMs: number | null; reason: TurnCompleteReason | 'unknown'; answer: string }
  | { kind: 'main.turn'; at: Ms; working: boolean }
  | { kind: 'call.seen'; toolUseId: ToolUseId; at: Ms; by: ActorId; tool: string; text: string }
  /** A file a Write, Edit or NotebookEdit changed, from its result: the path alone, since a transcript holds no time. */
  | { kind: 'write.seen'; by: ActorId; path: string }
  /** A replayed agent whose writes could not all be confirmed. */
  | { kind: 'writes.unseen'; by: AgentId }
  | { kind: 'commit.seen'; toolUseId: ToolUseId; at: Ms | null; by: ActorId; sha: string; branch: string | null; subject: string | null }
  | { kind: 'pr.seen'; toolUseId: ToolUseId; at: Ms | null; by: ActorId; number: number; url: string | null; action: PrAction }
  | { kind: 'skill.seen'; toolUseId: ToolUseId; at: Ms | null; by: ActorId; skill: string; args: string | null }
  | { kind: 'seat.started'; toolUseId: ToolUseId; at: Ms | null; parent: ActorId; mode: Seat['mode']; entry: string; runner: Seat['runner']; model: string; effort: string; promptFile: string; origin: Origin }
  | { kind: 'seat.task'; toolUseId: ToolUseId; backgroundTaskId: string }
  | { kind: 'seat.brief'; toolUseId: ToolUseId; brief: string }
  | { kind: 'seats.snapshot'; at: Ms; live: readonly { id: string; command: string | null }[] }
  | { kind: 'rebuilt'; at: Ms; rows: number; agents: number; nestedDenied: number }

/** A pending request older than this with no spawn is dropped (a denied or failed Agent call). */
export const PENDING_TTL_MS = 10 * 60 * 1000

const chars = (text: string, n: number) => [...text].slice(0, n).join('')
const clipped = (text: string, n: number) => ({ text: chars(text, n), count: [...text].length })

const stubCard = (id: AgentId): AgentCard => ({
  id,
  toolUseId: null,
  parent: 'main',
  type: '?',
  name: null,
  model: '',
  effort: null,
  description: '',
  brief: '',
  briefChars: 0,
  background: false,
  startedAt: null,
  run: RUNNING,
  lastCall: null,
  written: [],
  unseenWrites: false,
  origin: 'live',
})

const cardWithTool = (agents: Activity['agents'], toolUseId: ToolUseId) => Object.values(agents).find(card => card.toolUseId === toolUseId)

const appendUnique = (list: string[], item: string | null, cap: number) =>
  item === null || list.includes(item) ? list : [...list, item].slice(-cap)

const newer = (was: { at: Ms; text: string } | null, at: Ms, text: string) => (was === null || was.at <= at ? { at, text } : was)

const NOTHING_HELD: Held = { written: [], lastCall: null }

/** Keeps what an agent with no card did, moved to the newest place, and drops the oldest over CAP.held. */
function hold(a: Activity, id: AgentId, change: (was: Held) => Held): Activity {
  const { [id]: was = NOTHING_HELD, ...rest } = a.held
  return { ...a, held: Object.fromEntries([...Object.entries(rest), [id, change(was)]].slice(-CAP.held)) }
}

/** A card made for an agent seen first now takes what it did before, and the held entry goes. */
function adopt(a: Activity, card: AgentCard): { card: AgentCard; held: Activity['held'] } {
  const { [card.id]: early, ...held } = a.held
  return { card: early === undefined ? card : { ...card, written: early.written, lastCall: early.lastCall }, held }
}

/** The file name of an .audit record, by its name alone: the root the pane reads and the path a write names can spell
 *  one folder two ways, through a symlink. */
const recordName = (path: string): string | null => /\/\.audit\/([^/]+\.todo\.md)$/.exec(path)?.[1] ?? null

/**
 * The one writer. Pure and total: every event on every state returns a state, and the same event applied twice lands
 * on the same value, so a retry of update() or a replay over live data converges.
 *
 * The join rules it keeps:
 * - agent.requested and agent.started converge in either order. A start with no pending entry makes the card with
 *   effort null; a request that finds its card by its toolUseId sets its effort, none included, and fills its brief.
 * - agent.ended before its start makes a stub card, which the start then fills; a later start that is not a resume
 *   never reopens a done card. A resumed start reopens it with its own toolUseId, description, brief and model
 *   wherever they are not empty, and its request's effort, none included (with no request, the last run's); the next
 *   end closes it with its report. An end at or after the resumed
 *   start's time is that run's own, landed first, so the start leaves it done. An end before a running card's start
 *   is the earlier run's, landed after the resume, so it leaves the card running.
 * - A write or call by an agent with no card yet is held, and the card its start or end makes takes it.
 * - A replayed event (at null) creates an absent card or fills an empty field, and on a replayed card a replayed
 *   resume and its end replace the run before them. It never overwrites a time, a run or an effort that a live event
 *   set, because the rebuild may land after the first live turn began recording, and it fills a live card's effort
 *   only from that card's own call.
 * - seats.snapshot closes every running seat whose backgroundTaskId (or command) is absent, unless the seat started
 *   after the snapshot was taken.
 */
export function reduce(activity: Activity, event: ActivityEvent): Activity {
  const next = apply(activity, event)
  const at = 'at' in event ? event.at : null
  return at === null ? next : { ...next, pending: expire(next.pending, at) }
}

function apply(a: Activity, ev: ActivityEvent): Activity {
  switch (ev.kind) {
    case 'agent.requested': {
      const card = cardWithTool(a.agents, ev.toolUseId)
      if (card !== undefined) {
        const brief = card.brief === '' ? clipped(ev.prompt, CAP.brief) : { text: card.brief, count: card.briefChars }
        // The request names the card's current call, so its effort, none included, is this run's and replaces a resumed
        // card's last one; a replayed request only fills a live card's.
        const effort = ev.at === null && card.origin === 'live' ? (card.effort ?? ev.effort) : ev.effort
        const patched: AgentCard = { ...card, effort, brief: brief.text, briefChars: brief.count }
        return { ...a, agents: { ...a.agents, [card.id]: patched } }
      }
      const { kind: _kind, toolUseId, ...pending } = ev
      return { ...a, pending: { ...a.pending, [toolUseId]: pending } }
    }
    case 'agent.started': {
      const pending = ev.toolUseId === null ? undefined : a.pending[ev.toolUseId]
      const rest = { ...a.pending }
      if (ev.toolUseId !== null) delete rest[ev.toolUseId]
      const was = a.agents[ev.agentId]
      const brief = clipped(ev.prompt !== '' ? ev.prompt : (pending?.prompt ?? ''), CAP.brief)
      const fresh: AgentCard = {
        ...stubCard(ev.agentId),
        toolUseId: ev.toolUseId,
        parent: ev.parent,
        type: ev.type,
        name: ev.name,
        model: ev.model,
        effort: pending?.effort ?? null,
        description: ev.description !== '' ? ev.description : (pending?.description ?? ''),
        brief: brief.text,
        briefChars: brief.count,
        background: ev.background,
        startedAt: ev.at,
        origin: ev.origin,
      }
      if (was === undefined) {
        const { card, held } = adopt(a, fresh)
        return { ...a, pending: rest, held, agents: capAgents({ ...a.agents, [ev.agentId]: card }) }
      }
      const resumedLive = ev.resumed && ev.origin === 'live'
      // A spawn and a turn's end are recorded apart, so a resumed run's own end can land first. A done run that ended
      // at or after this start is this one's.
      const endedSince = was.run.state === 'done' && was.run.endedAt !== null && ev.at !== null && was.run.endedAt >= ev.at
      // A rebuild can read a launch still in flight and replay it as done with no time; its live start says it runs.
      const replayedOnly = ev.origin === 'live' && was.origin === 'replayed' && was.run.state === 'done' && was.run.endedAt === null
      // A resume is the agent's latest run, so its call's values come first; a replayed one never outranks a live card.
      const rerun = ev.resumed && (ev.origin === 'live' || was.origin === 'replayed')
      const [first, second] = rerun ? [fresh, was] : [was, fresh]
      const card: AgentCard = {
        ...was,
        toolUseId: first.toolUseId ?? second.toolUseId,
        parent: was.type === '?' ? fresh.parent : was.parent,
        type: was.type === '?' ? fresh.type : was.type,
        name: was.name ?? fresh.name,
        model: first.model === '' ? second.model : first.model,
        // A resume's request says its effort, none included; a resume with no request (a message) keeps the last run's.
        // A replayed start of another call leaves a live card's effort alone: null there is its call's 既定, not unknown.
        effort:
          rerun && pending !== undefined ? pending.effort
          : ev.origin === 'replayed' && was.origin === 'live' && ev.toolUseId !== was.toolUseId ? was.effort
          : (first.effort ?? second.effort),
        description: first.description === '' ? second.description : first.description,
        brief: first.brief === '' ? second.brief : first.brief,
        briefChars: first.brief === '' ? second.briefChars : first.briefChars,
        background: was.background || fresh.background,
        startedAt: resumedLive ? ev.at : (was.startedAt ?? ev.at),
        run: (resumedLive || replayedOnly) && !endedSince ? RUNNING : was.run,
        origin: ev.origin === 'live' ? 'live' : was.origin,
      }
      return { ...a, pending: rest, agents: { ...a.agents, [ev.agentId]: card } }
    }
    case 'agent.ended': {
      const known = a.agents[ev.agentId]
      // The transcript also holds this process's own launches, so a replayed end must not close a live card or replace
      // a live end. A replayed end after a replayed end is the later run's, since the transcript is in time order.
      if (known !== undefined && ev.at === null && (known.origin === 'live' || (known.run.state === 'done' && known.run.endedAt !== null))) return a
      if (known?.run.state === 'running' && ev.at !== null && known.startedAt !== null && ev.at < known.startedAt) return a
      const { card: was, held } = known !== undefined ? { card: known, held: a.held } : adopt(a, { ...stubCard(ev.agentId), origin: ev.at === null ? 'replayed' : 'live' })
      const report = clipped(ev.answer, CAP.report)
      const run: Done = { state: 'done', endedAt: ev.at, durationMs: ev.durationMs, reason: ev.reason, report: report.text, reportChars: report.count }
      return { ...a, held, agents: capAgents({ ...a.agents, [ev.agentId]: { ...was, run } }) }
    }
    case 'main.turn':
      return { ...a, main: { ...a.main, working: ev.working, since: ev.at } }
    case 'call.seen': {
      if (ev.by === 'main') {
        const seen = a.main.calls.some(call => call.toolUseId === ev.toolUseId)
        const calls = seen ? a.main.calls : [...a.main.calls, { toolUseId: ev.toolUseId, at: ev.at, tool: ev.tool, text: ev.text }].slice(-CAP.calls)
        return { ...a, main: { ...a.main, lastCall: newer(a.main.lastCall, ev.at, ev.text), calls } }
      }
      const card = a.agents[ev.by]
      if (card === undefined) return hold(a, ev.by, was => ({ ...was, lastCall: newer(was.lastCall, ev.at, ev.text) }))
      return { ...a, agents: { ...a.agents, [ev.by]: { ...card, lastCall: newer(card.lastCall, ev.at, ev.text) } } }
    }
    case 'writes.unseen': {
      const card = a.agents[ev.by]
      // A live card saw every write's result, so only a replayed one can miss some.
      return card === undefined || card.origin === 'live' || card.unseenWrites ? a : { ...a, agents: { ...a.agents, [ev.by]: { ...card, unseenWrites: true } } }
    }
    case 'write.seen': {
      const records = appendUnique(a.records, recordName(ev.path), CAP.records)
      if (ev.by === 'main') return { ...a, records, main: { ...a.main, written: appendUnique(a.main.written, ev.path, CAP.written) } }
      const card = a.agents[ev.by]
      if (card === undefined) return hold({ ...a, records }, ev.by, was => ({ ...was, written: appendUnique(was.written, ev.path, CAP.written) }))
      return { ...a, records, agents: { ...a.agents, [ev.by]: { ...card, written: appendUnique(card.written, ev.path, CAP.written) } } }
    }
    case 'commit.seen':
    case 'pr.seen': {
      const kind = ev.kind === 'commit.seen' ? 'commit' : 'pr'
      if (a.changes.some(change => change.toolUseId === ev.toolUseId && change.kind === kind)) return a
      const change: Change =
        ev.kind === 'commit.seen'
          ? { kind: 'commit', toolUseId: ev.toolUseId, by: ev.by, at: ev.at, sha: ev.sha, branch: ev.branch, subject: ev.subject }
          : { kind: 'pr', toolUseId: ev.toolUseId, by: ev.by, at: ev.at, number: ev.number, url: ev.url, action: ev.action }
      return { ...a, changes: [...a.changes, change].slice(-CAP.changes) }
    }
    case 'skill.seen': {
      if (a.skills.some(use => use.toolUseId === ev.toolUseId)) return a
      const { kind: _kind, ...use } = ev
      return { ...a, skills: [...a.skills, use].slice(-CAP.skills) }
    }
    case 'seat.started': {
      const was = a.seats[ev.toolUseId]
      const { kind: _kind, at, origin, ...fields } = ev
      const seat: Seat =
        was === undefined
          ? { ...fields, brief: null, backgroundTaskId: null, startedAt: at, run: origin === 'replayed' ? { state: 'done', endedAt: null, how: 'replayed' } : RUNNING, origin }
          : {
              ...was,
              startedAt: was.startedAt ?? at,
              origin: origin === 'live' ? 'live' : was.origin,
              // A rebuild can read a seat still in flight and replay it as done; its live launch says it runs.
              ...(origin === 'live' && was.run.state === 'done' && was.run.how === 'replayed' ? { run: RUNNING } : {}),
            }
      return { ...a, seats: capSeats({ ...a.seats, [ev.toolUseId]: seat }) }
    }
    case 'seat.task': {
      const was = a.seats[ev.toolUseId]
      return was === undefined ? a : { ...a, seats: { ...a.seats, [ev.toolUseId]: { ...was, backgroundTaskId: ev.backgroundTaskId } } }
    }
    case 'seat.brief': {
      const was = a.seats[ev.toolUseId]
      return was === undefined ? a : { ...a, seats: { ...a.seats, [ev.toolUseId]: { ...was, brief: chars(ev.brief, CAP.brief) } } }
    }
    case 'seats.snapshot': {
      const seats = { ...a.seats }
      for (const seat of Object.values(a.seats)) {
        if (seat.run.state !== 'running' || (seat.startedAt !== null && seat.startedAt > ev.at)) continue
        const alive = ev.live.some(task => (seat.backgroundTaskId !== null ? task.id === seat.backgroundTaskId : task.command?.includes(seat.promptFile) === true))
        if (!alive) seats[seat.toolUseId] = { ...seat, run: { state: 'done', endedAt: ev.at, how: 'snapshot' } }
      }
      return { ...a, seats }
    }
    case 'rebuilt': {
      const { kind: _kind, ...rebuilt } = ev
      return { ...a, rebuilt }
    }
  }
}

function expire(pending: Activity['pending'], at: Ms): Activity['pending'] {
  const kept = Object.entries(pending).filter(([, one]) => one.at === null || at - one.at <= PENDING_TTL_MS)
  return kept.length === Object.keys(pending).length ? pending : Object.fromEntries(kept)
}

/** Over CAP.agents, the oldest done cards go first; running cards are never dropped. */
function capAgents(agents: Activity['agents']): Activity['agents'] {
  const ids = Object.keys(agents) as AgentId[]
  if (ids.length <= CAP.agents) return agents
  const out = { ...agents }
  for (const id of ids) {
    if (Object.keys(out).length <= CAP.agents) break
    if (out[id]?.run.state === 'done') delete out[id]
  }
  return out
}

function capSeats(seats: Activity['seats']): Activity['seats'] {
  const ids = Object.keys(seats) as ToolUseId[]
  if (ids.length <= CAP.seats) return seats
  const out = { ...seats }
  for (const id of ids) {
    if (Object.keys(out).length <= CAP.seats) break
    if (out[id]?.run.state === 'done') delete out[id]
  }
  return out
}

// ---- Names the board shows. ------------------------------------------------------------------------------------------

/** Chip text per resolved subagent type. Proper nouns stay as pstack and Claude Code spell them. */
export const TYPE_SHORT: Readonly<Record<string, string>> = {
  'pstack:poteto-agent': 'poteto',
  'pstack:comment-sicko': 'sicko',
  'pstack:thermo-nuclear-review-subagent': 'tnr',
  'pstack:thermo-nuclear-code-quality-review-subagent': 'tnq',
  'general-purpose': 'general',
  Explore: 'Explore',
  Plan: 'Plan',
  fork: 'fork',
  'claude-code-guide': 'guide',
}

const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'] as const

/** The alias the owner reads: opus, sonnet, haiku, fable, or the id's last segment, at most 8 characters. */
export function modelAlias(modelId: string): string {
  if (modelId === '') return '?'
  const family = FAMILIES.find(name => modelId.includes(name))
  return family ?? chars(modelId.split('/').pop() ?? modelId, 8)
}

/** The chip: the Agent call's name when given, else TYPE_SHORT[type], else the type without 'pstack:' and a trailing
 *  '-agent' or '-subagent', at most 8 characters. Always something the events really said. */
export function chipOf(card: Pick<AgentCard, 'type' | 'name'>): string {
  if (card.name !== null && card.name !== '') return chars(card.name, 8)
  const short = TYPE_SHORT[card.type]
  if (short !== undefined) return short
  return chars(card.type.replace(/^pstack:/, '').replace(/-(sub)?agent$/, ''), 8)
}

// ---- Parsers: engine event objects in, domain events out. ----------------------------------------------------------------

type AgentCall = Extract<ToolCallInput, { tool: 'Agent' }>
type BashCall = Extract<ToolCallInput, { tool: 'Bash' }>

const actor = (agentId: string | undefined): ActorId => (agentId === undefined ? 'main' : (agentId as AgentId))
const toolUse = (id: string) => id as ToolUseId

/** tool.call {tool:'Agent'}, before next(e). The only place effort and the requested model alias appear. */
export function requested(e: AgentCall, at: Ms | null): ActivityEvent {
  return { kind: 'agent.requested', toolUseId: toolUse(e.tool_use_id), at, parent: actor(e.agentId), effort: e.effort ?? null, requestedModel: e.model ?? null, description: e.description, prompt: e.prompt }
}

/** agent.spawn once next(e) answered. Nothing for a workflow agent, a teammate or a deny: none is a card. */
export function started(e: AgentSpawnInput, r: AgentSpawnResult, at: Ms): readonly ActivityEvent[] {
  if (e.workflow !== undefined || e.isTeammate === true || r.deny !== undefined || r.agentId === undefined) return []
  return [
    {
      kind: 'agent.started',
      toolUseId: e.tool_use_id === '' ? null : toolUse(e.tool_use_id),
      agentId: r.agentId as AgentId,
      at,
      parent: actor(e.parentAgentId),
      type: e.subagentType,
      name: e.name ?? null,
      model: r.model,
      description: e.description,
      prompt: e.prompt,
      background: e.background,
      resumed: e.resume !== undefined,
      origin: 'live',
    },
  ]
}

/** turn.complete: main's end flips main.working; an agent's end closes its card with the report. */
export function ended(e: TurnCompleteInput, at: Ms): readonly ActivityEvent[] {
  return e.agentId === undefined
    ? [{ kind: 'main.turn', at, working: false }]
    : [{ kind: 'agent.ended', agentId: e.agentId as AgentId, at, durationMs: e.durationMs, reason: e.reason, answer: e.answer }]
}

/** turn.start on the main loop only. An agent's start is not heard by the hooks its spawn was nested in. */
export function began(e: Pick<TurnStartInput, 'agentId'>, at: Ms): readonly ActivityEvent[] {
  return e.agentId === undefined ? [{ kind: 'main.turn', at, working: true }] : []
}

/**
 * A command's simple commands, each as the words a POSIX shell splits it into: quotes removed, `\` escapes applied, a
 * redirection dropped with its file descriptor and target, and the list cut at each ; & | ( ) and newline outside
 * quotes, so && and || cut it too. Nothing is expanded.
 */
function shellWords(command: string): string[][] {
  const commands: string[][] = []
  let words: string[] = []
  let word: string | null = null
  /** The next word is a redirection's target, not an argument. */
  let target = false
  const endWord = () => {
    if (word !== null && target) target = false
    else if (word !== null) words.push(word)
    word = null
  }
  const endCommand = () => {
    endWord()
    target = false
    if (words.length > 0) commands.push(words)
    words = []
  }
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]!
    if (ch === "'") {
      const close = command.indexOf("'", i + 1)
      const to = close < 0 ? command.length : close
      word = (word ?? '') + command.slice(i + 1, to)
      i = to
    } else if (ch === '"') {
      let text = ''
      for (i++; i < command.length && command[i] !== '"'; i++) {
        const next = command[i + 1] ?? ''
        if (command[i] === '\\' && next !== '' && '"\\$`\n'.includes(next)) {
          if (next !== '\n') text += next
          i++
        } else text += command[i]
      }
      word = (word ?? '') + text
    } else if (ch === '\\') {
      const next = command[i + 1] ?? ''
      if (next !== '\n') word = (word ?? '') + next
      i++
    } else if (ch === ' ' || ch === '\t') endWord()
    else if (';&|()\n'.includes(ch)) endCommand()
    else if (ch === '<' || ch === '>') {
      if (word !== null && /^\d+$/.test(word)) word = null
      else endWord()
      if ('<>&|'.includes(command[i + 1] ?? ' ')) i++
      target = true
    } else word = (word ?? '') + ch
  }
  endCommand()
  return commands
}

export type SeatArgv = Pick<Seat, 'mode' | 'entry' | 'runner' | 'model' | 'promptFile' | 'effort'> & { workdir: string }

const SEAT_ENTRY = /^(opencode|pi|cursor):(.+)$/

/**
 * The seat runner's launch in a Bash command, read off its shell words: `seat_runner.py <write|readonly> <entry>
 * <workdir> <prompt-file> <effort>` as external-seats.md writes it, the runner at any path. All five words are there,
 * effort `session` included, since the runner refuses any other count. The whole contract with that plugin.
 */
export function seatArgv(command: string): SeatArgv | undefined {
  for (const words of shellWords(command)) {
    const at = words.findIndex(word => word.split('/').pop() === 'seat_runner.py')
    if (at < 0) continue
    const [mode, entry = '', workdir, promptFile, effort] = words.slice(at + 1)
    const runner = SEAT_ENTRY.exec(entry)
    if ((mode !== 'write' && mode !== 'readonly') || runner === null || workdir === undefined || promptFile === undefined || effort === undefined) continue
    return { mode, entry, runner: runner[1] as Seat['runner'], model: runner[2] ?? '', workdir, promptFile, effort }
  }
  return undefined
}

function seatLaunch(command: string, toolUseId: ToolUseId, by: ActorId, at: Ms | null, origin: Origin): ActivityEvent | undefined {
  const argv = seatArgv(command)
  if (argv === undefined) return undefined
  const { workdir: _workdir, ...seat } = argv
  return { kind: 'seat.started', toolUseId, at, parent: by, ...seat, origin }
}

function summaryOf(e: ToolCallInput): string {
  switch (e.tool) {
    case 'Bash':
      return e.description ?? e.command
    case 'Agent':
      return e.description
    case 'Skill':
      return e.skill
    case 'Write':
    case 'Edit':
      return e.file_path
    case 'NotebookEdit':
      return e.notebook_path
    default:
      return ''
  }
}

function writtenPath(e: ToolCallInput): string | null {
  switch (e.tool) {
    case 'Write':
    case 'Edit':
      return e.file_path
    case 'NotebookEdit':
      return e.notebook_path
    default:
      return null
  }
}

/** tool.call of any tool, before next(e): a call.seen for NOTABLE_TOOLS, a skill.seen for Skill, a seat.started for a
 *  Bash command that runs seat_runner.py. A call is only tried here; what it wrote comes from writeResult(). */
export function callSeen(e: ToolCallInput, at: Ms): readonly ActivityEvent[] {
  const by = actor(e.agentId)
  const id = toolUse(e.tool_use_id)
  const out: ActivityEvent[] = []
  if (NOTABLE_TOOLS.includes(e.tool)) {
    const head = summaryOf(e).replace(/\s+/g, ' ').trim()
    out.push({ kind: 'call.seen', toolUseId: id, at, by, tool: e.tool, text: chars(`${e.tool} ${head}`, CAP.call) })
  }
  if (e.tool === 'Skill') out.push({ kind: 'skill.seen', toolUseId: id, at, by, skill: e.skill, args: e.args ?? null })
  if (e.tool === 'Bash') {
    const seat = seatLaunch(e.command, id, by, at, 'live')
    if (seat !== undefined) out.push(seat)
  }
  return out
}

type GitOperation = NonNullable<Extract<ToolCallResult<'Bash'>, { isError?: undefined; deny?: undefined }>['result']['gitOperation']>

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/** The commit subject: stdout's `[branch sha] subject`, else the first -m "..." of the command, else null. */
export function commitSubject(command: string, stdout: string): string | null {
  return /^\[\S+ [0-9a-f]+\] (.+)$/m.exec(stdout)?.[1] ?? /-m\s+["']([^"'\n]+)["']/.exec(command)?.[1] ?? null
}

/** gitOperation and backgroundTaskId read off a Bash result object, from a live result or a transcript row. */
function bashFacts(command: string, result: unknown, toolUseId: ToolUseId, by: ActorId, at: Ms | null): ActivityEvent[] {
  if (!isRecord(result)) return []
  const out: ActivityEvent[] = []
  const git = isRecord(result.gitOperation) ? (result.gitOperation as GitOperation) : undefined
  const stdout = typeof result.stdout === 'string' ? result.stdout : ''
  if (git?.commit !== undefined) out.push({ kind: 'commit.seen', toolUseId, at, by, sha: git.commit.sha.slice(0, 7), branch: git.commit.branch ?? null, subject: commitSubject(command, stdout) })
  if (git?.pr !== undefined) out.push({ kind: 'pr.seen', toolUseId, at, by, number: git.pr.number, url: git.pr.url ?? null, action: git.pr.action })
  if (typeof result.backgroundTaskId === 'string' && seatArgv(command) !== undefined) out.push({ kind: 'seat.task', toolUseId, backgroundTaskId: result.backgroundTaskId })
  return out
}

/** tool.call {tool:'Bash'} once next(e) answered: commits and PRs from result.gitOperation (never from text), and the
 *  seat's task id. An error or a deny yields nothing. */
export function bashResult(e: Pick<BashCall, 'command' | 'tool_use_id' | 'agentId'>, r: ToolCallResult, at: Ms): readonly ActivityEvent[] {
  if (r.deny !== undefined || r.isError === true) return []
  return bashFacts(e.command, r.result, toolUse(e.tool_use_id), actor(e.agentId), at)
}

/** A Write, Edit or NotebookEdit record that left its file as it was: held for the owner's review, or a notebook
 *  error. A result the transcript did not store (a subagent's) says nothing either way. */
const unwritten = (result: unknown): boolean => isRecord(result) && (result.staged === true || (typeof result.error === 'string' && result.error !== ''))

/** Any tool.call once next(e) answered: a write.seen for a Write, Edit or NotebookEdit that changed its file. A deny,
 *  an error, a write held for review or a notebook error writes nothing, as in replay(). */
export function writeResult(e: ToolCallInput, r: ToolCallResult): readonly ActivityEvent[] {
  const path = writtenPath(e)
  if (path === null || r.deny !== undefined || r.isError === true || unwritten(r.result)) return []
  return [{ kind: 'write.seen', by: actor(e.agentId), path }]
}

/** classic.Stop and classic.SubagentStop: the in-flight background_tasks snapshot. One function, so the day another
 *  seat-completion route is proven, swapping it is this body alone. */
export function seatsFromSnapshot(tasks: readonly { id: string; type: string; command?: string }[] | undefined, at: Ms): readonly ActivityEvent[] {
  if (tasks === undefined) return []
  return [{ kind: 'seats.snapshot', at, live: tasks.filter(task => task.type === 'shell').map(task => ({ id: task.id, command: task.command ?? null })) }]
}

// ---- Replay after --continue. -------------------------------------------------------------------------------------------

export type NestedRows = Record<string, readonly SessionMessage[] | 'denied'>

/** How many agents' transcripts a rebuild reads in all, the ones nearer main first. */
export const NESTED_LIMIT = 50

const str = (value: unknown) => (typeof value === 'string' ? value : '')

/**
 * The main transcript's rows, and each agent's rows when the session still answers for it, folded into the events
 * the live hooks emit, all with at null and origin 'replayed'. What comes back: every Agent use (description, prompt,
 * subagent_type, effort from the input; agentId, resolvedModel, agentType, report and duration from a completed
 * result; a later use of the same agentId as its resume), commits and PRs from gitOperation, skills, seat launches,
 * and the files a stored result shows were written. What does not: any time, and a child's own results, which the
 * session does not store, so a child's writes come back as unseen (writes.unseen) rather than as none.
 */
export function replay(rows: readonly SessionMessage[], nested: NestedRows, at: Ms): readonly ActivityEvent[] {
  const out: ActivityEvent[] = []
  const launched = new Set<string>()
  const walk = (list: readonly SessionMessage[], by: ActorId) => {
    for (const row of list) {
      for (const use of row.toolUses) {
        const id = toolUse(use.tool_use_id)
        const input = use.input
        if (use.tool === 'Agent') {
          if (use.agentId === undefined) continue
          const result = isRecord(use.result) ? use.result : {}
          const effort = str(input.effort)
          out.push({ kind: 'agent.requested', toolUseId: id, at: null, parent: by, effort: (effort as Effort) || null, requestedModel: str(input.model) || null, description: str(input.description), prompt: str(input.prompt) })
          out.push({
            kind: 'agent.started',
            toolUseId: id,
            agentId: use.agentId as AgentId,
            at: null,
            parent: by,
            type: str(result.agentType) || str(input.subagent_type) || '?',
            name: str(input.name) || null,
            model: str(result.resolvedModel) || str(input.model),
            description: str(input.description),
            prompt: str(input.prompt),
            background: result.status === 'async_launched',
            resumed: launched.has(use.agentId),
            origin: 'replayed',
          })
          launched.add(use.agentId)
          const content = Array.isArray(result.content) ? result.content : []
          const answer = content.map(block => (isRecord(block) ? str(block.text) : '')).join('\n')
          const completed = result.status === 'completed'
          out.push({ kind: 'agent.ended', agentId: use.agentId as AgentId, at: null, durationMs: typeof result.totalDurationMs === 'number' ? result.totalDurationMs : (use.durationMs ?? null), reason: completed ? 'answer' : 'unknown', answer: completed ? answer : '' })
        } else if (use.tool === 'Bash') {
          const command = str(input.command)
          const seat = seatLaunch(command, id, by, null, 'replayed')
          if (seat !== undefined) out.push(seat)
          if (use.isError !== true) out.push(...bashFacts(command, use.result, id, by, null))
        } else if (use.tool === 'Skill') {
          out.push({ kind: 'skill.seen', toolUseId: id, at: null, by, skill: str(input.skill), args: str(input.args) || null })
        } else {
          const path = use.tool === 'Write' || use.tool === 'Edit' ? str(input.file_path) : use.tool === 'NotebookEdit' ? str(input.notebook_path) : ''
          if (path === '' || use.isError === true || unwritten(use.result)) continue
          // Only a stored record shows the file changed. A call with none (a subagent's) may have failed or been refused.
          if (isRecord(use.result)) out.push({ kind: 'write.seen', by, path })
          else if (by !== 'main') out.push({ kind: 'writes.unseen', by })
        }
      }
    }
  }
  walk(rows, 'main')
  let denied = 0
  // Each agent's rows after the rows that started it, so its card is there for what it did; out grows as they go.
  const walked = new Set<string>()
  for (let i = 0; i < out.length; i++) {
    const ev = out[i]!
    if (ev.kind !== 'agent.started' || walked.has(ev.agentId)) continue
    walked.add(ev.agentId)
    const list = nested[ev.agentId]
    if (list === 'denied') denied += 1
    if (list === undefined || list === 'denied') out.push({ kind: 'writes.unseen', by: ev.agentId })
    else walk(list, ev.agentId)
  }
  return [...out, { kind: 'rebuilt', at, rows: rows.length, agents: launched.size, nestedDenied: denied }]
}

/** The agentIds of the Agent uses in these rows, oldest first, for the shell to fetch nested transcripts by. */
export function agentIdsIn(rows: readonly SessionMessage[]): AgentId[] {
  return rows.flatMap(row => row.toolUses.flatMap(use => (use.tool === 'Agent' && use.agentId !== undefined ? [use.agentId as AgentId] : [])))
}

// ---- Views the board reads. Derived, never stored. -------------------------------------------------------------------------

export type Launch = { card: AgentCard; depth: number }

/** Cards as a tree walked from main, in launch order: each with its depth. A card whose parent is not on the board
 *  sits at the top level. */
export function launches(activity: Activity): Launch[] {
  const cards = Object.values(activity.agents)
  const known = new Set(cards.map(card => card.id))
  const out: Launch[] = []
  const walk = (parent: ActorId, depth: number) => {
    for (const card of cards) if (card.parent === parent) {
      out.push({ card, depth })
      walk(card.id, depth + 1)
    }
  }
  walk('main', 0)
  for (const card of cards) if (card.parent !== 'main' && !known.has(card.parent)) {
    out.push({ card, depth: 0 })
    walk(card.id, 1)
  }
  return out
}

export const PANEL_WINDOW_MS = 10_000

/** Which card each seat hangs beside: the last agent its launcher started within PANEL_WINDOW_MS of it (a panel
 *  launched in one message), else the launcher's own card ('main' or the agent). */
export function seatsBeside(activity: Activity): Map<ActorId, Seat[]> {
  const out = new Map<ActorId, Seat[]>()
  const cards = Object.values(activity.agents)
  for (const seat of Object.values(activity.seats)) {
    const siblings = cards.filter(card => card.parent === seat.parent && card.startedAt !== null && seat.startedAt !== null && Math.abs(card.startedAt - seat.startedAt) <= PANEL_WINDOW_MS)
    const host: ActorId = siblings.at(-1)?.id ?? seat.parent
    out.set(host, [...(out.get(host) ?? []), seat])
  }
  return out
}

export const commitsOf = (activity: Activity): Commit[] => activity.changes.filter((change): change is Commit => change.kind === 'commit')
export const prsOf = (activity: Activity): Pr[] => activity.changes.filter((change): change is Pr => change.kind === 'pr')
export const commitsBy = (activity: Activity, by: ActorId): Commit[] => commitsOf(activity).filter(commit => commit.by === by)
export const runningAgents = (activity: Activity): AgentCard[] => Object.values(activity.agents).filter(card => card.run.state === 'running')
export const doneAgents = (activity: Activity): AgentCard[] => Object.values(activity.agents).filter(card => card.run.state === 'done')
