import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Pick, Round, Spacing, StageMark, Step, StepState, Task, Track, Turn, Worker } from '../types'
import { WORKFLOWS } from './workflows'
import type { StepInfo } from './workflows'

const PANE = 'pstack-track'
const AUDIT = '.audit'
const TICK_MS = 3000
const LABEL_COLS = 14
const BAR = 20
const DAY_MS = 24 * 60 * 60 * 1000

const GLYPH: Record<StepState, string> = { done: '●', skipped: '⊘', current: '◉', todo: '○' }
const COLOR: Record<StepState, string> = { done: 'success', skipped: 'inactive', current: 'warning', todo: 'subtle' }
const WORKER_STATUS: Record<string, string> = { running: '実行中', pending: '準備中', waiting: '待機中' }
const NO_PICK: Pick = { file: '', round: 'latest', open: null }
const SPACINGS: readonly { id: Spacing; name: string }[] = [
  { id: 'blank', name: '空行' },
  { id: 'dotted', name: '点線' },
  { id: 'none', name: '詰める' },
]
const TITLE = 'pstack の作業状況'
const CLOSE = '[閉じる]'
const LEGEND_COLS = 6
const LEGEND = [
  ['● 済み', '⊘ 省いた', '◉ いまの段階', '○ これから'],
  ['✔ 完了', '▶ いまのタスク', '⏸ あなたの判断待ち', '▷ 途中', '✕ 中止', '□ 残りのやること'],
  ['█ 周回にかかった時間', '▸ 押すと開く', '▾ 開いている'],
]

type Part = { before: string; text: string; color?: string; bold?: boolean; dimColor?: boolean }

const tracks = atom({ plugin: 'pstack-track', key: 'tracks' } as const, [], { shape: 'tracks-8' })
const stages = atom({ plugin: 'pstack-track', key: 'stages' } as const, {}, { shape: 'stages-2' })
const pick = atom({ plugin: 'pstack-track', key: 'pick' } as const, NO_PICK, { shape: 'pick-2' })
const spacingAtom = atom({ plugin: 'pstack-track', key: 'spacing' } as const, 'blank' as Spacing, { shape: 'spacing-1' })
const earlierAtom = atom({ plugin: 'pstack-track', key: 'earlier' } as const, false, { shape: 'earlier-1' })
const workers = atom({ plugin: 'pstack-track', key: 'workers' } as const, [], { shape: 'workers-3' })
const turn = atom({ plugin: 'pstack-track', key: 'turn' } as const, { working: false, since: 0 }, { shape: 'turn-2' })
const now = atom({ plugin: 'pstack-track', key: 'now' } as const, 0)
const auditDir = atom({ plugin: 'pstack-track', key: 'auditDir' } as const, '')

// A hot reload cancels the old module's timers, so the pane's entry points restart it when missing.
let timer: { cancel: () => void } | undefined

const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/
const colsOf = (ch: string) => (WIDE.test(ch) ? 2 : 1)
const cols = (text: string) => [...text].reduce((n, ch) => n + colsOf(ch), 0)
const pad = (text: string, n: number) => text + ' '.repeat(Math.max(0, n - cols(text)))
const NAME_COLS = Math.min(12, Math.max(...Object.values(WORKFLOWS).map(info => cols(info.name))))

function clip(text: string, n: number): string {
  if (cols(text) <= n) return text
  let out = ''
  let used = 0
  for (const ch of text) {
    if (used + colsOf(ch) > n - 1) break
    out += ch
    used += colsOf(ch)
  }
  return `${out}…`
}

const lineText = (line: Part[]) => line.map((part, j) => `${j > 0 ? part.before : ''}${part.text}`).join('')

function wrapParts(parts: Part[], width: number, maxLines = Infinity): Part[][] {
  const lines: Part[][] = []
  for (const part of parts) {
    const line = lines[lines.length - 1]
    if (line !== undefined && cols(lineText([...line, part])) <= width) line.push(part)
    else lines.push([{ ...part, text: clip(part.text, width) }])
  }
  if (lines.length <= maxLines) return lines
  const above = lines.slice(0, maxLines - 1)
  const shownAbove = above.flat().length
  const more = (shown: number): Part => ({ before: parts[shown]!.before, text: `ほか ${parts.length - shown} 件` })
  let last = lines[maxLines - 1]!
  while (last.length > 0 && cols(lineText([...last, more(shownAbove + last.length)])) > width) last = last.slice(0, -1)
  return [...above, [...last, more(shownAbove + last.length)]]
}

// Breaks after a 、。or space in the back two thirds of the line when there is one, so a word is not split in two.
function wrapText(text: string, width: number, maxLines: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const ch of text) {
    if (cols(line) + colsOf(ch) > width) {
      if (lines.length === maxLines - 1) return [...lines, clip(`${line}${ch}…`, width)]
      const chars = [...line]
      const cut = Math.max(...['、', '。', ' '].map(mark => chars.lastIndexOf(mark)))
      const at = cut >= chars.length / 3 ? cut + 1 : chars.length
      lines.push(chars.slice(0, at).join('').trimEnd())
      line = chars.slice(at).join('').trimStart()
    }
    line += ch
  }
  return line === '' ? lines : [...lines, line]
}

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 90
    ? `${s}秒`
    : s < 5400
      ? `${Math.round(s / 60)}分`
      : s < 86400
        ? `${Math.round(s / 3600)}時間`
        : `${Math.round(s / 86400)}日`
}

function hhmm(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function mmdd(ms: number): string {
  const d = new Date(ms)
  return `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`
}

const stepInfo = (workflow: string, i: number): StepInfo =>
  WORKFLOWS[workflow]?.steps?.[i] ?? { short: String(i + 1), what: '' }
const workflowName = (workflow: string) => WORKFLOWS[workflow]?.name ?? workflow
const cursorOf = (track: Track) => track.steps.findIndex(step => step.state === 'current')
const tasksOf = (track: Track) => track.rounds.flatMap(round => round.tasks)
const openOf = (tasks: Task[]) => tasks.filter(task => !task.done)
const waitingOf = (tasks: Task[]) => tasks.filter(task => task.ask && !task.done)
const isActive = (track: Track) =>
  track.cancelled === null && (cursorOf(track) >= 0 || openOf(tasksOf(track)).length > 0)
const stageOf = (track: Track) => `${cursorOf(track) + 1}/${track.steps.length} 段階目`
const stageKey = (track: Track) => `${track.rounds.length}:${cursorOf(track)}`

function focusOf(all: Track[]): Track | undefined {
  return all.filter(isActive).sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
}

function parseTrack(file: string, text: string, mtimeMs: number): Track | undefined {
  const lines = text.split('\n')
  const heading = lines.find(line => line.startsWith('# '))
  if (heading === undefined) return undefined
  const workflow = /\(([A-Za-z -]+) (?:playbook|skill)/.exec(heading)?.[1] ?? '?'
  const title = heading.slice(2).replace(/\s*\([^()]*(?:playbook|skill)[^()]*\)\s*$/, '')
  const bodyAt = lines.findIndex(line => line.startsWith('## '))
  const header = bodyAt < 0 ? lines : lines.slice(0, bodyAt)
  const field = (name: string) => header.find(line => line.startsWith(`${name}:`))?.slice(name.length + 1).trim()
  const startField = field('開始') ?? ''
  const started = Date.parse(startField.replace(' ', 'T'))
  const day = startField.split(' ')[0] ?? ''
  const steps: { checked: boolean; skipped: boolean }[] = []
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
      if (!inTasks && /^\d+\. /.test(body)) steps.push({ checked, skipped: false })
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
    if (!inTasks && last !== undefined && /^ {2}skip:/.test(line)) last.skipped = true
  }
  const firstOpen = steps.findIndex(step => !step.checked)
  const parsed: Step[] = steps.map((step, i) => ({
    state: step.checked ? (step.skipped ? 'skipped' : 'done') : i === firstOpen ? 'current' : 'todo',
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

// The stage's start is only seen when the record changes under a running session; a first sighting gets the
// file's mtime, which is a lower bound on the time spent, so it is flagged as inexact.
function markStages(all: Track[], marks: Record<string, StageMark>, at: number): Record<string, StageMark> {
  const next: Record<string, StageMark> = {}
  for (const track of all.filter(isActive)) {
    const key = stageKey(track)
    const seen = marks[track.file]
    next[track.file] =
      seen === undefined
        ? { key, since: track.mtimeMs, exact: false }
        : seen.key === key
          ? seen
          : { key, since: at, exact: true }
  }
  return next
}

async function refresh($: EngineInterface) {
  // The project root, not the cwd: a shell cd inside .audit moved the cwd and hid every file.
  const dir = `${await $.session.root()}/${AUDIT}`
  await update($, auditDir, () => dir)
  const entries = await $.fs.list(dir).catch(() => [])
  const parsed: Track[] = []
  for (const entry of entries.filter(one => one.kind === 'file' && one.name.endsWith('.todo.md'))) {
    const text = await $.fs.read(`${dir}/${entry.name}`).catch(() => '')
    const track = parseTrack(entry.name, text, entry.mtimeMs)
    if (track !== undefined) parsed.push(track)
  }
  const live: Worker[] = (await $.agent.list())
    .filter(agent => agent.status in WORKER_STATUS)
    .map(agent => ({ description: agent.description, status: agent.status }))
  const at = await $.clock.now()
  await update($, tracks, () => parsed)
  await update($, stages, marks => markStages(parsed, marks, at))
  await update($, workers, () => live)
  await update($, now, () => at)
}

function ensureTimer($: EngineInterface) {
  if (timer === undefined) timer = $.clock.every(TICK_MS, () => void refresh($))
}

async function markTurn($: EngineInterface, working: boolean) {
  const since = await $.clock.now()
  await update($, turn, (): Turn => ({ working, since }))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'track', description: 'pstack がいま何のタスクのどの段階にいるかを図で表示する' })
    return next(e)
  })

  // Not awaited: watching must never delay the turn it watches.
  on('turn.start', async ($, e, next) => {
    if (e.agentId === undefined) void markTurn($, true).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('turn.complete', async ($, e, next) => {
    if (e.agentId === undefined) void markTurn($, false).catch(() => undefined)
    return next(e)
  }).catch(($, e, next) => next(e))

  on('command.run', { command: 'track' }, async $ => {
    ensureTimer($)
    await refresh($)
    // No closeOnEscape: Escape hands the keys back and the pane stays up, so it can be watched while a turn runs.
    await $.ui.open({ id: PANE, title: 'pstack', focus: true, rows: 40, backgroundColor: 'transparent' })
    return { text: 'pstack の作業状況を開きました。' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    ensureTimer($)
    const { Box, Text, Button } = $.ui.resolve(e)
    const all = await read($, tracks)
    const live = await read($, workers)
    const t = await read($, turn)
    const at = await read($, now)
    const looked = await read($, auditDir)
    const marks = await read($, stages)
    const picked = await read($, pick)
    const spacing = await read($, spacingAtom)
    const earlierOpen = await read($, earlierAtom)
    const width = Math.max(40, e.props.bodyColumns)
    const valueCols = width - LABEL_COLS
    const indent = ' '.repeat(LABEL_COLS)
    const rule = <Text dimColor>{'─'.repeat(Math.min(width, 72))}</Text>
    const focus = focusOf(all)
    const timeline = [...all].sort((a, b) => a.startedAt - b.startedAt)
    const today = new Date(at).setHours(0, 0, 0, 0)
    const stamp = (ms: number) => (ms >= today ? hhmm(ms) : `${mmdd(ms)} ${hhmm(ms)}`)
    const inFlow = timeline.filter(track => track.startedAt >= today || isActive(track))
    const earlierCount = timeline.length - inFlow.length
    const flow = earlierOpen ? timeline : inFlow
    const stampCols = Math.max(0, ...flow.map(track => cols(stamp(track.startedAt))))
    const lastEdit = Math.max(0, ...all.map(track => track.mtimeMs))
    const label = (text: string) => <Text dimColor>{pad(`  ${text}`, LABEL_COLS)}</Text>
    const gap = (key: string) =>
      spacing === 'blank' ? (
        <Text key={`gap-${key}`}> </Text>
      ) : spacing === 'dotted' ? (
        <Text key={`gap-${key}`} color="inactive">{`  ${'┈'.repeat(Math.min(width - 4, 70))}`}</Text>
      ) : null

    const wrappedRow = (name: string, parts: Part[], maxLines?: number) =>
      wrapParts(parts, valueCols, maxLines).map((line, k) => (
        <Text>
          {k === 0 ? label(name) : indent}
          {line.map((part, j) => (
            <Text color={part.color} bold={part.bold} dimColor={part.dimColor}>
              {part.text}
              {j < line.length - 1 ? <Text dimColor>{line[j + 1]?.before}</Text> : ''}
            </Text>
          ))}
        </Text>
      ))

    const bar = (done: number, total: number, cells: number) => {
      const filled = total === 0 ? 0 : Math.round((cells * done) / total)
      return (
        <Text>
          <Text color="success">{'■'.repeat(filled)}</Text>
          <Text dimColor>{'□'.repeat(cells - filled)}</Text>
        </Text>
      )
    }

    const statusText = t.working
      ? `⟳ Claude が作業中${t.since ? `  ${ago(at - t.since)}` : ''}`
      : `⏸ あなたの番${t.since ? `  ${ago(at - t.since)}前から` : ''}`
    const status = <Text color={t.working ? 'warning' : 'success'} bold>{statusText}</Text>
    const spacingLabel = `[間隔 ${SPACINGS.find(one => one.id === spacing)?.name ?? ''} ⇄]`
    const statusAlone = cols([TITLE, statusText, spacingLabel, CLOSE].join('  ')) > width

    const current = (track: Track) => {
      const cursor = cursorOf(track)
      const here = cursor >= 0 ? stepInfo(track.workflow, cursor) : undefined
      const after = cursor >= 0 && cursor + 1 < track.steps.length ? stepInfo(track.workflow, cursor + 1) : undefined
      const latest = track.rounds[track.rounds.length - 1]!
      const mine = picked.file === track.file
      const chosen = track.rounds.find(round => mine && round.n === picked.round) ?? latest
      const roundId = (round: Round) => (round === latest ? 'latest' : round.n)
      const chosenTask = mine && picked.open?.round === chosen.n ? picked.open.task : -1
      const waiting = waitingOf(tasksOf(track))
      const mark = marks[track.file]
      const multi = track.rounds.length > 1
      const span = Math.max(1, at - track.startedAt)
      const ganttCols = Math.max(10, valueCols - 14)
      // The times come from a hand-written record and can fall outside start..now, which would draw a bar past its columns.
      const column = (ms: number) =>
        Math.min(ganttCols, Math.max(0, Math.round((ganttCols * (ms - track.startedAt)) / span)))
      const railParts: Part[] = [
        ...(multi ? [{ before: '', text: `第 ${track.rounds.length} 回`, bold: true, color: 'claude' }] : []),
        ...track.steps.map((step, i) => ({
          before: i > 0 ? '─' : '  ',
          text: `${GLYPH[step.state]}${stepInfo(track.workflow, i).short}`,
          color: COLOR[step.state],
          bold: step.state === 'current',
        })),
        { before: '  ', text: cursor >= 0 ? stageOf(track) : 'すべて済み', dimColor: true },
      ]
      const hereParts: Part[] =
        here !== undefined
          ? [
              { before: '', text: `◉ ${here.short}`, color: 'warning', bold: true },
              { before: '  ', text: here.what },
              ...(mark ? [{ before: '   ', text: `この段階 ${ago(at - mark.since)}${mark.exact ? '' : '以上'}`, dimColor: true }] : []),
            ]
          : [{ before: '', text: '✔ 手順はすべて済み', color: 'success' }]
      const nextParts: Part[] =
        waiting.length > 0
          ? [
              { before: '', text: '⏸ あなたの判断待ち', color: 'warning', bold: true },
              { before: '  ', text: clip(waiting[0]?.text ?? '', valueCols - 20) },
            ]
          : after !== undefined
            ? [
                { before: '', text: `○ ${after.short}`, color: 'subtle' },
                { before: '  ', text: after.what, dimColor: true },
              ]
            : [{ before: '', text: '✔ この段階で完了', color: 'success' }]
      const heading = '▶ いまのタスク  '
      const begun = `  ${stamp(track.startedAt)} 開始 · ${ago(at - track.startedAt)}`

      const scopeCols = LABEL_COLS - 2
      const kindCols = 6
      const scope = (name: string, color: string, rows: [string, string][]) =>
        rows
          .filter(([, text]) => text !== '')
          .flatMap(([kind, text], r) =>
            wrapText(text, valueCols - kindCols, 2).map((line, i) => (
              <Text>
                <Text color={color} bold>{pad(r === 0 && i === 0 ? `  ${name}` : '', scopeCols)}</Text>
                <Text color={color}>┃ </Text>
                <Text dimColor>{pad(i === 0 ? kind : '', kindCols)}</Text>
                {line}
              </Text>
            )),
          )
      const goals = [
        ...scope('全体', 'suggestion', [
          ['依頼', track.request],
          ['目的', track.purpose],
        ]),
        ...(multi
          ? scope(`第 ${chosen.n} 回`, 'claude', [
              ['依頼', chosen.request],
              ['目的', chosen.purpose],
            ])
          : []),
      ]

      const roundRow = (round: Round, i: number) => {
        const end = track.rounds[i + 1]?.at ?? at
        const from = column(round.at)
        const to = Math.max(from + 1, column(end))
        const done = round.tasks.filter(task => task.done).length
        const isLast = round === latest
        const isChosen = round === chosen
        return (
          <Button
            key={`round-${round.n}`}
            plain
            onPress={() => update($, pick, (): Pick => ({ file: track.file, round: roundId(round), open: null }))}
          >
            <Text color={isChosen ? 'claude' : undefined} bold={isChosen}>{`  ${isChosen ? '▸' : ' '} ${pad(`第 ${round.n} 回`, 9)}`}</Text>
            <Text>{' '.repeat(from)}</Text>
            <Text color={isLast ? 'warning' : 'success'}>{`${'█'.repeat(Math.max(1, to - from - (isLast ? 1 : 0)))}${isLast ? '▶' : ''}`}</Text>
            <Text>{' '.repeat(Math.max(0, ganttCols - to))}</Text>
            <Text dimColor>{` ${done}/${round.tasks.length}`}</Text>
            <Text color={isLast ? 'warning' : 'success'}>{isLast ? ' ◉' : ' ✔'}</Text>
          </Button>
        )
      }

      const taskRow = (task: Task, i: number) => {
        const open = chosenTask === i
        const glyph = task.done ? '✔' : task.ask ? '⏸' : '□'
        const color = task.done ? 'success' : task.ask ? 'warning' : 'subtle'
        return (
          <Box flexDirection="column">
            <Button
              key={`task-${chosen.n}-${i}`}
              plain
              onPress={() =>
                update($, pick, (): Pick => ({
                  file: track.file,
                  round: roundId(chosen),
                  open: open ? null : { round: chosen.n, task: i },
                }))
              }
            >
              <Text color={color}>{`${indent}${glyph} `}</Text>
              <Text dimColor={task.done}>{clip(task.text, valueCols - 4)}</Text>
              <Text dimColor>{open ? ' ▾' : task.note !== '' ? ' ▸' : ''}</Text>
            </Button>
            {open &&
              wrapText(task.note || 'メモはありません', valueCols - 4, 4).map(line => (
                <Text color="claude">{`${indent}  │ ${line}`}</Text>
              ))}
          </Box>
        )
      }

      return (
        <Box flexDirection="column">
          <Text>
            <Text bold color="suggestion">{heading}</Text>
            <Text bold>{clip(track.title, width - cols(heading) - cols(begun))}</Text>
            <Text dimColor>{begun}</Text>
          </Text>
          {wrappedRow('段階', railParts)}
          {wrappedRow('いま', hereParts)}
          {wrappedRow('次', nextParts)}
          {gap('goal')}
          {goals}
          {track.decisions.length > 0 && gap('decided')}
          {wrappedRow('決めたこと', track.decisions.map(text => ({ before: ' · ', text })), 2)}
          {multi && gap('rounds')}
          {multi && (
            <Text>
              {label('周回')}
              <Text dimColor>{pad(hhmm(track.startedAt), ganttCols - 5)}</Text>
              <Text dimColor>{hhmm(at)}</Text>
            </Text>
          )}
          {multi && track.rounds.map(roundRow)}
          {gap('tasks')}
          <Text>
            {label(multi ? `第 ${chosen.n} 回` : 'やること')}
            {bar(chosen.tasks.filter(task => task.done).length, chosen.tasks.length, BAR)}
            <Text dimColor>{`  ${chosen.tasks.filter(task => task.done).length}/${chosen.tasks.length} 済み`}</Text>
          </Text>
          {chosen.tasks.map(taskRow)}
        </Box>
      )
    }

    const titleCols = Math.max(16, Math.min(44, width - 28 - NAME_COLS))
    const flowRow = (track: Track) => {
      const asks = waitingOf(tasksOf(track)).length
      const [glyph, color, note] =
        track === focus
          ? ['▶', 'suggestion', 'いまここ']
          : track.cancelled !== null
            ? ['✕', 'inactive', '中止']
            : asks > 0
              ? ['⏸', 'warning', `判断待ち ${asks}`]
              : isActive(track)
                ? ['▷', 'subtle', '途中']
                : ['✔', 'success', '']
      // The padding stays outside the struck run, so the strike ends at the title's last character.
      const title = clip(track.title, titleCols)
      return (
        <Text>
          <Text color={color}>{`  ${glyph} `}</Text>
          <Text dimColor>{`${pad(stamp(track.startedAt), stampCols)}  `}</Text>
          <Text bold={track === focus} strikethrough={track.cancelled !== null}>{title}</Text>
          {' '.repeat(titleCols - cols(title))}
          <Text dimColor>{`  ${pad(clip(workflowName(track.workflow), NAME_COLS), NAME_COLS)}  `}</Text>
          <Text color={color}>{note}</Text>
        </Text>
      )
    }

    return (
      <Box flexDirection="column">
        <Box columnGap={2}>
          <Text bold>{TITLE}</Text>
          {!statusAlone && status}
          <Button
            key="spacing"
            plain
            dimColor
            label={spacingLabel}
            onPress={() =>
              update($, spacingAtom, (s): Spacing => {
                const i = SPACINGS.findIndex(one => one.id === s)
                return SPACINGS[(i + 1) % SPACINGS.length]?.id ?? 'blank'
              })
            }
          />
          <Button key="close" plain dimColor label={CLOSE} onPress={() => $.ui.close({ id: PANE })} />
        </Box>
        {statusAlone && status}
        {all.length === 0 && <Text dimColor>{`◇ ${looked || AUDIT} に作業の記録 (*.todo.md) がありません`}</Text>}
        {all.length > 0 && rule}
        {all.length > 0 && (focus ? current(focus) : <Text color="success">✔ 進行中のタスクはありません</Text>)}
        {live.length > 0 && rule}
        {live.length > 0 && <Text bold color="claude">{`⚙ 裏で動いているサブエージェント ${live.length}`}</Text>}
        {live.map(worker => (
          <Text>
            {`  ⚙ ${clip(worker.description, width - 14)}`}
            <Text dimColor>{`  ${WORKER_STATUS[worker.status] ?? worker.status}`}</Text>
          </Text>
        ))}
        {all.length > 0 && rule}
        {all.length > 0 && <Text dimColor>これまでの流れ (開始した順)</Text>}
        {earlierCount > 0 && (
          <Button key="earlier" plain onPress={() => update($, earlierAtom, (open): boolean => !open)}>
            <Text>{`  ${earlierOpen ? '▾' : '▸'} 以前の記録 ${earlierCount} 件`}</Text>
          </Button>
        )}
        {flow.map(flowRow)}
        {rule}
        {LEGEND.flatMap(group => wrapParts(group.map(text => ({ before: '  ', text })), width - LEGEND_COLS)).map((line, i) => (
          <Text dimColor>{`${pad(i === 0 ? '記号' : '', LEGEND_COLS)}${lineText(line)}`}</Text>
        ))}
        {[
          '周回とやることは、矢印キーで選んで Enter か、クリックで開きます。',
          `3 秒ごとに自動で更新します。記録の最終更新は ${lastEdit ? `${ago(at - lastEdit)}前` : 'まだありません'}。`,
          'Esc で入力欄に戻っても、この表示は残ります。',
        ]
          .flatMap(text => wrapText(text, width, 3))
          .map(line => <Text dimColor>{line}</Text>)}
      </Box>
    )
  })
}
