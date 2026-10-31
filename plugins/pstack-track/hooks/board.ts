// The K board as pure functions. board() turns (record, activity, width, open keys, now) into a View: what the board
// shows, part by part, each with its press key and site, its state and its texts, and no padding. paint() lays
// that View out as the terminal's Frame of lines, each a list of runs with a style and a press key, by the
// prototype's width rules (render.js: planBarK, taskListK, k, bottom, press, register). draw.tsx draws a View on
// every surface. Nothing here knows about Box, Text or Button, so a test calls board() for every width from 40 to
// 120 without mounting anything.

import type { Activity, ActorId, AgentCard, Key, Ms, Open, Round, Seat, StepState, Task, Track } from '../types'
import { CAP, chipOf, commitsBy, commitsOf, doneAgents, launches, modelAlias, prsOf, runningAgents, seatsBeside } from './activity'
import { ago, clip, cols, cut, fit, fold, hhmm, minutes, runsCols, span, when } from './cells'
import type { TaskState } from './record'
import { cursorOf, isActive, latestRound, taskStates } from './record'
import { WORKFLOWS } from './workflows'

/** The one control that is not a detail: the close button on the footer. draw() routes it to onClose. */
export type PressKey = Key | 'close'

export const NO_OPEN: Open = { frame: null, inner: [] }

/** The styles the board uses. draw.tsx maps each to Text props; the board never names a colour. */
export type Style =
  | 'text' | 'dim' | 'faint' | 'bold' | 'label' | 'press' | 'bar' | 'na'
  | 'done' | 'now' | 'todo' | 'cancel' | 'nameSkip' | 'loud' | 'askText' | 'run'
  | 'segDone' | 'segSkip' | 'segNow' | 'segTodo'
  | 'chipMain' | 'chipMainDim' | 'chipAgent' | 'chipAgentDim' | 'chipSeat' | 'chipSeatDim' | 'seat'

export type Run = {
  text: string
  style: Style
  key?: PressKey
  /** Where on the frame this run sits when its key appears more than once (bar, name, head, tail, board, desc,
   *  count, foot, detail, close). The Button key is `${key}@${site}`, so every Button in the pane has its own address. */
  site?: string
  /** The run fit() clips first when the line is over the width. */
  flex?: true
  /** Drawn as the pressed item: its block is open at the bottom. */
  sel?: true
}

export type Line = {
  runs: Run[]
  /** The whole line presses this key when no run of it names another. */
  key?: PressKey
  /** This line is the ▾ header of an open block. */
  open?: true
}

export type Frame = {
  /** Top to bottom: title, bar, names, list head, tasks, ━━ 実行, board head, board rows, legend, the footer (more
   *  than one line when one does not hold it), then ━━ 詳細 and the open block when one is open. Invariant:
   *  cols(text of every line) <= width. */
  lines: Line[]
  /** The frame keys drawn this time. press() treats these in replace mode and every other key in place. */
  keys: ReadonlySet<Key>
}

export type BoardInput = {
  /** The record in progress the board draws; undefined when none is, and then others holds every record. */
  track: Track | undefined
  /** Every record but track, for ▸ ほかのタスク N and its block. */
  others: Track[]
  /** The active records another session wrote, newest first, for the line under the title. */
  elsewhere: Track[]
  activity: Activity
  /** Already floored at 40 by the caller. */
  width: number
  open: Open
  now: Ms
  /** For the empty state's text. */
  auditDir: string
}

// ---- The view. --------------------------------------------------------------------------------------------------------------

/** The record's title after whose turn it is: ⏸ あなたの番 when nobody works, ▶ otherwise. With no record in progress,
 *  what the board found instead, and no turn, since no task waits on the owner. */
export type Title = { status: 'waiting' | 'running'; text: string; key: 'task' } | { status: null; text: string; key: null }

/** The line under the title while another session's record is active: how many, the newest one's title, and the
 *  minutes since it changed, which tell a session at work from a record left open. */
export type Elsewhere = { n: number; title: string; age: number }

export type BarStep = { key: `step:${number}`; name: string; state: StepState }
/** The playbook and its steps; null when the record has no steps. The playbook is '' when the record names none. */
export type Bar = { playbook: string; steps: BarStep[] }

export type TaskRow = {
  key: `task:${number}:${number}`
  state: TaskState
  /** ⏸ in the loud style: the owner's task while nobody works. */
  loud: boolean
  /** An Operator: task, tagged あなた. */
  ask: boolean
  done: boolean
  text: string
}
/** The latest round's tasks under a head that counts them; null when there is no record. */
export type TaskList = {
  round: number
  /** Every round's number, for the ▪ marks; the current one is drawn solid. */
  rounds: number[]
  done: number
  total: number
  /** ✔すべて済み: every step of the record is ticked. */
  allDone: boolean
  /** 記録 N分前: minutes since the record was written. */
  age: number
  tasks: TaskRow[]
}

/** ━━ 実行 with the record's start and the minutes since; null when there is no record. */
export type Divider = { started: string; elapsed: number }

export type SeatChip = { key: `seats:${string}`; n: number; running: boolean }
export type Card =
  | { kind: 'main'; key: 'activity'; running: boolean; seats: SeatChip | null }
  | {
      kind: 'agent'
      key: `agent:${string}`
      running: boolean
      /** └ under its launcher. */
      nested: boolean
      /** The Agent call's name, else the type short, else the model. */
      chip: string
      model: string
      description: string
      seats: SeatChip | null
    }
export type Count = { key: 'changes' | 'activity'; glyph: '◆' | '▲' | '●'; n: number }
export type BoardRow = { kind: 'card'; card: Card } | { kind: 'counts'; counts: Count[] } | { kind: 'empty'; text: string }
export type Column = {
  label: '済み' | '動いている'
  /** One ▮ per card, up to MAX_MARKS, then the number. */
  count: number
  /** 復元 beside the label while a replayed card is on the board. */
  rebuilt: boolean
  rows: BoardRow[]
}
export type Board = { done: Column; running: Column }

export type Footer = { others: number; cancelled: number; decisions: number }

/** The open block: its frame key, what it is called, and its lines laid out at the view's width with the inner keys
 *  opened in place. A block is text to read, so it stays lines of runs. */
export type Detail = { key: Key; label: string; lines: Line[] }

export type View = {
  /** The width the detail was laid out at, and the terminal paints at. */
  width: number
  /** The frame keys drawn this time. press() treats these in replace mode and every other key in place. */
  keys: ReadonlySet<Key>
  title: Title
  elsewhere: Elsewhere | null
  bar: Bar | null
  list: TaskList | null
  divider: Divider | null
  board: Board
  legend: string
  footer: Footer
  detail: Detail | null
}
type Parts = Omit<View, 'width' | 'keys' | 'detail'>

const R = (text: string, style: Style = 'text', key?: PressKey, site?: string): Run => ({ text, style, ...(key === undefined ? {} : { key }), ...(site === undefined ? {} : { site }) })
const F = (text: string, style: Style = 'text', key?: PressKey, site?: string): Run => ({ ...R(text, style, key, site), flex: true })
const L = (runs: Run[], key?: PressKey): Line => ({ runs, ...(key === undefined ? {} : { key }) })

export const CLOSE = '[閉じる]'
export const LEGEND = '✓済み ◉いま ◷予定 ⏸あなた ▮数 ◆commit ▲PR ◇席'
export const MAX_MARKS = 8

/** Whose turn it is: nobody works, neither main nor an agent. Seats are left out, since their end is unproven. */
export const isWaiting = (activity: Activity): boolean => !activity.main.working && runningAgents(activity).length === 0

const stepInfo = (workflow: string, i: number) => WORKFLOWS[workflow]?.steps?.[i] ?? { short: String(i + 1), what: '' }
const workflowName = (workflow: string) => WORKFLOWS[workflow]?.name ?? workflow

const SEG: Record<StepState, [string, Style]> = { done: ['█', 'segDone'], skipped: ['▒', 'segSkip'], current: ['█', 'segNow'], todo: ['░', 'segTodo'] }
const NAME: Record<StepState, Style> = { done: 'done', skipped: 'nameSkip', current: 'now', todo: 'todo' }
const STEP_GLYPH: Record<StepState, [string, Style]> = { done: ['✓', 'done'], skipped: ['⊘', 'faint'], current: ['◉', 'now'], todo: ['○', 'todo'] }
/** The mark before a task and its style, by state. Both paintings read it. */
export const TASK_MARK: Record<TaskState, [string, Style]> = { done: ['✓', 'done'], answered: ['✓', 'done'], now: ['◉', 'now'], plan: ['◷', 'todo'], ask: ['⏸', 'label'], cancelled: ['✕', 'cancel'] }

export function board(input: BoardInput): View {
  const { track, activity, others, elsewhere, width, now } = input
  const newest = elsewhere[0]
  const parts: Parts = {
    title: titleOf(input),
    elsewhere: newest === undefined ? null : { n: elsewhere.length, title: newest.title, age: minutes(newest.mtimeMs, now) },
    bar: track === undefined ? null : barOf(track),
    list: track === undefined ? null : listOf(track, activity, now),
    divider: track === undefined ? null : { started: when(track.startedAt, now), elapsed: minutes(track.startedAt, now) },
    board: boardOf(activity),
    legend: LEGEND,
    footer: { others: others.length, cancelled: others.filter(one => one.cancelled !== null).length, decisions: track?.decisions.length ?? 0 },
  }
  const keys = keysOf(parts)
  return { width, keys, ...parts, detail: detailOf(input, parts, keys) }
}

/**
 * What one press does to the open keys (the prototype's replace mode). A frame key pressed while open closes
 * everything; another frame key opens alone. A key not on the frame toggles in place inside the open block.
 */
export function press(open: Open, key: Key, frameKeys: ReadonlySet<Key>): Open {
  if (frameKeys.has(key)) return open.frame === key ? NO_OPEN : { frame: key, inner: [] }
  return open.inner.includes(key) ? { ...open, inner: open.inner.filter(one => one !== key) } : { ...open, inner: [...open.inner, key] }
}

export const buttonId = (run: Pick<Run, 'key' | 'site'>): string => (run.site === undefined ? `${run.key}` : `${run.key}@${run.site}`)

/** The Button keys draw() mints for this frame, in drawing order: one per maximal run of adjacent runs sharing key
 *  and site, or the line's own key when none of its runs names one. */
export function buttonKeys(frame: Frame): string[] {
  const out: string[] = []
  for (const line of frame.lines) {
    if (!line.runs.some(run => run.key !== undefined)) {
      if (line.key !== undefined) out.push(line.key)
      continue
    }
    let last: string | undefined
    for (const run of line.runs) {
      const id = run.key === undefined ? undefined : buttonId(run)
      if (id !== undefined && id !== last) out.push(id)
      last = id
    }
  }
  return out
}

/** The frame as plain text, one string per line. */
export const frameText = (frame: Frame): string[] => frame.lines.map(line => line.runs.map(run => run.text).join(''))

const isKey = (key: PressKey): key is Key => key !== 'close'

/** The words of the line under the title, shared by both paintings and the detail label. */
export const elsewhereText = (n: number) => `別のセッションが進行中${n > 1 ? ` ${n}` : ''}`

/** The text of the footer's three press items, shared by both paintings and the detail label. */
export const footerText = (footer: Footer) => ({
  history: `▸ ほかのタスク ${footer.others}`,
  cancelled: footer.cancelled > 0 ? ` (中止 ${footer.cancelled})` : '',
  decisions: `▸ 決めたこと ${footer.decisions}`,
  legend: '▸ 記号',
})

export const countText = (counts: readonly Count[]): string => counts.map(count => `${count.glyph}${count.n}`).join(' ')

/** The task's text style: loud on the owner's turn, strong when it is the one in progress, dim once done. */
export const taskTextStyle = (task: TaskRow): Style => (task.loud ? 'askText' : task.state === 'now' ? 'now' : task.done ? 'dim' : task.state === 'cancelled' ? 'cancel' : 'text')

// ---- Building the view. ------------------------------------------------------------------------------------------------------

function titleOf(input: BoardInput): Title {
  const { track, others, activity, auditDir } = input
  if (track === undefined) return { status: null, text: others.length > 0 ? '◇ 何もない  進んでいる作業はない' : `◇ ${auditDir} に作業の記録 (*.todo.md) がありません`, key: null }
  return { status: isWaiting(activity) ? 'waiting' : 'running', text: track.title, key: 'task' }
}

function barOf(track: Track): Bar | null {
  if (track.steps.length === 0) return null
  return { playbook: track.workflow === '?' ? '' : track.workflow, steps: track.steps.map((step, i) => ({ key: `step:${i + 1}` as const, name: stepInfo(track.workflow, i).short, state: step.state })) }
}

function listOf(track: Track, activity: Activity, now: Ms): TaskList {
  const round = latestRound(track)
  const states = taskStates(track)
  const waiting = isWaiting(activity)
  return {
    round: round.n,
    rounds: track.rounds.map(one => one.n),
    done: round.tasks.filter(task => task.done).length,
    total: round.tasks.length,
    allDone: cursorOf(track) < 0 && track.steps.length > 0,
    age: minutes(track.mtimeMs, now),
    tasks: round.tasks.map((task, i) => {
      const state = states[i] ?? 'plan'
      return { key: `task:${round.n}:${i}` as const, state, loud: state === 'ask' && waiting, ask: task.ask, done: task.done, text: task.text }
    }),
  }
}

/** The two columns 済み | 動いている: main's card in the column its working flag says, one card per launch, 済み
 *  ending with the ◆ ▲ ● counts. */
function boardOf(activity: Activity): Board {
  const beside = seatsBeside(activity)
  const seatsOf = (host: ActorId): SeatChip | null => {
    const seats = beside.get(host)
    return seats === undefined ? null : { key: `seats:${host}`, n: seats.length, running: seats.some(seat => seat.run.state === 'running') }
  }
  const done: BoardRow[] = []
  const running: BoardRow[] = []
  const main: Card = { kind: 'main', key: 'activity', running: activity.main.working, seats: seatsOf('main') }
  ;(main.running ? running : done).push({ kind: 'card', card: main })
  for (const { card, depth } of launches(activity)) {
    const run = card.run.state === 'running'
    const one: Card = { kind: 'agent', key: `agent:${card.id}`, running: run, nested: depth > 0, chip: chipOf(card), model: modelAlias(card.model), description: card.description, seats: seatsOf(card.id) }
    ;(run ? running : done).push({ kind: 'card', card: one })
  }
  const counts: Count[] = []
  const commits = commitsOf(activity).length
  const prs = prsOf(activity).length
  if (commits > 0) counts.push({ key: 'changes', glyph: '◆', n: commits })
  if (prs > 0) counts.push({ key: 'changes', glyph: '▲', n: prs })
  if (activity.skills.length > 0) counts.push({ key: 'activity', glyph: '●', n: activity.skills.length })
  if (counts.length > 0) done.push({ kind: 'counts', counts })
  if (done.length === 0) done.push({ kind: 'empty', text: 'まだない' })
  if (running.length === 0) running.push({ kind: 'empty', text: 'なし' })
  const replayed = Object.values(activity.agents).some(card => card.origin === 'replayed')
  return {
    done: { label: '済み', count: doneAgents(activity).length, rebuilt: replayed, rows: done },
    running: { label: '動いている', count: runningAgents(activity).length, rebuilt: false, rows: running },
  }
}

/** Every press key on the closed frame. */
function keysOf(parts: Parts): Set<Key> {
  const out = new Set<Key>()
  if (parts.title.key !== null) out.add(parts.title.key)
  if (parts.elsewhere !== null) out.add('elsewhere')
  if (parts.bar !== null) {
    out.add('steps')
    for (const step of parts.bar.steps) out.add(step.key)
  }
  if (parts.list !== null) {
    out.add('rounds')
    out.add('steps')
    for (const task of parts.list.tasks) out.add(task.key)
  }
  for (const column of [parts.board.done, parts.board.running]) {
    if (column.rebuilt) out.add('rebuilt')
    for (const row of column.rows) {
      if (row.kind === 'card') {
        out.add(row.card.key)
        if (row.card.seats !== null) out.add(row.card.seats.key)
      }
      if (row.kind === 'counts') for (const count of row.counts) out.add(count.key)
    }
  }
  for (const key of ['legend', 'history', 'decisions'] as const) out.add(key)
  return out
}

function detailOf(input: BoardInput, parts: Parts, keys: ReadonlySet<Key>): Detail | null {
  const { open, width } = input
  if (open.frame === null || !keys.has(open.frame)) return null
  const reg = details(input)
  const block = reg[open.frame]
  if (block === undefined) return null
  return { key: open.frame, label: labelFor(parts, open.frame), lines: layout(block(width), reg, new Set(open.inner), width) }
}

/** What the open block is called: the text of the item that carries the key. */
function labelFor(parts: Parts, key: Key): string {
  const { title, bar, list, board, footer } = parts
  if (key === title.key) return title.text
  if (key === 'steps') return bar === null || bar.playbook === '' ? '段' : `${bar.playbook} の段`
  if (key === 'rounds') return `第 ${list?.round ?? 0} 回のやること`
  if (key === 'rebuilt') return '復元'
  if (key === 'elsewhere') return elsewhereText(parts.elsewhere?.n ?? 0)
  if (key === 'legend') return '記号'
  if (key === 'history') return footerText(footer).history
  if (key === 'decisions') return footerText(footer).decisions
  for (const [i, step] of bar?.steps.entries() ?? []) if (step.key === key) return `${i + 1} ${step.name}`
  const task = list?.tasks.find(one => one.key === key)
  if (task !== undefined) return task.text
  for (const row of [...board.done.rows, ...board.running.rows]) {
    if (row.kind === 'counts' && row.counts.some(count => count.key === key)) return countText(row.counts.filter(count => count.key === key))
    if (row.kind !== 'card') continue
    if (row.card.seats?.key === key) return `◇${row.card.seats.n}`
    if (row.card.key === key) return row.card.kind === 'main' ? 'main' : `${row.card.chip} ${row.card.model} ${row.card.description}`
  }
  return key
}

// ---- Painting the terminal lines, top to bottom. ----------------------------------------------------------------------------

/** The view as the terminal's lines: the prototype's width rules, every line at most view.width cells. */
export function paint(view: View): Frame {
  const W = view.width
  const lines: Line[] = [paintTitle(view.title), ...paintElsewhere(view.elsewhere), ...paintBar(view.bar, W), ...paintList(view.list, W), paintDivider(view.divider, W), ...paintBoard(view.board, W), L([R(view.legend, 'faint', 'legend', 'legend')]), ...paintFooter(view.footer, W)]
  return { lines: paintDetail(lines, view.detail, W), keys: view.keys }
}

function paintTitle(title: Title): Line {
  if (title.key === null) return L([F(title.text, 'dim')])
  const status = title.status === 'waiting' ? [R(' ⏸ あなたの番 ', 'loud', 'task', 'title'), R(' ', 'text', 'task', 'title')] : [R('▶ ', 'run', 'task', 'title')]
  return L([...status, F(title.text, 'bold', 'task', 'title')], 'task')
}

function paintElsewhere(elsewhere: Elsewhere | null): Line[] {
  if (elsewhere === null) return []
  return [L([R('▷ ', 'todo'), R(`${elsewhereText(elsewhere.n)}  `, 'dim'), F(elsewhere.title, 'text'), R(`  ${elsewhere.age}分前`, 'faint')], 'elsewhere')]
}

/** The step bar and every step's name under its segment. A segment is as wide as its name, grows with the pane up
 *  to 12 cells, and the playbook prefix gives way first when the names do not fit. */
function paintBar(bar: Bar | null, W: number): Line[] {
  if (bar === null) return []
  const n = bar.steps.length
  const names = bar.steps.map(step => step.name)
  const need = names.map(name => Math.max(4, cols(name)))
  const used = need.reduce((a, b) => a + b, 0) + n - 1
  let prefix = clip(bar.playbook, 11)
  if (cols(prefix) + 2 + used > W) prefix = W - used - 2 >= 4 ? clip(bar.playbook, W - used - 2) : ''
  const lead = prefix === '' ? 0 : cols(prefix) + 2
  const grow = Math.floor((W - lead - used) / n)
  const widths = lead + used > W ? need.map(() => Math.max(2, Math.floor((W - lead - (n - 1)) / n))) : need.map(w => Math.min(12, w + grow))
  const segs: Run[] = prefix === '' ? [] : [R(prefix, 'label', 'task', 'bar'), R('  ')]
  const under: Run[] = lead === 0 ? [] : [R(' '.repeat(lead))]
  bar.steps.forEach((step, i) => {
    const w = widths[i] ?? 4
    if (i > 0) {
      segs.push(R(' '))
      under.push(R(' '))
    }
    const [ch, style] = SEG[step.state]
    const half = Math.floor((w - 1) / 2)
    const seg = step.state === 'skipped' ? ch.repeat(half) + '⊘' + ch.repeat(w - 1 - half) : ch.repeat(w)
    segs.push(R(seg, style, step.key, 'bar'))
    const name = cut(step.name, w)
    const left = Math.floor((w - cols(name)) / 2)
    under.push(R(' '.repeat(left)), R(name, NAME[step.state], step.key, 'name'), R(' '.repeat(w - cols(name) - left)))
  })
  return [L(segs, 'steps'), L(under, 'steps')]
}

/** The latest round's tasks, one row each with its state mark; the head carries the round marks, the count, and at
 *  its right end ✔すべて済み and the record's age. */
function paintList(list: TaskList | null, W: number): Line[] {
  if (list === null) return []
  const head = [
    R('回 ', 'dim', 'rounds', 'head'),
    ...list.rounds.map(n => R('▪', n === list.round ? 'text' : 'faint', 'rounds', 'head')),
    R(`  第 ${list.round} 回のやること `, 'dim', 'rounds', 'head'),
    R(`${list.done}/${list.total}`, 'dim'),
  ]
  const tail = [...(list.allDone ? [R('✔すべて済み', 'done', 'steps', 'tail'), R('  ', 'text', 'steps', 'tail')] : []), R(`記録 ${list.age}分前`, 'faint', 'steps', 'tail')]
  const lines = [L([...head, R(' '.repeat(Math.max(1, W - runsCols(head) - runsCols(tail)))), ...tail])]
  for (const task of list.tasks) {
    const [mark, style] = TASK_MARK[task.state]
    lines.push(L([R(' ', 'text', task.key), R(`${mark} `, task.loud ? 'loud' : style, task.key), ...(task.ask ? [R('あなた ', 'label', task.key)] : []), F(task.text, taskTextStyle(task), task.key)], task.key))
  }
  if (list.tasks.length === 0) lines.push(L([R(' まだない', 'faint')]))
  return lines
}

function paintDivider(divider: Divider | null, W: number): Line {
  const left = '━━ 実行 '
  const right = divider === null ? ' ━━' : ` ${divider.started} +${divider.elapsed}分 ━━`
  return L([R(left, 'faint'), R('━'.repeat(Math.max(0, W - cols(left) - cols(right))), 'faint'), R(right, 'faint')])
}

/** Exactly n cells: clipped when over, padded when under. A clip can land one cell short when a two-cell character
 *  does not fit, and the pad after it keeps the │ between the columns straight. */
const padRuns = (runs: Run[], n: number): Run[] => {
  const fitted = fit(runs, n)
  const rest = n - runsCols(fitted)
  return rest > 0 ? [...fitted, R(' '.repeat(rest))] : fitted
}

function paintBoard(board: Board, W: number): Line[] {
  const left = Math.floor((W - 2) / 2)
  const CW: [number, number] = [left, W - 2 - left]
  const sep = R(' │', 'bar')
  const head = (column: Column): Run[] => [
    R(column.label, 'label'),
    R(' '),
    R('▮'.repeat(Math.min(column.count, MAX_MARKS))),
    ...(column.count > MAX_MARKS ? [R(`${column.count}`, 'dim')] : []),
    ...(column.rebuilt ? [R(' 復元', 'label', 'rebuilt', 'head')] : []),
  ]
  const lines = [L([...padRuns(head(board.done), CW[0]), sep, ...padRuns(head(board.running), CW[1])])]
  const rows = Math.max(board.done.rows.length, board.running.rows.length)
  for (let i = 0; i < rows; i++) lines.push(L([...padRuns(rowRuns(board.done.rows[i]), CW[0]), sep, ...padRuns(rowRuns(board.running.rows[i]), CW[1])]))
  return lines
}

const seatRun = (seats: SeatChip): Run => R(`◇${seats.n}`, seats.running ? 'chipSeat' : 'chipSeatDim', seats.key, 'board')

function rowRuns(row: BoardRow | undefined): Run[] {
  if (row === undefined) return []
  if (row.kind === 'empty') return [R(` ${row.text}`, 'faint')]
  if (row.kind === 'counts') return [R(' '), ...row.counts.map(count => R(`${count.glyph}${count.n} `, count.glyph === '●' ? 'label' : 'text', count.key, 'count'))]
  const { card } = row
  const seats = card.seats === null ? [] : [R(' '), seatRun(card.seats)]
  if (card.kind === 'main') return [R(' main ', card.running ? 'chipMain' : 'chipMainDim', card.key, 'board'), ...seats]
  return [
    ...(card.nested ? [R('└', 'faint', card.key, 'board')] : []),
    R(` ${card.chip} `, card.running ? 'chipAgent' : 'chipAgentDim', card.key, 'board'),
    R(' ', 'text', card.key, 'board'),
    R(card.model, card.running ? 'dim' : 'faint', card.key, 'board'),
    ...seats,
    R(' ', 'text', card.key, 'desc'),
    F(card.description, card.running ? 'text' : 'dim', card.key, 'desc'),
  ]
}

/** The three items, then [閉じる] at the right end of the first line. An item that does not fit before [閉じる] goes
 *  whole to the next line, so a narrow pane keeps the one control that closes it. */
function paintFooter(footer: Footer, W: number): Line[] {
  const text = footerText(footer)
  const items = [
    [R(text.history, 'press', 'history', 'foot'), ...(text.cancelled === '' ? [] : [R(text.cancelled, 'dim', 'history', 'foot')])],
    [R(text.decisions, 'press', 'decisions', 'foot')],
    [R(text.legend, 'press', 'legend', 'foot')],
  ]
  const rows: Run[][] = [[]]
  for (const item of items) {
    const row = rows[rows.length - 1]!
    const runs = row.length === 0 ? item : [R('  '), ...item]
    const room = rows.length === 1 ? W - 1 - cols(CLOSE) : W
    if (runsCols(row) + runsCols(runs) <= room) row.push(...runs)
    else rows.push([...item])
  }
  const [first = [], ...rest] = rows
  return [L([...first, R(' '.repeat(W - runsCols(first) - cols(CLOSE))), R(CLOSE, 'press', 'close', 'foot')]), ...rest.map(runs => L(runs))]
}

/** The frame fitted to the width, its runs that carry the open key marked sel, then ━━ 詳細 and the open block. The
 *  terminal's ▾ caption is the text of the frame runs that carry the key, as it was before the view existed. */
function paintDetail(lines: Line[], detail: Detail | null, W: number): Line[] {
  const shown = detail === null ? null : detail.key
  const out = lines.map(line => ({ ...line, runs: fit(line.runs, W) })).map(line =>
    shown === null ? line : { ...line, runs: line.runs.map(run => (run.key === shown ? { ...run, sel: true as const } : run)), ...(line.key === shown ? { open: true as const } : {}) },
  )
  if (detail === null) return out
  const label = clip(captionOf(lines, detail.key), W - 3 - cols(CLOSE))
  out.push(L([R('━━ 詳細 ', 'faint'), R('━'.repeat(Math.max(0, W - 8)), 'faint')]))
  out.push({ runs: fit([R('▾ ', 'press', detail.key, 'detail'), R(label, 'bold', detail.key, 'detail'), R(' '.repeat(Math.max(1, W - 2 - cols(label) - cols(CLOSE)))), R(CLOSE, 'press', detail.key, 'close')], W), key: detail.key, open: true })
  out.push(...detail.lines)
  return out
}

/** The text of the frame runs that carry the key, else the line's. */
function captionOf(lines: readonly Line[], key: Key): string {
  for (const line of lines) {
    const own = line.runs.filter(run => run.key === key)
    const text = (own.length > 0 ? own : line.key === key ? line.runs : []).map(run => run.text).join('').replace(/\s+/g, ' ').trim()
    if (text !== '') return text
  }
  return key
}

// ---- The detail area. --------------------------------------------------------------------------------------------------------

type Block = (width: number) => Line[]
type Registry = Partial<Record<Key, Block>>

/** A block's lines fitted to width, with the inner keys opened in place under their line. Consecutive lines that
 *  share a key (a header group) open their blocks below the group's last line. */
function layout(lines: Line[], reg: Registry, open: ReadonlySet<Key>, width: number): Line[] {
  const out: Line[] = []
  let pending: Key[] = []
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const isOpen = line.key !== undefined && isKey(line.key) && open.has(line.key)
    out.push({ ...line, runs: fit(line.runs, width), ...(isOpen ? { open: true as const } : {}) })
    for (const key of [line.key, ...line.runs.map(run => run.key)]) if (key !== undefined && isKey(key)) pending.push(key)
    if (line.key !== undefined && lines[i + 1]?.key === line.key) continue
    for (const key of new Set(pending)) {
      const block = reg[key]
      if (!open.has(key) || block === undefined) continue
      for (const sub of layout(block(width - 2), reg, open, width - 2)) out.push({ ...sub, runs: [R('│ ', 'bar'), ...sub.runs] })
    }
    pending = []
  }
  return out
}

const foldLines = (text: string, w: number, style: Style, lead = ''): Line[] =>
  text === '' ? [] : fold(text, w - cols(lead)).map((line, i) => L([R(i === 0 ? lead : ' '.repeat(cols(lead)), 'dim'), R(line, style)]))

const TOOL_JA: Record<string, string> = { Agent: '起動', Bash: 'コマンド', Skill: 'skill', Write: '書いた', Edit: '書いた', NotebookEdit: '書いた', AskUserQuestion: '質問' }
const REASON_JA = { aborted: '中断された', refusal: '拒否された', error: 'エラーで終わった', unknown: '終わりを聞いていない (記録から)' } as const

/** What a record is about: its playbook, its request and purpose, and why it stopped. */
const aboutLines = (track: Track, w: number): Line[] => [
  track.workflow === '?' ? L([R('playbook 不明', 'na'), R('  見出しの括弧に playbook か skill の名がない', 'faint')]) : L([R(track.workflow, 'label'), R(`  /track の呼び名 ${workflowName(track.workflow)}`, 'dim')]),
  ...foldLines(WORKFLOWS[track.workflow]?.summary ?? '', w, 'faint', '  '),
  ...foldLines(track.request, w, 'text', '依頼 '),
  ...foldLines(track.purpose, w, 'text', '目的 '),
  ...(track.cancelled !== null ? foldLines(track.cancelled, w, 'cancel', '中止 ') : []),
]

/** A record of ほかのタスク opened in place, all of it, since it is the one place left to read a finished or stopped
 *  record: what it is about, its decisions, its steps and their notes, and every round with its tasks and their notes. */
function recordLines(track: Track, w: number, now: Ms): Line[] {
  const latest = latestRound(track)
  const states = taskStates(track)
  const taskLines = (round: Round, task: Task, i: number): Line[] => {
    const state: TaskState = round === latest ? states[i]! : task.done ? 'done' : track.cancelled !== null ? 'cancelled' : 'plan'
    const [glyph, style] = TASK_MARK[state]
    const head = [R(`${glyph} `, style), ...(task.ask ? [R('あなた ', 'label')] : [])]
    const text = fold(task.text, w - runsCols(head)).map((line, n) => L([...(n === 0 ? head : [R(' '.repeat(runsCols(head)))]), R(line, state === 'cancelled' ? 'cancel' : 'dim')]))
    return [...text, ...foldLines(task.note, w, 'faint', '  メモ ')]
  }
  return [
    ...foldLines(track.title, w, track.cancelled !== null ? 'cancel' : 'bold'),
    ...foldLines(`.audit/${track.file}  ${ago(track.mtimeMs, now)}に更新`, w, 'dim', '記録 '),
    ...aboutLines(track, w),
    ...foldLines(track.decisions.join(' · '), w, 'text', '決めたこと '),
    ...foldLines(track.steps.map((step, i) => `${STEP_GLYPH[step.state][0]}${stepInfo(track.workflow, i).short}`).join(' '), w, 'dim', '段 '),
    ...track.steps.flatMap((step, i) => foldLines(step.note, w, 'faint', `  ${i + 1} ${stepInfo(track.workflow, i).short} `)),
    ...track.rounds.flatMap(round => [
      L([R(`第 ${round.n} 回 `, 'dim'), R(when(round.at, now), 'faint'), R(`  やること ${round.tasks.filter(task => task.done).length}/${round.tasks.length}`, 'dim')]),
      ...foldLines(round.request, w, 'text', '依頼 '),
      ...foldLines(round.purpose, w, 'text', '目的 '),
      ...round.tasks.flatMap((task, i) => taskLines(round, task, i)),
    ]),
  ]
}

const actorName = (activity: Activity, id: ActorId): string => (id === 'main' ? 'main' : (activity.agents[id] !== undefined ? chipOf(activity.agents[id]!) : id.slice(0, 7)))
const stateWord = (running: boolean) => (running ? '動いている' : '済み')

function details(input: BoardInput): Registry {
  const { track, others, elsewhere, activity, now } = input
  const reg: Registry = {}
  const taskRow = (round: Round, task: Task, i: number) =>
    L([R(task.done ? '✓ ' : '□ ', task.done ? 'done' : 'todo'), ...(task.ask ? [R('あなた ', 'label')] : []), F(task.text, 'dim')], `task:${round.n}:${i}`)
  const roundBody = (round: Round, w: number, withTasks: boolean): Line[] => [
    ...foldLines(round.request, w, 'text', '依頼 '),
    ...foldLines(round.purpose, w, 'text', '目的 '),
    ...(withTasks ? round.tasks.map((task, i) => taskRow(round, task, i)) : []),
  ]

  if (track !== undefined) {
    const latest = latestRound(track)
    reg.task = w => [...foldLines(track.title, w, 'bold'), L([R('記録 ', 'dim'), R(`.audit/${track.file}`, 'dim')]), ...aboutLines(track, w)]
    reg.steps = w => [
      L([R(`${track.workflow} の段`, 'bold'), R('  Claude の記録', 'label')]),
      ...track.steps.map((step, i) => {
        const [glyph, style] = STEP_GLYPH[step.state]
        const info = stepInfo(track.workflow, i)
        return L([R(`${glyph} ${i + 1} `, style), R(info.short, step.state === 'current' ? 'now' : step.state === 'todo' ? 'todo' : 'dim'), R(`  ${info.what}`, 'faint')], `step:${i + 1}`)
      }),
      ...(w > 0 && track.steps.length === 0 ? [L([R('段のない記録', 'faint')])] : []),
    ]
    track.steps.forEach((step, i) => {
      const info = stepInfo(track.workflow, i)
      reg[`step:${i + 1}`] = w => [
        L([R(`${i + 1} ${info.short}`, 'bold'), R(`  ${info.what}`, 'dim')]),
        ...foldLines(step.text, w, 'dim'),
        ...(step.note !== '' ? foldLines(step.note, w, 'text', 'メモ ') : [L([R('メモ なし', 'faint')])]),
      ]
    })
    for (const round of track.rounds) {
      reg[`round:${round.n}`] = w => roundBody(round, w, round !== latest)
      round.tasks.forEach((task, i) => {
        reg[`task:${round.n}:${i}`] = w => [...foldLines(task.text, w, 'text'), ...(task.note !== '' ? foldLines(task.note, w, 'dim', 'メモ ') : [L([R('メモ なし', 'faint')])])]
      })
    }
    reg.rounds = w =>
      track.rounds.flatMap(round => [
        L([R(`第 ${round.n} 回 `, 'bold'), R(when(round.at, now), 'dim'), R(`  やること ${round.tasks.filter(task => task.done).length}/${round.tasks.length}`, 'dim'), ...(round === latest ? [R('  いまの回', 'label')] : [])]),
        ...roundBody(round, w - 2, round !== latest).map(line => ({ ...line, runs: [R('  '), ...line.runs] })),
      ])
    reg.decisions = w => (track.decisions.length > 0 ? track.decisions.flatMap(one => foldLines(one, w, 'text', '· ')) : [L([R('まだない', 'dim')])])
  }

  reg.activity = w => {
    const calls = activity.main.calls
    const count: Record<string, number> = {}
    for (const call of calls) {
      const name = TOOL_JA[call.tool] ?? call.tool
      count[name] = (count[name] ?? 0) + 1
    }
    const shown = calls.filter(call => call.tool !== 'Bash').slice(-12)
    const out = [
      L([R('実施歴', 'bold'), R(`  main の呼び出し ${calls.length} 回${track === undefined ? '' : ` (開始 ${when(track.startedAt, now)})`}`, 'dim')]),
      ...fold(Object.entries(count).map(([name, n]) => `${name} ${n}`).join(' · '), w).map(text => L([R(text, 'faint')])),
      ...shown.map(call => L([R(`${hhmm(call.at)} `, 'faint'), F(call.text, 'dim')])),
      ...commitsBy(activity, 'main').slice(-4).map(commit => L([R(`${commit.at === null ? '時刻 不明' : hhmm(commit.at)} `, 'faint'), R(`commit ${commit.sha}`, 'text'), F(` ${commit.subject ?? ''}`, 'dim')])),
    ]
    if (shown.length === 0 && commitsBy(activity, 'main').length === 0) out.push(L([R('起動・commit・skill・ファイルはまだない', 'faint')]))
    out.push(L([R(`▸ すべての呼び出し ${calls.length} 件`, 'press')], 'activity/all'))
    if (activity.skills.length > 0) out.push(L([R('skill  ', 'dim'), F(activity.skills.map(use => `${use.skill.replace(/^pstack:/, '')}${use.by === 'main' ? '' : ` (${actorName(activity, use.by)})`}`).join(' · '), 'text')]))
    return out
  }
  reg['activity/all'] = () => (activity.main.calls.length > 0 ? activity.main.calls.map(call => L([R(`${hhmm(call.at)} `, 'faint'), F(call.text, 'dim')])) : [L([R('まだない', 'faint')])])

  for (const card of Object.values(activity.agents)) agentBlocks(reg, card, activity, now)
  for (const [host, seats] of seatsBeside(activity)) seatBlocks(reg, host, seats, activity, now)

  reg.changes = () => {
    const list = activity.changes.slice(-8).reverse()
    if (list.length === 0) return [L([R('commit・PR はこのセッションではまだない', 'faint')])]
    return list.map(change =>
      L([
        R(`${change.at === null ? '時刻 不明' : when(change.at, now)} `, 'faint'),
        R(change.kind === 'pr' ? `PR #${change.number} ${change.action}` : `commit ${change.sha}`, 'text'),
        R(` ${actorName(activity, change.by)} `, 'dim'),
        F(change.kind === 'commit' ? (change.subject ?? '') : (change.url ?? ''), 'faint'),
      ]),
    )
  }

  const byStart = [...others].sort((a, b) => a.startedAt - b.startedAt)
  const today = new Date(now).setHours(0, 0, 0, 0)
  const recent = new Set([...others].sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 3))
  const shownHistory = byStart.filter(one => one.startedAt >= today || isActive(one) || recent.has(one))
  const older = byStart.filter(one => !shownHistory.includes(one))
  const historyRow = (one: Track) => {
    const [glyph, style]: [string, Style] = one.cancelled !== null ? ['✕ ', 'cancel'] : isActive(one) ? ['▷ ', 'todo'] : ['✓ ', 'done']
    return L([R(glyph, style), R(`${when(one.startedAt, now)} `, 'faint'), F(one.title, one.cancelled !== null ? 'cancel' : 'dim'), R(` ${one.cancelled !== null ? '中止' : workflowName(one.workflow)}`, 'faint')], `history/${one.file}`)
  }
  for (const one of others) reg[`history/${one.file}`] = w => recordLines(one, w, now)
  reg.history = () => [
    L([R('ほかのタスク', 'bold'), R(`  ${others.length} 件 (開始した順)`, 'dim')]),
    ...(others.length === 0 ? [L([R('ほかの記録はない', 'faint')])] : shownHistory.map(historyRow)),
    ...(older.length > 0 ? [L([R(`▸ 以前の記録 ${older.length} 件`, 'press'), R(older.some(one => one.cancelled !== null) ? ` (中止 ${older.filter(one => one.cancelled !== null).length})` : '', 'dim')], 'history/older')] : []),
  ]
  reg['history/older'] = () => older.map(historyRow)
  reg.elsewhere = () => [L([R('別のセッションの記録', 'bold'), R(`  進行中 ${elsewhere.length} 件 (新しい順)`, 'dim')]), ...elsewhere.map(historyRow)]

  reg.legend = w => [
    L([R('記号', 'bold')]),
    L([R('やること  ✓ 済み  ◉ いま (最新の回の最初のまだ)  ◷ 予定', 'dim')]),
    L([R('          ⏸ あなたの番  ✕ 中止で残った', 'dim')]),
    L([R('段の帯    █ 済み  ▒⊘▒ 省いた  █ いま (白)  ░ これから', 'dim')]),
    L([R('板        ▮ 数  ◆ commit  ▲ PR  ● skill  ◇ 外部席  └ 親の下で起動', 'dim')]),
    L([R(' ⏸ あなたの番 ', 'loud'), R(' 強い色はこれだけ。記録が進んでいて、誰も動いていないとき', 'dim')]),
    ...fold('「Claude の記録」は Claude が .audit に書いた計画。印は遅れて付くことがあるので、「記録 N分前」と見比べる。', w).map(text => L([R(text, 'dim')])),
    L([R('札や行を押すと下に詳しく開き、もう一度押すと閉じる', 'dim')]),
    L([R('▸ pstack の言葉', 'press')], 'legend/glossary'),
  ]
  reg['legend/glossary'] = w =>
    GLOSSARY.flatMap(([term, text]) => [L([R(term, 'label')]), ...fold(text, w - 2).map(line => L([R(`  ${line}`, 'dim')]))])

  if (activity.rebuilt !== null) {
    const rebuilt = activity.rebuilt
    const replayedCommits = activity.changes.filter(change => change.at === null).length
    reg.rebuilt = w => [
      L([R('復元', 'bold'), R('  claude --continue のあと、transcript から組み立て直した', 'dim')]),
      ...foldLines(`起動 ${rebuilt.agents} · commit と PR ${replayedCommits} · skill ${activity.skills.filter(use => use.at === null).length}`, w, 'text', '取れたもの    '),
      ...foldLines(`開始と終了の時刻 (時刻 不明と出る)${rebuilt.nestedDenied > 0 ? ` · 子エージェントの transcript ${rebuilt.nestedDenied} 件` : ''} · 子エージェントの commit · 子エージェントの書いたファイル`, w, 'faint', '取れないもの  '),
    ]
  }
  return reg
}

function agentBlocks(reg: Registry, card: AgentCard, activity: Activity, now: Ms): void {
  const key = `agent:${card.id}` as const
  const run = card.run
  const running = run.state === 'running'
  const duration =
    run.state === 'running'
      ? card.startedAt === null ? '時刻 不明' : `${span(card.startedAt, now)} 経過`
      : run.durationMs !== null ? span(0, run.durationMs) : card.startedAt !== null && run.endedAt !== null ? span(card.startedAt, run.endedAt) : '時間 不明'
  const commits = commitsBy(activity, card.id)
  reg[key] = w => [
    L([R(chipOf(card), 'bold'), R(`  ${stateWord(running)} `, running ? 'run' : 'done'), R(duration, 'dim')]),
    ...foldLines(card.description, w, 'text'),
    L([R(`model: ${modelAlias(card.model)}`, 'text'), R(card.model === '' ? '' : ` (${card.model})`, 'faint'), R(` · effort: ${card.effort ?? '既定'}`, 'dim')]),
    L([R(`type: ${card.type}`, 'dim'), R(card.background ? ' · 裏で動く' : '', 'faint')]),
    L([R(`起動したもの: ${actorName(activity, card.parent)}`, 'dim'), R(card.startedAt === null ? ' · 時刻 不明' : ` · ${when(card.startedAt, now)} に起動`, 'faint')]),
    ...(running && card.lastCall !== null ? [L([R('最新の動き ', 'dim'), R(`(${ago(card.lastCall.at, now)}) `, 'faint'), F(card.lastCall.text, 'dim')])] : []),
    ...(run.state === 'done' && run.reason !== 'answer' ? [L([R(`終わり方: ${REASON_JA[run.reason]}`, 'na')])] : []),
    L([R('指示 ', 'dim'), card.brief === '' ? R('取れない', 'na') : F(card.brief.replace(/\s+/g, ' '), 'text')], `${key}/brief`),
    run.state === 'done' && run.report !== ''
      ? L([R('報告 ', 'dim'), F(run.report.replace(/\s+/g, ' '), 'text')], `${key}/report`)
      : L([R('報告 ', 'dim'), R(running ? 'まだない (動いている)' : '記録にない', 'faint')], `${key}/report`),
    L([R(`▸ 書いたファイル ${card.unseenWrites ? (card.written.length > 0 ? `${card.written.length} (ほかは取れない)` : '取れない') : card.written.length} · commit ${commits.length}`, 'press')], `${key}/files`),
  ]
  reg[`${key}/brief`] = w => [
    L([R('指示の全文', 'bold'), R(`  ${card.briefChars} 字${card.briefChars > CAP.brief ? ` (先頭 ${CAP.brief} 字)` : ''}`, 'faint')]),
    ...(card.brief === '' ? [L([R('取れない', 'na')])] : foldLines(card.brief, w, 'dim')),
  ]
  reg[`${key}/report`] = w =>
    run.state === 'done' && run.report !== ''
      ? [L([R('報告の全文', 'bold'), R(`  ${run.reportChars} 字${run.reportChars > CAP.report ? ` (先頭 ${CAP.report} 字)` : ''}`, 'faint')]), ...foldLines(run.report, w, 'dim')]
      : [L([R(running ? '報告はまだない (動いている)' : '報告は記録にない', 'faint')])]
  reg[`${key}/files`] = w => [
    L([R('書いたファイル', 'bold')]),
    ...card.written.flatMap(path => foldLines(path, w, 'dim', '· ')),
    ...(card.unseenWrites ? [L([R(card.written.length > 0 ? 'ほかは取れない' : '取れない', 'na'), R('  書き込みの結果を確かめられない (記録から)', 'faint')])] : card.written.length === 0 ? [L([R('なし', 'faint')])] : []),
    L([R('commit', 'bold')]),
    ...(commits.length > 0 ? commits.map(commit => L([R(`${commit.sha} `, 'text'), F(commit.subject ?? '', 'dim')])) : [L([R('なし', 'faint')])]),
  ]
}

function seatBlocks(reg: Registry, host: ActorId, seats: Seat[], activity: Activity, now: Ms): void {
  const first = seats[0]
  if (first === undefined) return
  reg[`seats:${host}`] = () => [
    L([R(`外部席 ${seats.length} 席`, 'bold'), R(`  起動したもの: ${actorName(activity, first.parent)}`, 'dim')]),
    ...seats.flatMap(seat => {
      const timing =
        seat.run.state === 'running'
          ? seat.startedAt === null ? '' : ` ${span(seat.startedAt, now)} 経過`
          : seat.startedAt !== null && seat.run.endedAt !== null ? ` ${span(seat.startedAt, seat.run.endedAt)}` : ''
      return [
        L([R('◇ ', 'seat'), R(`${stateWord(seat.run.state === 'running')}${timing} · ${seat.mode} · `, 'dim'), F(seat.entry, 'seat')], `seat:${seat.toolUseId}`),
        ...(seat.brief === null ? [] : [L([R(' 指示 ', 'dim'), F(seat.brief.replace(/\s+/g, ' '), 'faint')])]),
      ]
    }),
    L([R('途中経過  ', 'dim'), R('取れない', 'na'), F('  席のログは mod に届かない', 'faint')]),
  ]
  for (const seat of seats) {
    reg[`seat:${seat.toolUseId}`] = w => [
      L([R(`model: ${seat.model}`, 'text'), R(`  effort: ${seat.effort}`, 'dim')]),
      L([R(`runner: ${seat.runner} · ${seat.mode}`, 'dim')]),
      ...(seat.brief === null ? [L([R('指示 ', 'dim'), R('取れない', 'na'), R(`  ${seat.promptFile}`, 'faint')])] : foldLines(seat.brief, w, 'dim', '指示 ')),
      L([R('結果 ', 'dim'), R(seat.run.state === 'running' ? 'まだない' : seat.run.how === 'snapshot' ? '終了 (ターンの終わりの一覧から消えた)' : '終了 (記録から)', 'faint')]),
    ]
  }
}

const GLOSSARY: readonly [string, string][] = [
  ['playbook', 'poteto-mode が依頼を当てはめる手順書。Feature、Bug fix、Prototype など。段 (step) の並びを決める'],
  ['step (段)', 'playbook の 1 項目。Claude が記録に印を付けて進める'],
  ['skill', '呼ぶと読み込まれる指示書。/how、no-comments、interrogate など。poteto-mode 自体も skill'],
  ['role', 'サブエージェントの役。pstack-models.md の行の名前 (feature, refactoring、swarm workers など)。mod には届かないので、札には subagent_type の略 (poteto など) を出す'],
  ['外部席', 'pstack-external-seats が Bash から起こす、pstack の外のモデル。write は書く席、readonly は読むだけの席'],
  ['第 N 回', 'あなたの直しや追加の依頼で、同じタスクの計画をやり直した回'],
  ['あなた (Operator)', '記録の Operator: の行。あなたがしないと先へ進まないこと'],
  ['復元', 'claude --continue のあと、transcript から組み立て直した札。時刻は分からない'],
]
