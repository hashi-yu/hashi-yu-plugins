// The domain of the .audit record: one parsed .todo.md and the readings the pane makes of it. The grammar is
// record-format.md, which a SessionStart hook teaches Claude.

import type { Round, Step, Task, Track } from '../types'
import { WORKFLOWS } from './workflows'

const DAY_MS = 24 * 60 * 60 * 1000

/** The K list's marks. The record never says which open task is in hand, so now is a reading rule: the first open
 *  non-Operator task of the latest round. answered is a ticked Operator task; ask an open one; cancelled any open
 *  task of a record with a 中止: line. */
export type TaskState = 'done' | 'answered' | 'now' | 'plan' | 'ask' | 'cancelled'

export const latestRound = (track: Track): Round => track.rounds[track.rounds.length - 1]!

/** One state per task of the latest round, in order. */
export function taskStates(track: Track): TaskState[] {
  let nowTaken = false
  return latestRound(track).tasks.map(task => {
    if (task.done) return task.ask ? 'answered' : 'done'
    if (track.cancelled !== null) return 'cancelled'
    if (task.ask) return 'ask'
    if (nowTaken) return 'plan'
    nowTaken = true
    return 'now'
  })
}

export const cursorOf = (track: Track) => track.steps.findIndex(step => step.state === 'current')
const tasksOf = (track: Track) => track.rounds.flatMap(round => round.tasks)
/** Not cancelled, and a step or a task still open. */
export const isActive = (track: Track) => track.cancelled === null && (cursorOf(track) >= 0 || tasksOf(track).some(task => !task.done))

/** What the top half draws. shown is the newest active record this session wrote, and none once all of those are
 *  finished or stopped, so another session's task never reads as this one's. With no record written by this session,
 *  it is the newest active record of all. elsewhere is every other active record this session did not write, newest
 *  first. A record is this session's when it wrote that path in auditDir, so one of the same name in a worktree is not. */
export function focusOf(all: Track[], wrote: readonly string[], auditDir: string): { shown: Track | undefined; elsewhere: Track[] } {
  const active = all.filter(isActive).sort((a, b) => b.mtimeMs - a.mtimeMs)
  const ours = (track: Track) => wrote.includes(`${auditDir}/${track.file}`)
  const shown = all.some(ours) ? active.find(ours) : active[0]
  return { shown, elsewhere: active.filter(track => track !== shown && !ours(track)) }
}

const KNOWN = new Map(Object.keys(WORKFLOWS).map(name => [name.toLowerCase(), name]))

const nameIn = (paren: string) =>
  KNOWN.has(paren.toLowerCase()) ? paren : (/^([A-Za-z -]+) (?:playbook|skill)/i.exec(paren)?.[1] ?? (/^[A-Za-z][A-Za-z -]*$/.test(paren) ? paren : undefined))

function headingOf(text: string): { workflow: string; title: string } {
  const last = /\s*\(\s*([^()]*?)\s*\)\s*$/.exec(text)
  const name = last === null ? undefined : nameIn(last[1] ?? '')
  if (last === null || name === undefined) return { workflow: '?', title: text }
  return { workflow: KNOWN.get(name.toLowerCase()) ?? name, title: text.slice(0, last.index) }
}

export function parseTrack(file: string, text: string, mtimeMs: number): Track | undefined {
  const lines = text.split('\n')
  const heading = lines.find(line => line.startsWith('# '))
  if (heading === undefined) return undefined
  const { workflow, title } = headingOf(heading.slice(2))
  const bodyAt = lines.findIndex(line => line.startsWith('## '))
  const header = bodyAt < 0 ? lines : lines.slice(0, bodyAt)
  const field = (name: string) => header.find(line => line.startsWith(`${name}:`))?.slice(name.length + 1).trim()
  const startField = field('開始') ?? ''
  const started = Date.parse(startField.replace(' ', 'T'))
  const day = startField.split(' ')[0] ?? ''
  const steps: { checked: boolean; skipped: boolean; text: string; note: string }[] = []
  const rounds: Round[] = []
  let inTasks = false
  let lastTask: Task | undefined
  let lastClock = started
  const roundNow = () => {
    if (rounds.length === 0) rounds.push({ n: 1, at: Number.isNaN(started) ? mtimeMs : started, request: '', purpose: '', tasks: [] })
    return rounds[rounds.length - 1]!
  }
  for (const line of lines) {
    if (line.startsWith('## ')) {
      inTasks = true
      continue
    }
    const opened = /^### 第 ?(\d+) ?回\s*(\d{1,2}:\d{2})?/.exec(line)
    if (inTasks && opened !== null) {
      const clock = opened[2] ? Date.parse(`${day}T${opened[2].padStart(5, '0')}`) : Number.NaN
      // A round heading has only a time, read on the start's date, so one earlier than the time before it opened after midnight.
      const at = clock < lastClock ? clock + DAY_MS : clock
      if (!Number.isNaN(at)) lastClock = at
      rounds.push({ n: Number(opened[1]), at: Number.isNaN(at) ? mtimeMs : at, request: '', purpose: '', tasks: [] })
      lastTask = undefined
      continue
    }
    const item = /^- \[( |x)\] (.*)$/.exec(line)
    if (item !== null) {
      const checked = item[1] === 'x'
      const body = (item[2] ?? '').replace(/[`*]/g, '')
      lastTask = undefined
      if (!inTasks && /^\d+\. /.test(body)) steps.push({ checked, skipped: false, text: body, note: '' })
      if (inTasks) {
        const ask = /^(operator|あなた)\s*:\s*(.*)$/i.exec(body)
        lastTask = { text: ask !== null ? (ask[2] ?? '') : body, done: checked, ask: ask !== null, note: '' }
        roundNow().tasks.push(lastTask)
      }
      continue
    }
    const roundField = /^(依頼|目的):\s*(.*)$/.exec(line)
    if (inTasks && roundField !== null && rounds.length > 0) {
      const round = rounds[rounds.length - 1]!
      if (roundField[1] === '依頼') round.request = roundField[2] ?? ''
      else round.purpose = roundField[2] ?? ''
      continue
    }
    const note = /^ {2}(\S.*)$/.exec(line)?.[1]
    if (note !== undefined && lastTask !== undefined) {
      lastTask.note = lastTask.note === '' ? note : `${lastTask.note} / ${note}`
      continue
    }
    const last = steps[steps.length - 1]
    if (note !== undefined && !inTasks && last !== undefined) {
      last.note = last.note === '' ? note : `${last.note} / ${note}`
      if (/^skip:/.test(note)) last.skipped = true
    }
  }
  const firstOpen = steps.findIndex(step => !step.checked)
  const parsed: Step[] = steps.map((step, i) => ({
    state: step.checked ? (step.skipped ? 'skipped' : 'done') : i === firstOpen ? 'current' : 'todo',
    text: step.text,
    note: step.note,
  }))
  if (rounds.length === 0) roundNow()
  return {
    file,
    title,
    request: field('依頼') ?? '',
    purpose: field('目的') ?? '',
    decisions: (field('決めたこと') ?? '')
      .split('·')
      .map(one => one.trim())
      .filter(one => one !== ''),
    startedAt: Number.isNaN(started) ? mtimeMs : started,
    workflow,
    steps: parsed,
    rounds,
    mtimeMs,
    cancelled: field('中止') ?? null,
  }
}
