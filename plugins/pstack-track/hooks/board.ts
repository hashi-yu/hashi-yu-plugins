// The K board as a pure function. board() turns (record, activity, width, open keys, now) into a Frame of lines, each
// a list of runs with a style and a press key, the prototype's model (render.js: planBarK, taskListK, k, bottom,
// press, register). Nothing here knows about Box, Text or Button; draw.tsx does. So a test calls board() for every
// width from 40 to 120 without mounting anything.

import type { Activity, ActorId, AgentCard, Ms, Seat } from './activity'
import { CAP, chipOf, commitsBy, commitsOf, doneAgents, launches, modelAlias, prsOf, runningAgents, seatsBeside } from './activity'
import { ago, clip, cols, cut, fit, fold, hhmm, minutes, runsCols, span, when } from './cells'
import type { Round, StepState, Task, TaskState, Track } from './record'
import { cursorOf, isActive, latestRound, taskStates } from './record'
import { WORKFLOWS } from './workflows'

/** The press keys on the frame (the screen before any press). Pressing one opens its block at the bottom. */
export type FrameKey =
  | 'task'
  | 'steps'
  | `step:${number}`
  | 'rounds'
  | `round:${number}`
  | `task:${number}:${number}`
  | 'decisions'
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
/** The one control that is not a detail: the close button on the footer. draw() routes it to onClose. */
export type PressKey = Key | 'close'

/** At most one frame block is open (the owner's replace choice), plus what was opened inside it. */
export type Open = { frame: Key | null; inner: Key[] }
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
  /** Top to bottom: title, bar, names, list head, tasks, ━━ 実行, board head, board rows, legend, footer, then
   *  ━━ 詳細 and the open block when one is open. Invariant: cols(text of every line) <= width. */
  lines: Line[]
  /** The frame keys drawn this time. press() treats these in replace mode and every other key in place. */
  keys: ReadonlySet<Key>
}

export type BoardInput = {
  /** The record the board draws; undefined draws the empty state. */
  track: Track | undefined
  /** Every other record, for ▸ ほかのタスク N and its block. */
  others: Track[]
  activity: Activity
  /** Already floored at 40 by the caller. */
  width: number
  open: Open
  now: Ms
  /** For the empty state's text. */
  auditDir: string
}

const R = (text: string, style: Style = 'text', key?: PressKey, site?: string): Run => ({ text, style, ...(key === undefined ? {} : { key }), ...(site === undefined ? {} : { site }) })
const F = (text: string, style: Style = 'text', key?: PressKey, site?: string): Run => ({ ...R(text, style, key, site), flex: true })
const L = (runs: Run[], key?: PressKey): Line => ({ runs, ...(key === undefined ? {} : { key }) })

const CLOSE = '[閉じる]'
const MAX_MARKS = 8

/** Whose turn it is: nobody works, neither main nor an agent. Seats are left out, since their end is unproven. */
export const isWaiting = (activity: Activity): boolean => !activity.main.working && runningAgents(activity).length === 0

const stepInfo = (workflow: string, i: number) => WORKFLOWS[workflow]?.steps?.[i] ?? { short: String(i + 1), what: '' }
const workflowName = (workflow: string) => WORKFLOWS[workflow]?.name ?? workflow

const SEG: Record<StepState, [string, Style]> = { done: ['█', 'segDone'], skipped: ['▒', 'segSkip'], current: ['█', 'segNow'], todo: ['░', 'segTodo'] }
const NAME: Record<StepState, Style> = { done: 'done', skipped: 'nameSkip', current: 'now', todo: 'todo' }
const STEP_GLYPH: Record<StepState, [string, Style]> = { done: ['✓', 'done'], skipped: ['⊘', 'faint'], current: ['◉', 'now'], todo: ['○', 'todo'] }
const TASK_MARK: Record<TaskState, [string, Style]> = { done: ['✓', 'done'], answered: ['✓', 'done'], now: ['◉', 'now'], plan: ['◷', 'todo'], ask: ['⏸', 'label'], cancelled: ['✕', 'cancel'] }

export function board(input: BoardInput): Frame {
  const lines: Line[] = [title(input), ...planBar(input), ...taskList(input), divider(input), ...columns(input), legend(), footer(input)]
  const keys = keysIn(lines)
  return { lines: bottom(lines, details(input), input.open, input.width), keys }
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

function keysIn(lines: readonly Line[]): Set<Key> {
  const out = new Set<Key>()
  for (const line of lines) for (const key of [line.key, ...line.runs.map(run => run.key)]) if (key !== undefined && isKey(key)) out.add(key)
  return out
}

// ---- The frame, top to bottom. --------------------------------------------------------------------------------------------

function title(input: BoardInput): Line {
  const { track, activity, auditDir } = input
  const status = isWaiting(activity) ? [R(' ⏸ あなたの番 ', 'loud', track && 'task', 'title'), R(' ', 'text', track && 'task', 'title')] : [R('▶ ', 'run', track && 'task', 'title')]
  if (track === undefined) return L([...status, F(`◇ ${auditDir} に作業の記録 (*.todo.md) がありません`, 'dim')])
  const mark = isActive(track) ? [] : track.cancelled !== null ? [R('✕ ', 'cancel', 'task', 'title')] : [R('✔ ', 'done', 'task', 'title')]
  return L([...status, ...mark, F(track.title, track.cancelled !== null ? 'cancel' : 'bold', 'task', 'title')], 'task')
}

/** The step bar and every step's name under its segment. A segment is as wide as its name, grows with the pane up
 *  to 12 cells, and the playbook prefix gives way first when the names do not fit. */
function planBar(input: BoardInput): Line[] {
  const { track, width: W } = input
  if (track === undefined || track.steps.length === 0) return []
  const n = track.steps.length
  const names = track.steps.map((_, i) => stepInfo(track.workflow, i).short)
  const need = names.map(name => Math.max(4, cols(name)))
  const used = need.reduce((a, b) => a + b, 0) + n - 1
  const playbook = track.workflow === '?' ? '' : track.workflow
  let prefix = clip(playbook, 11)
  if (cols(prefix) + 2 + used > W) prefix = W - used - 2 >= 4 ? clip(playbook, W - used - 2) : ''
  const lead = prefix === '' ? 0 : cols(prefix) + 2
  const grow = Math.floor((W - lead - used) / n)
  const widths = lead + used > W ? need.map(() => Math.max(2, Math.floor((W - lead - (n - 1)) / n))) : need.map(w => Math.min(12, w + grow))
  const bar: Run[] = prefix === '' ? [] : [R(prefix, 'label', 'task', 'bar'), R('  ')]
  const under: Run[] = lead === 0 ? [] : [R(' '.repeat(lead))]
  track.steps.forEach((step, i) => {
    const w = widths[i] ?? 4
    if (i > 0) {
      bar.push(R(' '))
      under.push(R(' '))
    }
    const [ch, style] = SEG[step.state]
    const half = Math.floor((w - 1) / 2)
    const seg = step.state === 'skipped' ? ch.repeat(half) + '⊘' + ch.repeat(w - 1 - half) : ch.repeat(w)
    bar.push(R(seg, style, `step:${i + 1}`, 'bar'))
    const name = cut(names[i] ?? '', w)
    const left = Math.floor((w - cols(name)) / 2)
    under.push(R(' '.repeat(left)), R(name, NAME[step.state], `step:${i + 1}`, 'name'), R(' '.repeat(w - cols(name) - left)))
  })
  return [L(bar, 'steps'), L(under, 'steps')]
}

/** The latest round's tasks, one row each with its state mark; the head carries the round marks, the count, and at
 *  its right end ✔すべて済み and the record's age. */
function taskList(input: BoardInput): Line[] {
  const { track, activity, width: W, now } = input
  if (track === undefined) return []
  const round = latestRound(track)
  const states = taskStates(track)
  const waiting = isWaiting(activity)
  const done = round.tasks.filter(task => task.done).length
  const head = [
    R('回 ', 'dim', 'rounds', 'head'),
    ...track.rounds.map(one => R('▪', one.n === round.n ? 'text' : 'faint', 'rounds', 'head')),
    R(`  第 ${round.n} 回のやること `, 'dim', 'rounds', 'head'),
    R(`${done}/${round.tasks.length}`, 'dim'),
  ]
  const allDone = cursorOf(track) < 0 && track.steps.length > 0
  const tail = [...(allDone ? [R('✔すべて済み', 'done', 'steps', 'tail'), R('  ', 'text', 'steps', 'tail')] : []), R(`記録 ${minutes(track.mtimeMs, now)}分前`, 'faint', 'steps', 'tail')]
  const lines = [L([...head, R(' '.repeat(Math.max(1, W - runsCols(head) - runsCols(tail)))), ...tail])]
  round.tasks.forEach((task, i) => {
    const state = states[i] ?? 'plan'
    const key = `task:${round.n}:${i}` as const
    const loud = state === 'ask' && waiting
    const [mark, style] = TASK_MARK[state]
    const text: Style = loud ? 'askText' : state === 'now' ? 'now' : task.done ? 'dim' : state === 'cancelled' ? 'cancel' : 'text'
    lines.push(L([R(' ', 'text', key), R(`${mark} `, loud ? 'loud' : style, key), ...(task.ask ? [R('あなた ', 'label', key)] : []), F(task.text, text, key)], key))
  })
  if (round.tasks.length === 0) lines.push(L([R(' まだない', 'faint')]))
  return lines
}

function divider(input: BoardInput): Line {
  const { track, width: W, now } = input
  const left = '━━ 実行 '
  const right = track === undefined ? ' ━━' : ` ${hhmm(track.startedAt)} +${minutes(track.startedAt, now)}分 ━━`
  return L([R(left, 'faint'), R('━'.repeat(Math.max(0, W - cols(left) - cols(right))), 'faint'), R(right, 'faint')])
}

/** Exactly n cells: clipped when over, padded when under. A clip can land one cell short when a two-cell character
 *  does not fit, and the pad after it keeps the │ between the columns straight. */
const padRuns = (runs: Run[], n: number): Run[] => {
  const fitted = fit(runs, n)
  const rest = n - runsCols(fitted)
  return rest > 0 ? [...fitted, R(' '.repeat(rest))] : fitted
}

/** The two columns 済み | 動いている: main's chip in the column its working flag says, one card per launch, 済み
 *  ending with the ◆ ▲ ● counts. */
function columns(input: BoardInput): Line[] {
  const { activity, width: W } = input
  const left = Math.floor((W - 2) / 2)
  const CW: [number, number] = [left, W - 2 - left]
  const sep = R(' │', 'bar')
  const done = doneAgents(activity)
  const running = runningAgents(activity)
  const replayed = Object.values(activity.agents).some(card => card.origin === 'replayed')
  const head = (label: string, n: number, extra: Run[] = []): Run[] => [R(label, 'label'), R(' '), R('▮'.repeat(Math.min(n, MAX_MARKS))), ...(n > MAX_MARKS ? [R(`${n}`, 'dim')] : []), ...extra]
  const lines = [L([...padRuns(head('済み', done.length, replayed ? [R(' 復元', 'label', 'rebuilt', 'head')] : []), CW[0]), sep, ...padRuns(head('動いている', running.length), CW[1])])]
  const doneCol: Run[][] = []
  const runCol: Run[][] = []
  const beside = seatsBeside(activity)
  const mainRow = [R(' main ', activity.main.working ? 'chipMain' : 'chipMainDim', 'activity', 'board')]
  const mainSeats = beside.get('main')
  if (mainSeats !== undefined) mainRow.push(R(' '), seatChip(mainSeats, 'main'))
  ;(activity.main.working ? runCol : doneCol).push(mainRow)
  for (const { card, depth } of launches(activity)) {
    const run = card.run.state === 'running'
    const key = `agent:${card.id}` as const
    const row: Run[] = [
      ...(depth > 0 ? [R('└', 'faint', key, 'board')] : []),
      R(` ${chipOf(card)} `, run ? 'chipAgent' : 'chipAgentDim', key, 'board'),
      R(' ', 'text', key, 'board'),
      R(modelAlias(card.model), run ? 'dim' : 'faint', key, 'board'),
    ]
    const seats = beside.get(card.id)
    if (seats !== undefined) row.push(R(' '), seatChip(seats, card.id))
    row.push(R(' ', 'text', key, 'desc'), F(card.description, run ? 'text' : 'dim', key, 'desc'))
    ;(run ? runCol : doneCol).push(row)
  }
  const badges: Run[] = []
  const commits = commitsOf(activity).length
  const prs = prsOf(activity).length
  if (commits > 0) badges.push(R(`◆${commits} `, 'text', 'changes', 'count'))
  if (prs > 0) badges.push(R(`▲${prs} `, 'text', 'changes', 'count'))
  if (activity.skills.length > 0) badges.push(R(`●${activity.skills.length} `, 'label', 'activity', 'count'))
  if (badges.length > 0) doneCol.push([R(' '), ...badges])
  if (doneCol.length === 0) doneCol.push([R(' まだない', 'faint')])
  if (runCol.length === 0) runCol.push([R(' なし', 'faint')])
  for (let i = 0; i < Math.max(doneCol.length, runCol.length); i++) lines.push(L([...padRuns(doneCol[i] ?? [], CW[0]), sep, ...padRuns(runCol[i] ?? [], CW[1])]))
  return lines
}

const seatChip = (seats: Seat[], host: ActorId): Run => R(`◇${seats.length}`, seats.some(seat => seat.run.state === 'running') ? 'chipSeat' : 'chipSeatDim', `seats:${host}`, 'board')

const legend = (): Line => L([R('✓済み ◉いま ◷予定 ⏸あなた ▮数 ◆commit ▲PR ◇席', 'faint', 'legend', 'legend')])

function footer(input: BoardInput): Line {
  const { track, others, width: W } = input
  const cancelled = others.filter(one => one.cancelled !== null).length
  const runs = [
    R(`▸ ほかのタスク ${others.length}`, 'press', 'history', 'foot'),
    ...(cancelled > 0 ? [R(` (中止 ${cancelled})`, 'dim', 'history', 'foot')] : []),
    R('  '),
    R(`▸ 決めたこと ${track?.decisions.length ?? 0}`, 'press', 'decisions', 'foot'),
    R('  '),
    R('▸ 記号', 'press', 'legend', 'foot'),
  ]
  return L([...runs, R(' '.repeat(Math.max(1, W - runsCols(runs) - cols(CLOSE)))), R(CLOSE, 'press', 'close', 'foot')])
}

// ---- The detail area. --------------------------------------------------------------------------------------------------------

type Block = (width: number) => Line[]
type Registry = Partial<Record<Key, Block>>

/** The frame with the open block appended under ━━ 詳細, its runs on the frame marked sel. */
function bottom(lines: Line[], reg: Registry, open: Open, W: number): Line[] {
  const frameKeys = keysIn(lines)
  const shown = open.frame !== null && frameKeys.has(open.frame) && reg[open.frame] !== undefined ? open.frame : null
  const out = layout(lines, reg, new Set(), W).map(line =>
    shown === null ? line : { ...line, runs: line.runs.map(run => (run.key === shown ? { ...run, sel: true as const } : run)), ...(line.key === shown ? { open: true as const } : {}) },
  )
  if (shown === null) return out
  const label = clip(labelOf(lines, shown), W - 3 - cols(CLOSE))
  out.push(L([R('━━ 詳細 ', 'faint'), R('━'.repeat(Math.max(0, W - 8)), 'faint')]))
  out.push({ runs: fit([R('▾ ', 'press', shown, 'detail'), R(label, 'bold', shown, 'detail'), R(' '.repeat(Math.max(1, W - 2 - cols(label) - cols(CLOSE)))), R(CLOSE, 'press', shown, 'close')], W), key: shown, open: true })
  out.push(...layout(reg[shown]!(W), reg, new Set(open.inner), W))
  return out
}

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

/** The label of the ▾ header: the text of the frame runs that carry the key, else the line's. */
function labelOf(lines: readonly Line[], key: Key): string {
  for (const line of lines) {
    const own = line.runs.filter(run => run.key === key)
    const text = (own.length > 0 ? own : line.key === key ? line.runs : []).map(run => run.text).join('').replace(/\s+/g, ' ').trim()
    if (text !== '') return text
  }
  return key
}

const foldLines = (text: string, w: number, style: Style, lead = ''): Line[] =>
  text === '' ? [] : fold(text, w - cols(lead)).map((line, i) => L([R(i === 0 ? lead : ' '.repeat(cols(lead)), 'dim'), R(line, style)]))

const TOOL_JA: Record<string, string> = { Agent: '起動', Bash: 'コマンド', Skill: 'skill', Write: '書いた', Edit: '書いた', NotebookEdit: '書いた', AskUserQuestion: '質問' }
const REASON_JA = { aborted: '中断された', refusal: '拒否された', error: 'エラーで終わった', unknown: '終わりを聞いていない (記録から)' } as const

const actorName = (activity: Activity, id: ActorId): string => (id === 'main' ? 'main' : (activity.agents[id] !== undefined ? chipOf(activity.agents[id]!) : id.slice(0, 7)))
const stateWord = (running: boolean) => (running ? '動いている' : '済み')

function details(input: BoardInput): Registry {
  const { track, others, activity, now } = input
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
    reg.task = w => [
      ...foldLines(track.title, w, 'bold'),
      L([R('記録 ', 'dim'), R(`.audit/${track.file}`, 'dim')]),
      track.workflow === '?' ? L([R('playbook 不明', 'na'), R('  見出しの括弧に playbook か skill の名がない', 'faint')]) : L([R(track.workflow, 'label'), R(`  /track の呼び名 ${workflowName(track.workflow)}`, 'dim')]),
      ...foldLines(WORKFLOWS[track.workflow]?.summary ?? '', w, 'faint', '  '),
      ...foldLines(track.request, w, 'text', '依頼 '),
      ...foldLines(track.purpose, w, 'text', '目的 '),
      ...(track.cancelled !== null ? foldLines(track.cancelled, w, 'cancel', '中止 ') : []),
    ]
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
    return L([R(glyph, style), R(`${when(one.startedAt, now)} `, 'faint'), F(one.title, one.cancelled !== null ? 'cancel' : 'dim'), R(` ${one.cancelled !== null ? '中止' : workflowName(one.workflow)}`, 'faint')])
  }
  reg.history = () => [
    L([R('ほかのタスク', 'bold'), R(`  ${others.length} 件 (開始した順)`, 'dim')]),
    ...(others.length === 0 ? [L([R('ほかの記録はない', 'faint')])] : shownHistory.map(historyRow)),
    ...(older.length > 0 ? [L([R(`▸ 以前の記録 ${older.length} 件`, 'press'), R(older.some(one => one.cancelled !== null) ? ` (中止 ${older.filter(one => one.cancelled !== null).length})` : '', 'dim')], 'history/older')] : []),
  ]
  reg['history/older'] = () => older.map(historyRow)

  reg.legend = w => [
    L([R('記号', 'bold')]),
    L([R('やること  ✓ 済み  ◉ いま (最新の回の最初のまだ)  ◷ 予定', 'dim')]),
    L([R('          ⏸ あなたの番  ✕ 中止で残った', 'dim')]),
    L([R('段の帯    █ 済み  ▒⊘▒ 省いた  █ いま (白)  ░ これから', 'dim')]),
    L([R('板        ▮ 数  ◆ commit  ▲ PR  ● skill  ◇ 外部席  └ 親の下で起動', 'dim')]),
    L([R(' ⏸ あなたの番 ', 'loud'), R(' 強い色はこれだけ。Claude もエージェントも動いていないとき', 'dim')]),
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
      ...foldLines(`開始と終了の時刻 (時刻 不明と出る)${rebuilt.nestedDenied > 0 ? ` · 子エージェントの transcript ${rebuilt.nestedDenied} 件` : ''} · 子エージェントの commit`, w, 'faint', '取れないもの  '),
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
    L([R(`▸ 書いたファイル ${card.written.length} · commit ${commits.length}`, 'press')], `${key}/files`),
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
    ...(card.written.length > 0 ? card.written.flatMap(path => foldLines(path, w, 'dim', '· ')) : [L([R('なし', 'faint')])]),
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
