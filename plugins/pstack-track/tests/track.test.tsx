import { expect, mock, test } from 'claude-code/testing'
import type { Engine, Mounted } from 'claude-code/testing'
import type { On } from 'claude-code'

import { ARENA, FEATURE, FEATURE_DONE, FEATURE_STEPS, NOTED, NOW, NO_ROUNDS, REFACTORING, STOPPED_NO_ROUNDS, STOPPED_TWO_ROUNDS, SWARM, THREE_ROUNDS, TWO_ROUNDS, playbook, record } from './fixtures'

const ROOT = '/proj'
const AUDIT = `${ROOT}/.audit`
const SURFACES = ['terminal', 'desktop'] as const
const TICK_MS = 3000
const PANE = {
  plugin: 'pstack-track',
  component: 'Pane',
  requestId: 'pstack-track',
  props: {
    title: 'pstack',
    isFocused: true,
    bodyColumns: 100,
    placement: 'inline',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const LEGEND = [
  '● 済み',
  '⊘ 省いた',
  '◉ いまの段階',
  '○ これから',
  '✔ 完了',
  '▶ いまのタスク',
  '⏸ あなたの判断待ち',
  '▷ 途中',
  '✕ 中止',
  '□ 残りのやること',
  '█ 周回にかかった時間',
  '▸ 押すと開く',
  '▾ 開いている',
]

const cols = (text: string) => [...text].reduce((n, ch) => n + (/[\u3000-\u9fff\uff00-\uffef]/.test(ch) ? 2 : 1), 0)

type Drawn = { type: string; props: Record<string, unknown>; children?: unknown[] }
function unwrappedLines(node: unknown): string[] {
  if (typeof node === 'string') return [node]
  if (node === null || typeof node !== 'object') return []
  const { type, props, children = [] } = node as Drawn
  const kids = children.filter(kid => kid !== null && kid !== false && kid !== undefined && kid !== '')
  const inline = (kid: unknown) => unwrappedLines(kid).join('')
  if (type === 'Box' && props.flexDirection === 'column') return kids.flatMap(unwrappedLines)
  if (type === 'Box') return [kids.map(inline).join(' '.repeat(Number(props.columnGap ?? 0)))]
  if (type === 'Button' && kids.length === 0) return [String(props.label)]
  return [kids.map(inline).join('')]
}

function world(on: On, records: Record<string, string>) {
  const status: (string | undefined)[] = []
  const reads = { audit: 0 }
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.root', () => ({ value: ROOT }))
  on('agent.list', () => ({ value: [] }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('fs.list', (_, e) => {
    if (e.path === AUDIT) reads.audit += 1
    return {
      value:
        e.path === AUDIT
          ? Object.keys(records).map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: NOW, isLink: false }))
          : [],
    }
  })
  on('fs.read', (_, e) => ({ value: records[e.path.slice(`${AUDIT}/`.length)] ?? '' }))
  on('ui.status', (_, e) => {
    status.push(e.text)
    return { value: undefined }
  })
  return { status, reads, clock }
}

async function openTrack($: Engine) {
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await $.command.run({
    command: 'track',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
}

async function workATurn($: Engine) {
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
}

type Ui = Pick<Mounted, 'find' | 'findAll'>

const shown = async (ui: Ui, pattern: RegExp) => (await ui.find({ type: 'Text', text: pattern }))?.text
const keys = async (ui: Ui, prefix: string) =>
  (await ui.findAll({ type: 'Button' })).flatMap(button => (button.key?.startsWith(prefix) ? [button.key] : []))

test('a two-round record shows its title, stage rail, and both requests, on terminal and desktop', async ($, on) => {
  world(on, { 'track.todo.md': TWO_ROUNDS })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /^作業の見える化 \/track の試作$/)).toBeDefined()
    expect(await shown(ui, /段階/)).toBe(
      '  段階        第 2 回  ●範囲─⊘参考─●作成─●比較─◉確認─○決定  5/6 段階目',
    )
    expect(await shown(ui, /全体/)).toBe('  全体      ┃ 依頼  pstack の動きを図で見せる mod を試作する')
    expect(await shown(ui, /┃ 依頼  表示と説明/)).toBe('  第 2 回   ┃ 依頼  表示と説明を増やして分かりやすくする')
    expect(await keys(ui, 'round-')).toEqual(['round-1', 'round-2'])
    expect(await keys(ui, 'task-')).toEqual(['task-2-0', 'task-2-1'])
    await ui.unmount()
  }
})

test('pressing the 第 1 回 row switches the round block and the tasks to round 1, on terminal and desktop', async ($, on) => {
  world(on, { 'track.todo.md': TWO_ROUNDS })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'round-1' })
    expect(await shown(ui, /┃ 依頼  playbook/)).toBe('  第 1 回   ┃ 依頼  playbook トラッカーを試作する')
    expect(await shown(ui, /表示と説明/)).toBeUndefined()
    expect(await keys(ui, 'task-')).toEqual(['task-1-0', 'task-1-1'])
    expect((await ui.find({ key: 'task-1-0' }))?.text).toContain('試作の mod /track を作る')
    await ui.press({ key: 'round-2' })
    await ui.unmount()
  }
})

test('pressing a task with a note opens the note, and pressing it again closes it, on terminal and desktop', async ($, on) => {
  world(on, { 'track.todo.md': TWO_ROUNDS })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'round-1' })
    expect(await shown(ui, /│/)).toBeUndefined()
    await ui.press({ key: 'task-1-1' })
    expect(await shown(ui, /│/)).toContain('│ あなた: 見ても何が何だか分からない')
    await ui.press({ key: 'task-1-1' })
    expect(await shown(ui, /│/)).toBeUndefined()
    await ui.press({ key: 'round-2' })
    await ui.unmount()
  }
})

test('a note opened on the latest round closes when the next round opens, on terminal and desktop', async ($, on) => {
  const records = { 'track.todo.md': NOTED }
  const { clock } = world(on, records)
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'task-2-0' })
    expect(await shown(ui, /│/)).toContain('│ 見出しは「いま」と「次」にした')
    records['track.todo.md'] = THREE_ROUNDS
    await clock.advance(TICK_MS)
    expect(await keys(ui, 'task-')).toEqual(['task-3-0', 'task-3-1', 'task-3-2'])
    expect(await shown(ui, /│/)).toBeUndefined()
    await ui.press({ key: 'round-3' })
    records['track.todo.md'] = NOTED
    await clock.advance(TICK_MS)
    await ui.unmount()
  }
})

test('an empty .audit says there is no record and shows no current task, on terminal and desktop', async ($, on) => {
  world(on, {})
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /がありません/)).toBe('◇ /proj/.audit に作業の記録 (*.todo.md) がありません')
    expect(await shown(ui, /^▶ いまのタスク/)).toBeUndefined()
    await ui.unmount()
  }
})

test('a record with no round sections still shows its stage and tasks, on terminal and desktop', async ($, on) => {
  world(on, { 'picker.todo.md': NO_ROUNDS })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /段階/)).toBe('  段階        ●調査─●見積─◉回答─○推敲  3/4 段階目')
    expect(await shown(ui, /^ {2}いま/)).toMatch(/^ {2}いま +◉ 回答 /)
    expect(await shown(ui, /全体/)).toBe('  全体      ┃ 目的  config で外部モデルを一覧から選べるかを調べる')
    expect(await keys(ui, 'round-')).toEqual([])
    expect(await keys(ui, 'task-')).toEqual(['task-1-0', 'task-1-1'])
    await ui.press({ key: 'task-1-0' })
    expect(await shown(ui, /│/)).toContain('│ 配列はカンマでつないだ文字列で届く')
    await ui.press({ key: 'task-1-0' })
    await ui.unmount()
  }
})

test('a round that opens past midnight starts its time bar after the round before it, on terminal and desktop', async ($, on) => {
  const overnight = TWO_ROUNDS.replace('開始: 2026-10-27 12:02', '開始: 2026-10-26 23:00')
    .replace('### 第 1 回 12:02', '### 第 1 回 23:00')
    .replace('### 第 2 回 12:12', '### 第 2 回 0:00')
  world(on, { 'track.todo.md': overnight })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const barAt = async (key: string) => (await ui.find({ key }))?.text.indexOf('█') ?? -1
    expect(await barAt('round-1')).toBeGreaterThan(0)
    expect(await barAt('round-2')).toBeGreaterThan(await barAt('round-1'))
    await ui.unmount()
  }
})

test('a stopped record with steps and tasks left is not the current task and reads ✕ 中止 with a struck title, on terminal and desktop', async ($, on) => {
  world(on, { 'picker.todo.md': STOPPED_NO_ROUNDS })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /進行中のタスクはありません/)).toBe('✔ 進行中のタスクはありません')
    expect(await shown(ui, /^▶ いまのタスク/)).toBeUndefined()
    expect(await shown(ui, /^ {2}\S 09:44 {2}外部モデル/)).toMatch(/^ {2}✕ 09:44 {2}外部モデルを選択式にできるかの調査 +調査 +中止$/)
    const title = await ui.find({ type: 'Text', text: /^外部モデルを選択式にできるかの調査$/ })
    expect(title?.props.strikethrough).toBe(true)
    await ui.unmount()
  }
})

test('a stopped record with an open Operator task reads 中止, not 判断待ち, and does not take the current task, on terminal and desktop', async ($, on) => {
  world(on, { 'track.todo.md': STOPPED_TWO_ROUNDS, 'picker.todo.md': NO_ROUNDS })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /^▶ いまのタスク/)).toContain('外部モデルを選択式にできるかの調査')
    expect(await shown(ui, /^⏸ あなたの判断待ち/)).toBeUndefined()
    const row = await shown(ui, /^ {2}\S 12:02 {2}作業の見える化/)
    expect(row).toMatch(/ 中止$/)
    expect(row).not.toContain('判断待ち')
    await ui.unmount()
  }
})

test('a record whose start time is still ahead of the clock keeps each time bar inside its row', async ($, on) => {
  const ahead = TWO_ROUNDS.replace('開始: 2026-10-27 12:02', '開始: 2099-01-01 12:02')
  world(on, { 'track.todo.md': ahead })
  await openTrack($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (const key of ['round-1', 'round-2']) {
    expect((await ui.find({ key }))?.text.length).toBeLessThan(PANE.props.bodyColumns)
  }
  await ui.unmount()
})

test('a finished record from before today folds into one row, and a finished record from today stays, on terminal and desktop', async ($, on) => {
  world(on, {
    'old.todo.md': record('昨日の調べもの', '2026-10-26 09:00'),
    'new.todo.md': record('今日の調べもの', '2026-10-27 00:00'),
  })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /以前の記録/)).toBe('  ▸ 以前の記録 1 件')
    expect(await shown(ui, /今日の調べもの/)).toMatch(/^ {2}✔ 00:00 {2}今日の調べもの +調査 *$/)
    expect(await shown(ui, /昨日の調べもの/)).toBeUndefined()
    await ui.unmount()
  }
})

test('pressing the 以前の記録 row opens the earlier records with their dates, and pressing it again folds them, on terminal and desktop', async ($, on) => {
  world(on, {
    'old.todo.md': record('昨日の調べもの', '2026-10-26 09:00'),
    'new.todo.md': record('今日の調べもの', '2026-10-27 00:00'),
  })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'earlier' })
    expect(await shown(ui, /以前の記録/)).toBe('  ▾ 以前の記録 1 件')
    expect(await shown(ui, /昨日の調べもの/)).toMatch(/^ {2}✔ 10\/26 09:00 {2}昨日の調べもの/)
    expect(await shown(ui, /今日の調べもの/)).toMatch(/^ {2}✔ 00:00 {8}今日の調べもの/)
    await ui.press({ key: 'earlier' })
    expect(await shown(ui, /以前の記録/)).toBe('  ▸ 以前の記録 1 件')
    expect(await shown(ui, /昨日の調べもの/)).toBeUndefined()
    await ui.unmount()
  }
})

test('a record from before today with a step left stays in the folded flow with its date, and its いまのタスク line carries the date, on terminal and desktop', async ($, on) => {
  world(on, {
    'open.todo.md': record('昨日からの調べもの', '2026-10-26 09:00', { open: true }),
    'done.todo.md': record('昨日の調べもの', '2026-10-26 08:00'),
    'new.todo.md': record('今日の調べもの', '2026-10-27 00:00'),
  })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /いまのタスク/)).toContain('昨日からの調べもの  10/26 09:00 開始 · ')
    expect(await shown(ui, /以前の記録/)).toBe('  ▸ 以前の記録 1 件')
    expect(await shown(ui, /^ {2}\S .*昨日からの調べもの/)).toMatch(/^ {2}▶ 10\/26 09:00 {2}昨日からの調べもの +調査 +いまここ$/)
    expect(await shown(ui, /^ {2}\S .*今日の調べもの/)).toMatch(/^ {2}✔ 00:00 {8}今日の調べもの/)
    expect(await shown(ui, /^ {2}\S .*昨日の調べもの/)).toBeUndefined()
    await ui.unmount()
  }
})

test('a stopped record from before today folds like a finished one, on terminal and desktop', async ($, on) => {
  world(on, {
    'stopped.todo.md': record('昨日やめた調べもの', '2026-10-26 09:00', { open: true, stopped: true }),
    'new.todo.md': record('今日の調べもの', '2026-10-27 00:00'),
  })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /以前の記録/)).toBe('  ▸ 以前の記録 1 件')
    expect(await shown(ui, /昨日やめた調べもの/)).toBeUndefined()
    await ui.unmount()
  }
})

test('a current task that started two days ago counts its time in days, on terminal and desktop', async ($, on) => {
  world(on, { 'old.todo.md': record('二日前からの調べもの', '2026-10-25 18:00', { open: true }) })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /いまのタスク/)).toMatch(/  10\/25 18:00 開始 · 2日$/)
    await ui.unmount()
  }
})

test('an Arena skill record at phase 3 shows アリーナ, its six stages, and 3/6 段階目, on terminal and desktop', async ($, on) => {
  world(on, { 'arena.todo.md': ARENA })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /段階/)).toBe('  段階        ●枠組み─●並列─◉判定─○選定─○移植─○確認  3/6 段階目')
    expect(await shown(ui, /^ {2}いま/)).toMatch(/^ {2}いま +◉ 判定 /)
    expect(await shown(ui, /^ {2}\S .*表示の案/)).toMatch(/^ {2}▶ 17:30 {2}表示の案を 3 つ比べる +アリーナ +いまここ$/)
    await ui.unmount()
  }
})

test('a Swarm skill record reads 並列作業 in the flow, with no (Swarm skill) on its title, on terminal and desktop', async ($, on) => {
  world(on, { 'swarm.todo.md': SWARM })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /^TODO コメントを数える$/)).toBeDefined()
    expect(await shown(ui, /Swarm skill/)).toBeUndefined()
    expect(await shown(ui, /^ {2}\S .*TODO コメント/)).toMatch(/^ {2}▶ 17:40 {2}TODO コメントを数える +並列作業 +いまここ$/)
    await ui.unmount()
  }
})

test('a Refactoring record at step 3 shows 作り替え and its step-3 label in the rail and the いま row, on terminal and desktop', async ($, on) => {
  world(on, { 'refactor.todo.md': REFACTORING })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /段階/)).toBe('  段階        ●固定─●構造─◉目標─○削除─○移行─○確認─○評価─○整理  3/8 段階目')
    expect(await shown(ui, /^ {2}いま/)).toMatch(/^ {2}いま +◉ 目標 /)
    expect(await shown(ui, /^ {2}\S .*表の読み込み/)).toMatch(/^ {2}▶ 17:50 {2}表の読み込みを分ける +作り替え +いまここ$/)
    await ui.unmount()
  }
})

test('a playbook name that ends in skill, and a heading that goes on after playbook, read in Japanese in the flow, on terminal and desktop', async ($, on) => {
  world(on, {
    'skill.todo.md': playbook(record('pstack 一式を入れる', '2026-10-27 10:00'), 'Authoring or modifying a skill playbook'),
    'dirs.todo.md': playbook(record('ディレクトリを整理する', '2026-10-27 11:00'), 'Investigation playbook, then a scripted move'),
  })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /pstack 一式/)).toMatch(/^ {2}✔ 10:00 {2}pstack 一式を入れる +skill の作成 *$/)
    expect(await shown(ui, /ディレクトリを/)).toMatch(/^ {2}✔ 11:00 {2}ディレクトリを整理する +調査 *$/)
    await ui.unmount()
  }
})

test('a stopped record whose workflow name is long keeps 中止 inside its flow row in a narrow pane, on terminal and desktop', async ($, on) => {
  const long = playbook(record('新しい手順の調べもの', '2026-10-27 09:00', { stopped: true }), 'Dependency upgrade across repositories playbook')
  world(on, { 'long.todo.md': long })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 60 }, surface })
    const row = (await shown(ui, /新しい手順の調べもの/)) ?? ''
    expect(row).toMatch(/^ {2}✕ 09:00 {2}新しい手順の調べもの +Dependency.*… +中止$/)
    expect(cols(row)).toBeLessThanOrEqual(60)
    await ui.unmount()
  }
})

test('in a 53-column pane no line runs past the body, so no stage, legend entry, or the title splits, on terminal and desktop', async ($, on) => {
  const records = { 'feature.todo.md': FEATURE }
  const { clock } = world(on, records)
  await openTrack($)
  await workATurn($)
  await clock.advance(TICK_MS * 40)
  for (const [record, state] of [
    [FEATURE, '5/8 段階目'],
    [FEATURE_DONE, 'すべて済み'],
  ] as const) {
    records['feature.todo.md'] = record
    await clock.advance(TICK_MS)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 53 }, surface })
      const drawn = unwrappedLines(await ui.drawn())
      expect(drawn.filter(line => cols(line) > 53)).toEqual([])
      const screen = drawn.join('\n')
      for (const stage of FEATURE_STEPS) expect(screen).toMatch(new RegExp(`[●⊘◉○]${stage}`))
      for (const entry of LEGEND) expect(screen).toContain(entry)
      expect(screen).toContain(`  ${state}`)
      expect(screen).toContain('pstack の作業状況')
      expect(screen).toContain('⏸ あなたの番  2分前から')
      await ui.unmount()
    }
  }
})

test('the plugin never draws a status line, with /track open, across ticks and a turn', async ($, on) => {
  const { status, clock } = world(on, { 'track.todo.md': TWO_ROUNDS })
  await openTrack($)
  await clock.advance(TICK_MS * 3)
  await workATurn($)
  await clock.advance(TICK_MS)
  expect(status).toEqual([])
})

test('before /track opens, ticks and a turn do not read .audit again, and once it opens each tick reads it', async ($, on) => {
  const { reads, clock } = world(on, { 'track.todo.md': TWO_ROUNDS })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  const atStart = reads.audit
  await clock.advance(TICK_MS * 3)
  await workATurn($)
  await clock.advance(TICK_MS * 3)
  expect(reads.audit).toBe(atStart)
  await openTrack($)
  const opened = reads.audit
  await clock.advance(TICK_MS * 3)
  expect(reads.audit).toBe(opened + 3)
})
