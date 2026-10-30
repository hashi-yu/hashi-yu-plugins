import { expect, mock, test } from 'claude-code/testing'
import type { Engine, Mounted } from 'claude-code/testing'
import type { On, SessionMessage } from 'claude-code'

import { cols } from '../hooks/cells'
import { ARENA, FEATURE, FEATURE_STEPS, NOW, NO_ROUNDS, REFACTORING, STOPPED_NO_ROUNDS, STOPPED_TWO_ROUNDS, SWARM, TWO_ROUNDS, playbook, record } from './fixtures'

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

const MODEL = 'claude-opus-4-1-20250805'
const SPAWN = {
  tool_use_id: 'tu1',
  prompt: 'Read the poteto-mode skill, then fill the table.',
  description: '段階名の表を埋める',
  subagentType: 'pstack:poteto-agent',
  model: 'opus',
  parentModel: MODEL,
  background: true,
  fork: false,
  provider: { plugin: 'engine', tier: 'core' as const },
}
const AGENT_CALL = { tool: 'Agent', description: '段階名の表を埋める', prompt: 'Read the poteto-mode skill, then fill the table.', subagent_type: 'pstack:poteto-agent', model: 'opus', effort: 'xhigh', tool_use_id: 'tu1' } as const

type Drawn = { type: string; props: Record<string, unknown>; children?: unknown[] }
function unwrappedLines(node: unknown): string[] {
  if (typeof node === 'string') return [node]
  if (node === null || typeof node !== 'object') return []
  const inline = (kid: unknown) => unwrappedLines(kid).join('')
  if (Array.isArray(node)) return [node.map(inline).join('')]
  const { type, props = {}, children = [] } = node as Drawn
  const kids = children.filter(kid => kid !== null && kid !== false && kid !== undefined && kid !== '')
  if (type === 'Box' && props.flexDirection === 'column') return kids.flatMap(unwrappedLines)
  return [kids.map(inline).join('')]
}

type Seen = { type: string; props: Record<string, unknown>; text: string; inButton: boolean }
/** Every element of the tree in document order, each with whether a Button encloses it. */
function walk(node: unknown, inButton = false, out: Seen[] = []): Seen[] {
  if (node === null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const kid of node) walk(kid, inButton, out)
    return out
  }
  const { type, props = {}, children = [] } = node as Drawn
  out.push({ type, props, text: unwrappedLines(node).join(''), inButton })
  for (const kid of children) walk(kid, inButton || type === 'Button', out)
  return out
}

type Bash = { stdout: string; stderr: string; interrupted: boolean; backgroundTaskId?: string; gitOperation?: { commit?: { sha: string; kind: 'committed'; branch?: string } } }
type World = { rows?: SessionMessage[]; bash?: (command: string) => Bash }

function world(on: On, records: Record<string, string>, { rows = [], bash }: World = {}) {
  const status: (string | undefined)[] = []
  const reads = { audit: 0 }
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.root', () => ({ value: ROOT }))
  on('session.messages', (_, e) => ({ value: e.agentId === undefined ? rows : { deny: 'not kept' } }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}))
  on('agent.spawn', () => ({ model: MODEL, agentId: 'a1' }))
  on('tool.call', (_, e) => ({
    result:
      e.tool === 'Agent'
        ? { status: 'async_launched', agentId: 'a1', description: e.description, prompt: e.prompt, outputFile: '/o' }
        : e.tool === 'Bash'
          ? (bash?.(e.command) ?? { stdout: '', stderr: '', interrupted: false })
          : {},
    text: '',
  }))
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

async function launchAgent($: Engine) {
  await $.tool.call(AGENT_CALL)
  await $.agent.spawn(SPAWN)
}

type Ui = Pick<Mounted, 'find' | 'findAll' | 'drawn'>

const shown = async (ui: Ui, pattern: RegExp) => (await ui.find({ type: 'Text', text: pattern }))?.text
const screen = async (ui: Ui) => unwrappedLines(await ui.drawn())
const row = async (ui: Ui, pattern: RegExp) => (await screen(ui)).find(line => pattern.test(line))

test('a launched agent shows in 動いている with its chip and model, opens its detail, and moves to 済み when it ends, on terminal and desktop', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE })
  await openTrack($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await launchAgent($)
  await clock.settle()
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await row(ui, /動いている/)).toMatch(/^済み +│動いている ▮ +$/)
    // On a graphical surface the chip and the blank are Texts beside the Button, which holds the label run alone.
    expect((await ui.find({ key: 'agent:a1@board' }))?.text).toBe(surface === 'terminal' ? ' poteto  opus' : 'opus')
    expect((await ui.find({ key: 'agent:a1@desc' }))?.text).toBe(surface === 'terminal' ? ' 段階名の表を埋める' : '段階名の表を埋める')
    expect(await row(ui, / main /)).toMatch(/^ まだない +│ main +$/)
    expect(await row(ui, / poteto /)).toMatch(/^ +│ poteto  opus 段階名の表を埋める +$/)
    await ui.press({ key: 'agent:a1@board' })
    expect(await shown(ui, /^model:/)).toBe('model: opus')
    expect(await row(ui, /^model:/)).toBe(`model: opus (${MODEL}) · effort: xhigh`)
    expect(await row(ui, /^起動したもの/)).toBe('起動したもの: main · 18:00 に起動')
    expect(await row(ui, /^━━ 詳細/)).toBeDefined()
    await ui.press({ key: 'agent:a1@close' })
    expect(await row(ui, /^━━ 詳細/)).toBeUndefined()
    await ui.unmount()
  }
  await $.turn.complete({ agentId: 'a1', answer: '表を埋めた', durationMs: 12_000, isAborted: false, turnId: 't2', reason: 'answer' })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await row(ui, /^済み/)).toMatch(/^済み ▮ +│動いている +$/)
  expect(await row(ui, / poteto /)).toMatch(/^ poteto  opus 段階名の表を埋める +│ main +$/)
  const desc = await ui.find({ type: 'Text', text: /段階名の表を埋める/ })
  expect(desc?.props.dimColor).toBe(true)
  await ui.press({ key: 'agent:a1@board' })
  expect(await row(ui, /^poteto {2}済み/)).toBe('poteto  済み 12 秒')
  expect(await row(ui, /^報告 /)).toBe('報告 表を埋めた')
  await ui.unmount()
})

test('a mounted pane redraws on its own when an agent starts and when it ends, without waiting for the .audit tick', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE })
  await openTrack($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await row(ui, / poteto /)).toBeUndefined()
  await $.turn.start({ text: 'go', turnId: 't1' })
  await launchAgent($)
  await clock.settle()
  expect(await row(ui, / poteto /)).toMatch(/│ poteto  opus 段階名の表を埋める +$/)
  await $.turn.complete({ agentId: 'a1', answer: '済み', durationMs: 5_000, isAborted: false, turnId: 't2', reason: 'answer' })
  await clock.settle()
  expect(await row(ui, / poteto /)).toMatch(/^ poteto  opus 段階名の表を埋める +│ main +$/)
  await ui.unmount()
})

test('a seat launched through Bash hangs beside main as ◇1, and a Stop snapshot that no longer lists it marks the seat done', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE }, { bash: () => ({ stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg-1' }) })
  await openTrack($)
  await $.tool.call({ tool: 'Bash', command: 'python3 /p/seat_runner.py write opencode:prov/model-x /w /w/p1.txt high', run_in_background: true, tool_use_id: 's1' })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await row(ui, / main /)).toMatch(/^ main  ◇1 +│ なし +$/)
  expect((await ui.find({ type: 'Text', text: /^◇1$/ }))?.props.backgroundColor).toBe('permission')
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [] })
  await clock.settle()
  expect((await ui.find({ type: 'Text', text: /^◇1$/ }))?.props.backgroundColor).toBe('inactive')
  await ui.press({ key: 'seats:main@board' })
  expect(await row(ui, /^外部席/)).toBe('外部席 1 席  起動したもの: main')
  expect(await row(ui, /^◇ /)).toMatch(/^◇ 済み .*· write · opencode:prov\/model-x$/)
  await ui.unmount()
})

test('pressing a step name opens that step under 詳細 and marks its segment, and pressing the segment (on desktop, the name again) closes it', async ($, on) => {
  world(on, { 'f.todo.md': FEATURE })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ key: 'step:5@name' }))?.text).toBe('確認')
    await ui.press({ key: 'step:5@name' })
    expect(await row(ui, /^5 確認/)).toBe('5 確認  実際の画面で動きを確かめる')
    expect(await row(ui, /^5\. Verify/)).toBe('5. Verify on the real surface.')
    const underlined = (await ui.findAll({ type: 'Text' })).filter(one => one.props.underline === true).map(one => one.text)
    expect(underlined).toEqual([expect.stringMatching(/^█+$/), '確認'])
    // A segment is a coloured Text on a graphical surface, so only the terminal has a Button for it.
    expect((await ui.find({ key: 'step:5@bar' })) !== undefined).toBe(surface === 'terminal')
    await ui.press({ key: surface === 'terminal' ? 'step:5@bar' : 'step:5@name' })
    expect(await row(ui, /^━━ 詳細/)).toBeUndefined()
    await ui.unmount()
  }
})

test('a Bash result whose gitOperation holds a commit counts ◆1 in 済み, and the count opens the commit with its subject', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE }, {
    bash: command =>
      command.startsWith('git commit')
        ? { stdout: '[main 1a2b3c4] 表を足す\n 1 file changed', stderr: '', interrupted: false, gitOperation: { commit: { sha: '1a2b3c4d5e6f', kind: 'committed', branch: 'main' } } }
        : { stdout: 'On branch main', stderr: '', interrupted: false },
  })
  await openTrack($)
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "表を足す"', tool_use_id: 'b1' })
  await $.tool.call({ tool: 'Bash', command: 'git status', tool_use_id: 'b2' })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await row(ui, /^ ◆/)).toMatch(/^ ◆1 +│ +$/)
  expect((await ui.find({ key: 'changes@count' }))?.text).toBe('◆1 ')
  await ui.press({ key: 'changes@count' })
  expect(await row(ui, /commit 1a2b3c4/)).toBe('18:00 commit 1a2b3c4 main 表を足す')
  await ui.unmount()
})

test('the loud ⏸ あなたの番 shows while nobody works, and goes quiet while main or an agent works, on terminal and desktop', async ($, on) => {
  const { clock } = world(on, { 't.todo.md': TWO_ROUNDS })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await screen(ui))[0]).toMatch(/^ ⏸ あなたの番 {2}作業の見える化/)
    const mark = await ui.find({ type: 'Text', text: /^⏸ $/ })
    expect(mark?.props.backgroundColor).toBe('warning')
    await ui.unmount()
  }
  await $.turn.start({ text: 'go', turnId: 't1' })
  await launchAgent($)
  await clock.settle()
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await screen(ui))[0]).toMatch(/^▶ 作業の見える化/)
  expect((await ui.find({ type: 'Text', text: /^⏸ $/ }))?.props.backgroundColor).toBeUndefined()
  await ui.unmount()
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' })
  await clock.settle()
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await screen(ui))[0]).toMatch(/^▶ 作業の見える化/)
  expect(await row(ui, / main /)).toMatch(/^ main +│ poteto /)
  await ui.unmount()
})

test('an agent launched before /track opens is on the board when it opens, while .audit is read only from then on', async ($, on) => {
  const { reads, clock } = world(on, { 'f.todo.md': FEATURE })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await launchAgent($)
  await $.turn.complete({ agentId: 'a1', answer: '済み', durationMs: 5_000, isAborted: false, turnId: 't2', reason: 'answer' })
  await clock.advance(TICK_MS * 2)
  expect(reads.audit).toBe(0)
  await openTrack($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await row(ui, / poteto /)).toMatch(/^ poteto  opus 段階名の表を埋める/)
  await ui.unmount()
  expect(reads.audit).toBeGreaterThan(0)
})

test('after claude --continue the transcript\'s agents sit in 済み marked 復元 with no times, on terminal and desktop', async ($, on) => {
  const rows: SessionMessage[] = [
    {
      role: 'assistant',
      text: '',
      toolUses: [
        { tool_use_id: 'tu0', tool: 'Agent', input: { description: '前の仕事', prompt: 'p', subagent_type: 'pstack:poteto-agent', model: 'opus', effort: 'high' }, agentId: 'r1', result: { status: 'completed', agentId: 'r1', agentType: 'pstack:poteto-agent', resolvedModel: MODEL, content: [{ type: 'text', text: '前のセッションで終えた' }], totalDurationMs: 90_000 } },
        { tool_use_id: 'b0', tool: 'Bash', input: { command: 'git commit -m "前の commit"' }, result: { stdout: '[main 9f8e7d6] 前の commit', stderr: '', interrupted: false, gitOperation: { commit: { sha: '9f8e7d6c', kind: 'committed' } } } },
      ],
    },
  ]
  const { clock } = world(on, { 'f.todo.md': FEATURE }, { rows })
  await openTrack($)
  await clock.settle()
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await row(ui, /^済み/)).toMatch(/^済み ▮ 復元 +│動いている +$/)
    expect(await row(ui, / main /)).toMatch(/^ main +│ なし +$/)
    expect(await row(ui, / poteto /)).toMatch(/^ poteto  opus 前の仕事 +│ +$/)
    expect(await row(ui, /^ ◆/)).toMatch(/^ ◆1 +│/)
    await ui.press({ key: 'agent:r1@board' })
    expect(await row(ui, /^起動したもの/)).toBe('起動したもの: main · 時刻 不明')
    expect(await row(ui, /^model:/)).toBe(`model: opus (${MODEL}) · effort: high`)
    expect(await row(ui, /^poteto {2}済み/)).toBe('poteto  済み 2 分')
    await ui.press({ key: 'rebuilt@head' })
    expect(await row(ui, /^復元/)).toBe('復元  claude --continue のあと、transcript から組み立て直した')
    await ui.press({ key: 'rebuilt@close' })
    await ui.unmount()
  }
})

test('a stopped record alone is shown struck with ✕ on its open tasks, and beside an active one it moves to ほかのタスク, on terminal and desktop', async ($, on) => {
  world(on, { 'picker.todo.md': STOPPED_NO_ROUNDS })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await screen(ui))[0]).toBe(' ⏸ あなたの番  ✕ 外部モデルを選択式にできるかの調査')
    expect((await ui.find({ type: 'Text', text: /^外部モデルを選択式にできるかの調査$/ }))?.props.strikethrough).toBe(true)
    expect(await row(ui, /各クライアント/)).toBe(' ✕ 各クライアントのモデル一覧を数える')
    await ui.unmount()
  }
})

test('with an active record beside a stopped one, the active one is drawn and the stopped one reads 中止 in ほかのタスク', async ($, on) => {
  world(on, { 'track.todo.md': STOPPED_TWO_ROUNDS, 'picker.todo.md': NO_ROUNDS })
  await openTrack($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await screen(ui))[0]).toBe(' ⏸ あなたの番  外部モデルを選択式にできるかの調査')
  expect(await row(ui, /^▸ ほかのタスク/)).toMatch(/^▸ ほかのタスク 1 \(中止 1\)  ▸ 決めたこと 0  ▸ 記号 +\[閉じる\]$/)
  await ui.press({ key: 'history@foot' })
  expect(await row(ui, /作業の見える化/)).toBe('✕ 12:02 作業の見える化 /track の試作 中止')
  await ui.unmount()
})

test('an empty .audit says there is no record and still draws the board, on terminal and desktop', async ($, on) => {
  world(on, {})
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /がありません/)).toBe('◇ /proj/.audit に作業の記録 (*.todo.md) がありません')
    expect(await row(ui, / main /)).toMatch(/^ main +│ なし +$/)
    await ui.unmount()
  }
})

test('skill records draw their phases as step names under the bar, and the task detail names the playbook in Japanese, on terminal and desktop', async ($, on) => {
  const records: Record<string, string> = { 'arena.todo.md': ARENA }
  const { clock } = world(on, records)
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await row(ui, /^Arena /)).toMatch(/^Arena  (█+ ){3}(░+ ?){3}$/)
    expect((await screen(ui))[2]?.replace(/\s+/g, ' ').trim()).toBe('枠組み 並列 判定 選定 移植 確認')
    expect(await shown(ui, /Arena skill/)).toBeUndefined()
    await ui.press({ key: 'task@title' })
    expect(await row(ui, /呼び名/)).toBe('Arena  /track の呼び名 アリーナ')
    await ui.press({ key: 'task@close' })
    await ui.unmount()
  }
  delete records['arena.todo.md']
  records['r.todo.md'] = REFACTORING
  records['s.todo.md'] = SWARM
  records['k.todo.md'] = playbook(record('pstack 一式を入れる', '2026-10-27 10:00'), 'Authoring or modifying a skill playbook')
  await clock.advance(TICK_MS)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await screen(ui))[0]).toBe(' ⏸ あなたの番  表の読み込みを分ける')
  expect((await screen(ui))[2]?.replace(/\s+/g, ' ').trim()).toBe('固定 構造 目標 削除 移行 確認 評価 整理')
  await ui.press({ key: 'history@foot' })
  expect(await row(ui, /TODO コメント/)).toBe('▷ 17:40 TODO コメントを数える 並列作業')
  expect(await row(ui, /pstack 一式/)).toBe('✓ 10:00 pstack 一式を入れる skill の作成')
  await ui.unmount()
})

test('in a 53-column pane no drawn line runs past the body and every step name is under the bar, on terminal and desktop', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE })
  await openTrack($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await launchAgent($)
  await clock.settle()
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 53 }, surface })
    const lines = await screen(ui)
    expect(lines.filter(line => cols(line) > 53)).toEqual([])
    expect(lines[2]?.replace(/\s+/g, ' ').trim()).toBe(FEATURE_STEPS.join(' '))
    expect(lines[0]).toBe('▶ 細い幅のペインでレールや凡例が途中で折り返す')
    expect(lines.some(line => / poteto  opus /.test(line))).toBe(true)
    for (const line of lines.filter(line => line.includes('│'))) expect(cols(line.slice(0, line.indexOf('│')))).toBe(26)
    await ui.unmount()
  }
})

test('on desktop the board is a grid of zero-gap rows of fixed-width mono cells, colour sits outside every Button, and names, chips and the footer still press', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE })
  await openTrack($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await launchAgent($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const tree = (await ui.drawn()) as unknown as Drawn
  const rows = (tree.children ?? []) as Drawn[]
  expect(rows.length).toBeGreaterThan(8)
  const sum = (ns: number[]) => ns.reduce((a, b) => a + b, 0)
  for (const line of rows) {
    expect(line.props.gap).toBe(0)
    const cells = (line.children ?? []) as Drawn[]
    const widths = cells.map(cell => {
      expect(cell.type).toBe('Box')
      expect(cell.props.width).toBe(cols(unwrappedLines(cell).join('')))
      expect(cell.props.width).toBeGreaterThan(0)
      return cell.props.width as number
    })
    const text = unwrappedLines(line).join('')
    expect(sum(widths)).toBe(cols(text))
    expect(sum(widths)).toBeLessThanOrEqual(100)
    if (text.includes('│')) expect(sum(widths)).toBe(100)
  }
  const seen = walk(tree)
  const texts = seen.filter(one => one.type === 'Text')
  expect(texts.length).toBeGreaterThan(40)
  for (const one of texts) {
    expect(one.props.mono).toBe(true)
    expect(one.props.wrap).toBe('truncate-end')
    if (one.inButton) {
      expect(one.props.color).toBeUndefined()
      expect(one.props.backgroundColor).toBeUndefined()
    }
  }
  const coloured = texts.filter(one => one.props.color !== undefined || one.props.backgroundColor !== undefined)
  expect(coloured.length).toBeGreaterThan(8)
  expect(coloured.filter(one => one.inButton)).toEqual([])
  const segments = texts.filter(one => /^[█░▒⊘]+$/.test(one.text))
  expect(segments.map(one => [one.inButton, one.props.color])).toEqual([
    [false, 'success'], [false, 'inactive'], [false, 'success'], [false, 'success'], [false, undefined], [false, 'subtle'], [false, 'subtle'], [false, 'subtle'],
  ])
  expect(await ui.find({ key: 'step:1@bar' })).toBeUndefined()
  for (let i = 1; i <= FEATURE_STEPS.length; i++) expect((await ui.find({ key: `step:${i}@name` }))?.text).toBe(FEATURE_STEPS[i - 1])
  const chip = texts.find(one => one.text === ' poteto ')
  expect(chip?.inButton).toBe(false)
  expect(chip?.props.backgroundColor).toBe('suggestion')
  expect((await ui.find({ key: 'agent:a1@board' }))?.text).toBe('opus')
  // A chip that is a group by itself keeps its background on the Box around its Button.
  expect(seen.find(one => one.type === 'Box' && one.text === ' main ')?.props.backgroundColor).toBe('claude')
  expect((await ui.find({ key: 'activity@board' }))?.text).toBe(' main ')
  expect((await ui.find({ key: 'close@foot' }))?.text).toBe('[閉じる]')
  await ui.press({ key: 'step:5@name' })
  expect(await row(ui, /^5 確認/)).toBe('5 確認  実際の画面で動きを確かめる')
  await ui.press({ key: 'activity@board' })
  expect(await row(ui, /^実施歴/)).toMatch(/^実施歴 {2}main の呼び出し/)
  await ui.unmount()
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
