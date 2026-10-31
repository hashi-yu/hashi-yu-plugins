// The engine side of activity: the one atom, the observers that turn engine events into activity events, and the
// --continue rebuild. Every observer is a pass-through tap: it records beside next(e), never awaits it, and hands
// the chain's own answer up, so no tool call or turn waits on the pane.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, On } from 'claude-code'

import { EMPTY, NESTED_LIMIT, agentIdsIn, bashResult, began, callSeen, ended, reduce, replay, requested, seatsFromSnapshot, started, writeResult } from './activity'
import type { ActivityEvent, NestedRows } from './activity'
import type { Activity, ToolUseId } from '../types'

// The engine's load-time scan lists each module's reads and writes, so the atom and every read() and update() on it
// stay in this file; the render reads it through readActivity().
const activityAtom = atom({ plugin: 'pstack-track', key: 'activity' } as const, EMPTY, { shape: 'activity-2' })

// A function declaration, not an arrow: the scan follows $ across an import only into one of these.
export function readActivity($: EngineInterface): Promise<Activity> {
  return read($, activityAtom)
}

/** Folds events into the atom. Never rejects: a collector must not fail the hook it runs in. */
export function record($: EngineInterface, events: readonly ActivityEvent[]): Promise<void> {
  if (events.length === 0) return Promise.resolve()
  return update($, activityAtom, activity => events.reduce(reduce, activity)).then(
    () => undefined,
    () => undefined,
  )
}

/** Registers every observer. Called once at load, so agents launched before /track opens still reach the board. */
export function observe(on: On): void {
  on('tool.call', ($, e, next) => {
    const stamp = $.clock.now()
    const stored = stamp
      .then(at => {
        const events = [...(e.tool === 'Agent' ? [requested(e, at)] : []), ...callSeen(e, at)]
        // After the seat is stored: a brief for a seat the atom does not hold yet is dropped, and it is read only once.
        return record($, events).then(() => {
          for (const event of events) if (event.kind === 'seat.started') void briefOf($, event.toolUseId, event.promptFile)
        })
      })
      .catch(() => undefined)
    const answer = next(e)
    if (e.tool === 'Bash') {
      const call = { command: e.command, tool_use_id: e.tool_use_id, agentId: e.agentId }
      // After the launch is stored: a task id for a seat the atom does not hold yet is dropped.
      void Promise.all([answer, stamp, stored])
        .then(([r, at]) => record($, bashResult(call, r, at)))
        .catch(() => undefined)
    }
    void answer.then(r => record($, writeResult(e, r))).catch(() => undefined)
    return answer
  }).catch(($, e, next) => next(e))

  on('agent.spawn', ($, e, next) => {
    const answer = next(e)
    void Promise.all([answer, $.clock.now()])
      .then(([r, at]) => record($, started(e, r, at)))
      .catch(() => undefined)
    return answer
  }).catch(($, e, next) => next(e))

  on('turn.start', ($, e, next) => {
    void $.clock.now().then(at => record($, began(e, at))).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', ($, e, next) => {
    void $.clock.now().then(at => record($, ended(e, at))).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.Stop', ($, e, next) => {
    void $.clock.now().then(at => record($, seatsFromSnapshot(e.background_tasks, at))).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('classic.SubagentStop', ($, e, next) => {
    void $.clock.now().then(at => record($, seatsFromSnapshot(e.background_tasks, at))).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))
}

/** A seat's prompt file, read once after its launch, for the seat's detail. Unreadable stays null. */
function briefOf($: EngineInterface, toolUseId: ToolUseId, promptFile: string): Promise<void> {
  return $.fs
    .read(promptFile)
    .then(text => (text === '' ? undefined : record($, [{ kind: 'seat.brief', toolUseId, brief: text }])))
    .catch(() => undefined)
}

// Module state dies on hot reload while the atom lives on; the flag only stops two rebuilds running at once.
let rebuilding: Promise<void> | undefined

/** No replay has read rows yet: the rebuild's own record, not what the board holds, since live work can be recorded
 *  before the first read. A replay that read no rows does not count. */
export const needsRebuild = (activity: Activity): boolean => activity.rebuilt === null || activity.rebuilt.rows === 0

/** Replays the transcript until one replay has read rows: after claude --continue, what the earlier process ran. It
 *  merges into live work already recorded, since a replayed event never overwrites a live one. After a hot reload the
 *  atom keeps rebuilt, so nothing is replayed twice. */
export function ensureRebuilt($: EngineInterface): void {
  if (rebuilding !== undefined) return
  rebuilding = read($, activityAtom)
    .then(activity => (needsRebuild(activity) ? rebuild($) : undefined))
    .catch(() => undefined)
    .finally(() => {
      rebuilding = undefined
    })
}

async function rebuild($: EngineInterface): Promise<void> {
  const rows = await $.session.messages()
  const nested: NestedRows = {}
  // Breadth first from main's launches, newest first at each level, so an agent's own launches are read too. Each
  // agent is read once, though a resume names it again.
  const queue = agentIdsIn(rows).reverse()
  const asked = new Set<string>()
  for (let i = 0; i < queue.length && asked.size < NESTED_LIMIT; i++) {
    const id = queue[i]!
    if (asked.has(id)) continue
    asked.add(id)
    const got = await $.session.messages({ agentId: id }).catch(() => ({ deny: 'failed' }))
    nested[id] = Array.isArray(got) ? got : 'denied'
    if (Array.isArray(got)) queue.push(...agentIdsIn(got).reverse())
  }
  await record($, replay(rows, nested, await $.clock.now()))
}
