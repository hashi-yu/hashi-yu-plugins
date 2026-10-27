import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Pick, Round, Spacing, StageMark, Step, StepState, Task, Track, Turn, Worker } from '../types'

const PANE = 'pstack-track'
const AUDIT = '.audit'
const TICK_MS = 3000
const STATUS_COLS = 90
const LABEL_COLS = 14
const BAR = 20
const DAY_MS = 24 * 60 * 60 * 1000

type StepInfo = { short: string; what: string }
type WorkflowInfo = { name: string; summary: string; steps?: readonly StepInfo[] }

const WORKFLOWS: Record<string, WorkflowInfo> = {
  Feature: {
    name: '機能追加',
    summary: '新しい機能を作って組み込む',
    steps: [
      { short: '調査', what: '関係する仕組みを調べる' },
      { short: '設計', what: '型や構造を先に決める' },
      { short: '段取り', what: '並行できる作業を見積もる' },
      { short: '委任', what: 'サブエージェントに実装させる' },
      { short: '確認', what: '実際の画面で動きを確かめる' },
      { short: '整理', what: 'コミットを小さく並べる' },
      { short: '検証', what: '必要なら複数のモデルで攻める' },
      { short: '公開', what: 'PR を開く、または push する' },
    ],
  },
  Prototype: {
    name: '試作',
    summary: '使い捨てで作って、方針を決める',
    steps: [
      { short: '範囲', what: '試作で何を決めるかを絞る' },
      { short: '参考', what: '先行例を集める' },
      { short: '作成', what: '使い捨ての試作を作る' },
      { short: '比較', what: '案を切り替えて比べる' },
      { short: '確認', what: '実際の画面で確かめる' },
      { short: '決定', what: '結果を見せて、進め方を決める' },
    ],
  },
  Investigation: {
    name: '調査',
    summary: '調べて答える。コードは変えない',
    steps: [
      { short: '調査', what: '仕組みを調べる' },
      { short: '見積', what: '手分けが要るかを見積もる' },
      { short: '回答', what: '根拠付きで答えをまとめる' },
      { short: '推敲', what: '文章を読みやすく直す' },
    ],
  },
  'Bug fix': {
    name: '不具合修正',
    summary: '不具合を再現して直す',
    steps: [
      { short: '再現', what: '不具合を同じ画面で再現する' },
      { short: '原因', what: '最初に壊れた場所を突き止める' },
      { short: '修正', what: '原因の場所を直す' },
      { short: '確認', what: '直ったことを確かめる' },
      { short: '整理', what: 'コミットを並べる' },
      { short: '公開', what: 'PR を開く、または push する' },
    ],
  },
  Refactoring: { name: '作り替え', summary: '動きを変えずに作りを整える' },
  'Perf issue': { name: '性能改善', summary: '遅さを測って直す' },
  Hillclimb: { name: '指標改善', summary: '1 つの指標を測りながら上げていく' },
  'Autonomous run': { name: '自走', summary: '終わるまで止まらずに進める' },
  Babysit: { name: 'PR の見守り', summary: 'PR をマージできる状態まで運ぶ' },
  Shipping: { name: '出荷', summary: '確かめた変更を順に取り込む' },
  Arena: {
    name: 'アリーナ',
    summary: '同じ課題を複数の席に作らせ、いちばん良い案に良い部分を移す',
    steps: [
      { short: '枠組み', what: '課題と採点の基準を決める' },
      { short: '並列', what: '複数の席に同時に作らせる' },
      { short: '判定', what: '別のモデルが候補を採点する' },
      { short: '選定', what: '土台にする候補を選ぶ' },
      { short: '移植', what: 'ほかの候補の良い部分を移す' },
      { short: '確認', what: 'できたものを確かめる' },
    ],
  },
  Architect: {
    name: '設計',
    summary: '型と構造を先に描き、実装をそれに合わせる',
    steps: [
      { short: '調査', what: '関係する仕組みを調べる' },
      { short: '素描', what: '型と構造の案を複数描く' },
      { short: '合意', what: '必要なら案を見せて合意する' },
      { short: '実装', what: '案に合わせて中身を書く' },
      { short: '破棄', what: '案が合わなければ捨てて描き直す' },
    ],
  },
  Swarm: {
    name: '並列作業',
    summary: '多くの作業者に分けて同時に進め、1 つの報告にまとめる',
    steps: [
      { short: '枠組み', what: '分け方と担当を決める' },
      { short: '並列', what: '作業者に同時に進めさせる' },
      { short: '集約', what: '結果を集めて突き合わせる' },
      { short: '報告', what: '1 つの報告にまとめる' },
    ],
  },
}

const GLYPH: Record<StepState, string> = { done: '●', skipped: '⊘', current: '◉', todo: '○' }
const COLOR: Record<StepState, string> = { done: 'success', skipped: 'inactive', current: 'warning', todo: 'subtle' }
const WORKER_STATUS: Record<string, string> = { running: '実行中', pending: '準備中', waiting: '待機中' }
const NO_PICK: Pick = { file: '', round: 'latest', open: null }
const SPACINGS: readonly { id: Spacing; name: string }[] = [
  { id: 'blank', name: '空行' },
  { id: 'dotted', name: '点線' },
  { id: 'none', name: '詰める' },
]

const tracks = atom({ plugin: 'pstack-track', key: 'tracks' } as const, [], { shape: 'tracks-8' })
const stages = atom({ plugin: 'pstack-track', key: 'stages' } as const, {}, { shape: 'stages-2' })
const pick = atom({ plugin: 'pstack-track', key: 'pick' } as const, NO_PICK, { shape: 'pick-2' })
const spacingAtom = atom({ plugin: 'pstack-track', key: 'spacing' } as const, 'blank' as Spacing, { shape: 'spacing-1' })
const earlierAtom = atom({ plugin: 'pstack-track', key: 'earlier' } as const, false, { shape: 'earlier-1' })
const workers = atom({ plugin: 'pstack-track', key: 'workers' } as const, [], { shape: 'workers-3' })
const turn = atom({ plugin: 'pstack-track', key: 'turn' } as const, { working: false, since: 0 }, { shape: 'turn-2' })
const now = atom({ plugin: 'pstack-track', key: 'now' } as const, 0)
const auditDir = atom({ plugin: 'pstack-track', key: 'auditDir' } as const, '')

// A hot reload cancels the old module's timers, so every entry point restarts it when missing.
let timer: { cancel: () => void } | undefined

const WIDE = /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦]/
const colsOf = (ch: string) => (WIDE.test(ch) ? 2 : 1)
const cols = (text: string) => [...text].reduce((n, ch) => n + colsOf(ch), 0)
const pad = (text: string, n: number) => text + ' '.repeat(Math.max(0, n - cols(text)))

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

function wrap(items: string[], sep: string, width: number, maxLines: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const [i, item] of items.entries()) {
    const joined = line === '' ? item : `${line}${sep}${item}`
    if (line !== '' && cols(joined) > width) {
      if (lines.length === maxLines - 1) return [...lines, clip(`${line}${sep}ほか ${items.length - i} 件`, width)]
      lines.push(line)
      line = item
    } else line = joined
  }
  return line === '' ? lines : [...lines, clip(line, width)]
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
const roundOf = (track: Track) => (track.rounds.length > 1 ? `第 ${track.rounds.length} 回 ` : '')
const stageKey = (track: Track) => `${track.rounds.length}:${cursorOf(track)}`

function focusOf(all: Track[]): Track | undefined {
  return all.filter(isActive).sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
}

function parseTrack(file: string, text: string, mtimeMs: number): Track | undefined {
  const lines = text.split('\n')
  const heading = lines.find(line => line.startsWith('# '))
  if (heading === undefined) return undefined
  const workflow = /\(([A-Za-z -]+?) (?:playbook|skill)/.exec(heading)?.[1] ?? '?'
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

function statusText(all: Track[], t: Turn): string | undefined {
  if (all.length === 0) return undefined
  const focus = focusOf(all)
  const waitingHere = focus ? waitingOf(tasksOf(focus)).length : 0
  const state = t.working ? '⟳ 作業中' : waitingHere > 0 ? `⏸ あなたの判断待ち ${waitingHere}` : '⏸ あなたの番'
  if (focus === undefined) return `pstack ✔ 進行中のタスクはありません · ${state}`
  const cursor = cursorOf(focus)
  const stage = cursor >= 0 ? `${roundOf(focus)}${stageOf(focus)} ${stepInfo(focus.workflow, cursor).short}` : '手順は完了'
  const others = all
    .filter(track => track !== focus && isActive(track))
    .reduce((n, track) => n + waitingOf(tasksOf(track)).length, 0)
  const rest = others > 0 ? ` (ほかに ${others})` : ''
  return clip(`▶ ${focus.title} · ${workflowName(focus.workflow)} ${stage} · ${state}${rest}`, STATUS_COLS)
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
  $.ui.status(statusText(parsed, await read($, turn)))
}

function ensureTimer($: EngineInterface) {
  if (timer === undefined) timer = $.clock.every(TICK_MS, () => void refresh($))
}

async function markTurn($: EngineInterface, working: boolean) {
  const since = await $.clock.now()
  await update($, turn, (): Turn => ({ working, since }))
  ensureTimer($)
  await refresh($)
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'track', description: 'pstack がいま何のタスクのどの段階にいるかを図で表示する' })
    ensureTimer($)
    void refresh($).catch(() => undefined)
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

    const rail = (track: Track) =>
      track.steps.map((step, i) => (
        <Text color={COLOR[step.state]} bold={step.state === 'current'}>
          {`${GLYPH[step.state]}${stepInfo(track.workflow, i).short}`}
          {i < track.steps.length - 1 ? <Text dimColor>─</Text> : ''}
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

    const status = t.working ? (
      <Text color="warning" bold>{`⟳ Claude が作業中${t.since ? `  ${ago(at - t.since)}` : ''}`}</Text>
    ) : (
      <Text color="success" bold>{`⏸ あなたの番${t.since ? `  ${ago(at - t.since)}前から` : ''}`}</Text>
    )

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
      const nextRow =
        waiting.length > 0 ? (
          <Text>
            <Text color="warning" bold>⏸ あなたの判断待ち</Text>
            {`  ${clip(waiting[0]?.text ?? '', valueCols - 20)}`}
          </Text>
        ) : after !== undefined ? (
          <Text>
            <Text color="subtle">{`○ ${after.short}`}</Text>
            <Text dimColor>{`  ${after.what}`}</Text>
          </Text>
        ) : (
          <Text color="success">✔ この段階で完了</Text>
        )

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
            <Text bold color="suggestion">{'▶ いまのタスク  '}</Text>
            <Text bold>{clip(track.title, width - 34)}</Text>
            <Text dimColor>{`  ${stamp(track.startedAt)} 開始 · ${ago(at - track.startedAt)}`}</Text>
          </Text>
          <Text>
            {label('段階')}
            {multi && <Text bold color="claude">{`第 ${track.rounds.length} 回  `}</Text>}
            {rail(track)}
            <Text dimColor>{cursor >= 0 ? `  ${stageOf(track)}` : '  すべて済み'}</Text>
          </Text>
          <Text>
            {label('いま')}
            {here !== undefined ? (
              <Text>
                <Text color="warning" bold>{`◉ ${here.short}`}</Text>
                {`  ${here.what}`}
                <Text dimColor>{mark ? `   この段階 ${ago(at - mark.since)}${mark.exact ? '' : '以上'}` : ''}</Text>
              </Text>
            ) : (
              <Text color="success">✔ 手順はすべて済み</Text>
            )}
          </Text>
          <Text>
            {label('次')}
            {nextRow}
          </Text>
          {gap('goal')}
          {goals}
          {track.decisions.length > 0 && gap('decided')}
          {wrap(track.decisions, ' · ', valueCols, 2).map((line, i) => (
            <Text>
              {i === 0 ? label('決めたこと') : indent}
              {line}
            </Text>
          ))}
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

    const titleCols = Math.max(16, Math.min(44, width - 36))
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
          <Text dimColor>{`  ${pad(workflowName(track.workflow), 8)}  `}</Text>
          <Text color={color}>{note}</Text>
        </Text>
      )
    }

    return (
      <Box flexDirection="column">
        <Box columnGap={2}>
          <Text bold>pstack の作業状況</Text>
          {status}
          <Button
            key="spacing"
            plain
            dimColor
            label={`[間隔 ${SPACINGS.find(one => one.id === spacing)?.name ?? ''} ⇄]`}
            onPress={() =>
              update($, spacingAtom, (s): Spacing => {
                const i = SPACINGS.findIndex(one => one.id === s)
                return SPACINGS[(i + 1) % SPACINGS.length]?.id ?? 'blank'
              })
            }
          />
          <Button key="close" plain dimColor label="[閉じる]" onPress={() => $.ui.close({ id: PANE })} />
        </Box>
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
        <Text dimColor>記号  ● 済み  ⊘ 省いた  ◉ いまの段階  ○ これから</Text>
        <Text dimColor>      ✔ 完了  ▶ いまのタスク  ⏸ あなたの判断待ち  ▷ 途中  ✕ 中止  □ 残りのやること</Text>
        <Text dimColor>      █ 周回にかかった時間  ▸ 押すと開く  ▾ 開いている</Text>
        <Text dimColor>周回とやることは、矢印キーで選んで Enter か、クリックで開きます。</Text>
        <Text dimColor>{`3 秒ごとに自動で更新します。記録の最終更新は ${lastEdit ? `${ago(at - lastEdit)}前` : 'まだありません'}。`}</Text>
        <Text dimColor>Esc で入力欄に戻っても、この表示は残ります。</Text>
      </Box>
    )
  })
}
