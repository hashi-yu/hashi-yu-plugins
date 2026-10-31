import { expect, mock, test } from 'claude-code/testing'
import type { Engine, Mounted } from 'claude-code/testing'
import type { On, SessionMessage, ToolCallResult } from 'claude-code'

import { NESTED_LIMIT } from '../hooks/activity'
import { CSS, est } from '../hooks/art'
import { LEGEND } from '../hooks/board'
import { cols } from '../hooks/cells'
import { ARENA, FEATURE, FEATURE_STEPS, NOW, NO_ROUNDS, REFACTORING, STOPPED_NO_ROUNDS, STOPPED_TWO_ROUNDS, SWARM, THEIRS, TWO_ROUNDS, playbook, record } from './fixtures'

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
const isAbsolute = (node: unknown) => typeof node === 'object' && node !== null && (node as Drawn).props?.position === 'absolute'
const isImage = (node: unknown) => (node as Drawn | null)?.type === 'Svg'
/** An absolute kid laid over an image before it: the words over a shape, or a press target over it. */
const overlayOf = (kids: unknown[]) => kids.find((kid, i) => isAbsolute(kid) && kids.slice(0, i).some(isImage))
/** The lines a tree reads as. An image reads as its alt, the words it stands for. A shape with words laid over it
 *  reads as those words, and one with a Button of blank braille cells laid over it (its words are in the image) reads
 *  as the shape. A column Box stacks its kids' lines; anything else sets its kids side by side and joins their i-th
 *  lines, so a row of column Boxes (a table) reads row by row. A kid with no line adds '' to each. */
function unwrappedLines(node: unknown): string[] {
  if (typeof node === 'string') return [node.replaceAll('\u2800', '')]
  if (node === null || typeof node !== 'object') return []
  const { type, props = {}, children = [] } = (Array.isArray(node) ? { type: 'Array', children: node } : node) as Drawn
  if (type === 'Svg') return [String(props.alt)]
  const kids = children.flat(Infinity).filter(kid => kid !== null && kid !== false && kid !== undefined && kid !== '')
  const top = overlayOf(kids)
  if (top !== undefined) {
    const words = unwrappedLines(top)
    return words.join('') === '' ? unwrappedLines(kids.filter(kid => kid !== top)) : words
  }
  if (type === 'Box' && props.flexDirection === 'column') return kids.flatMap(unwrappedLines)
  const parts = kids.map(unwrappedLines)
  return Array.from({ length: Math.max(1, ...parts.map(part => part.length)) }, (_, i) => parts.map(part => part[i] ?? '').join(''))
}

type Seen = { type: string; props: Record<string, unknown>; text: string; inButton: boolean; overImage: boolean; afloat: boolean }
/** Every element of the tree in document order, each with whether a Button encloses it, whether it is laid over an
 *  image (inside an absolute Box whose shape before it is an Svg), and whether it is out of the flow (inside any
 *  absolute Box), so it adds nothing to the height of the Boxes around it. */
function walk(node: unknown, inButton = false, overImage = false, afloat = false, out: Seen[] = []): Seen[] {
  if (node === null || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const kid of node) walk(kid, inButton, overImage, afloat, out)
    return out
  }
  const { type, props = {}, children = [] } = node as Drawn
  out.push({ type, props, text: unwrappedLines(node).join(''), inButton, overImage, afloat })
  const kids = children.flat(Infinity)
  kids.forEach((kid, i) => walk(kid, inButton || type === 'Button', overImage || (isAbsolute(kid) && kids.slice(0, i).some(isImage)), afloat || isAbsolute(kid), out))
  return out
}

type Bash = { stdout: string; stderr: string; interrupted: boolean; backgroundTaskId?: string; gitOperation?: { commit?: { sha: string; kind: 'committed'; branch?: string }; pr?: { number: number; action: 'created'; url?: string } } }
/** files: what fs.read answers for a path outside .audit, such as a seat's prompt file. nested: each agent's rows, by
 *  agentId, that session.messages answers; any other agent's is refused. written: what a Write, Edit or NotebookEdit
 *  of that path answers, by default its record. */
type World = { rows?: SessionMessage[]; nested?: Record<string, SessionMessage[]>; bash?: (command: string) => Bash; files?: Record<string, string>; written?: Record<string, ToolCallResult> }

function world(on: On, records: Record<string, string>, { rows = [], nested = {}, bash, files = {}, written = {} }: World = {}) {
  const status: (string | undefined)[] = []
  const closes: string[] = []
  /** The agents whose rows session.messages was asked for, in asking order. */
  const transcripts: string[] = []
  const reads = { audit: 0, messages: 0 }
  const clock = mock.clock(on, { now: NOW })
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('session.root', () => ({ value: ROOT }))
  on('session.messages', (_, e) => {
    if (e.agentId !== undefined) transcripts.push(e.agentId)
    else reads.messages += 1
    return { value: e.agentId === undefined ? rows : (nested[e.agentId] ?? { deny: 'not kept' }) }
  })
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))
  on('classic.Stop', () => ({}))
  on('agent.spawn', (_, e) => ({ model: MODEL, agentId: e.tool_use_id.replace(/^tu/, 'a') }))
  on('tool.call', (_, e) => {
    const path = e.tool === 'Write' || e.tool === 'Edit' ? e.file_path : e.tool === 'NotebookEdit' ? e.notebook_path : undefined
    const answer = path === undefined ? undefined : written[path]
    return answer ?? {
    result:
      e.tool === 'Agent'
        ? { status: 'async_launched', agentId: 'a1', description: e.description, prompt: e.prompt, outputFile: '/o' }
        : e.tool === 'Bash'
          ? (bash?.(e.command) ?? { stdout: '', stderr: '', interrupted: false })
          : {},
    text: '',
  }
  })
  on('fs.list', (_, e) => {
    if (e.path === AUDIT) reads.audit += 1
    return {
      value:
        e.path === AUDIT
          ? Object.keys(records).map(name => ({ name, kind: 'file' as const, size: 1, mtimeMs: NOW, isLink: false }))
          : [],
    }
  })
  on('fs.read', (_, e) => ({ value: e.path.startsWith(`${AUDIT}/`) ? (records[e.path.slice(`${AUDIT}/`.length)] ?? '') : (files[e.path] ?? '') }))
  on('ui.status', (_, e) => {
    status.push(e.text)
    return { value: undefined }
  })
  on('ui.close', (_, e) => {
    closes.push(e.id)
    return { value: undefined }
  })
  return { status, closes, transcripts, reads, clock }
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
/** The line that opens the detail area: ━━ 詳細 and its rule on the terminal, 詳細 and the rule's image elsewhere. */
const detailHead = (surface: (typeof SURFACES)[number]) => (surface === 'terminal' ? /^━━ 詳細/ : /^詳細━$/)
const images = async (ui: Ui) => walk(await ui.drawn()).filter(one => one.type === 'Svg')

test('a launched agent shows in 動いている with its chip and model, opens its detail, and moves to 済み when it ends, on terminal and desktop', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE })
  await openTrack($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await launchAgent($)
  await clock.settle()
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const terminal = surface === 'terminal'
    expect(await row(ui, /動いている/)).toMatch(terminal ? /^済み +│動いている ▮ +$/ : /^済み│動いている▮$/)
    // On a graphical surface the chip and the model are Texts beside the Button, which holds the description alone.
    expect((await ui.find({ key: 'agent:a1@board' }))?.text).toBe(terminal ? ' poteto  opus' : undefined)
    expect((await ui.find({ key: 'agent:a1@desc' }))?.text).toBe(terminal ? ' 段階名の表を埋める' : '段階名の表を埋める')
    // On a graphical surface the board's halves are side by side with one standing line, so only the head row reads │.
    expect(await row(ui, /main/)).toMatch(terminal ? /^ まだない +│ main +$/ : /^まだないmain$/)
    expect(await row(ui, /poteto +opus|potetoopus/)).toMatch(terminal ? /^ +│ poteto  opus 段階名の表を埋める +$/ : /^potetoopus段階名の表を埋める$/)
    await ui.press({ key: terminal ? 'agent:a1@board' : 'agent:a1@desc' })
    expect(await shown(ui, /^model:/)).toMatch(/^model: opus/)
    expect(await row(ui, /^model:/)).toBe(`model: opus (${MODEL}) · effort: xhigh`)
    expect(await row(ui, /^起動したもの/)).toBe('起動したもの: main · 18:00 に起動')
    expect(await row(ui, detailHead(surface))).toBeDefined()
    await ui.press({ key: 'agent:a1@close' })
    expect(await row(ui, detailHead(surface))).toBeUndefined()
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

test('an agent\'s written files list only the writes whose result changed the file, not a failed, refused or held one', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE }, {
    written: {
      '/proj/failed.ts': { isError: true, result: 'String to replace not found', text: 'String to replace not found' },
      '/proj/denied.ts': { deny: 'not allowed' },
      '/proj/held.ts': { result: { filePath: '/proj/held.ts', staged: true }, text: '' },
    },
  })
  await openTrack($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await launchAgent($)
  await $.tool.call({ tool: 'Write', file_path: '/proj/done.ts', content: 'x', tool_use_id: 'w1', agentId: 'a1' })
  await $.tool.call({ tool: 'Edit', file_path: '/proj/failed.ts', old_string: 'a', new_string: 'b', tool_use_id: 'w2', agentId: 'a1' })
  await $.tool.call({ tool: 'Write', file_path: '/proj/denied.ts', content: 'x', tool_use_id: 'w3', agentId: 'a1' })
  await $.tool.call({ tool: 'Edit', file_path: '/proj/held.ts', old_string: 'a', new_string: 'b', tool_use_id: 'w4', agentId: 'a1' })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'agent:a1@board' })
  expect(await row(ui, /^▸ 書いたファイル/)).toBe('▸ 書いたファイル 1 · commit 0')
  await ui.press({ key: 'agent:a1/files' })
  expect((await screen(ui)).filter(line => line.startsWith('│ · '))).toEqual(['│ · /proj/done.ts'])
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

test('a seat whose Bash result is in before the seat\'s own write lands keeps its task id, so a Stop that lists the task with no command keeps it running', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE }, { bash: () => ({ stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg-1' }) })
  // A slow host: the first write that holds the seat lands 30 ms late, after the Bash result is back.
  let held = 0
  on('state.set', async (_, e, next) => {
    const seats = (e.value as { value?: { seats?: Record<string, { backgroundTaskId: string | null }> } } | undefined)?.value?.seats
    if (seats?.s1?.backgroundTaskId === null && held === 0) {
      held += 1
      await clock.sleep(30)
    }
    return next(e)
  })
  await openTrack($)
  await $.tool.call({ tool: 'Bash', command: 'python3 /p/seat_runner.py write opencode:prov/model-x /w /w/p1.txt high', run_in_background: true, tool_use_id: 's1' })
  await clock.advance(100)
  expect(held).toBe(1)
  await $.classic.Stop({ stop_hook_active: false, background_tasks: [{ id: 'bg-1', type: 'shell', status: 'running', description: 'seat' }] })
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^◇1$/ }))?.props.backgroundColor).toBe('permission')
  await ui.unmount()
})

test('a seat whose prompt file reads back before the seat\'s own write lands still shows that prompt as its brief in the seats detail', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE }, { files: { '/w/p1.txt': 'Review the diff in /w/diff.txt' }, bash: () => ({ stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg-1' }) })
  // A slow host: every write of the activity that holds the seat with no brief yet lands 30 ms late.
  let held = 0
  on('state.set', async (_, e, next) => {
    const seats = (e.value as { value?: { seats?: Record<string, { brief: string | null }> } } | undefined)?.value?.seats
    if (seats?.s1?.brief === null) {
      held += 1
      await clock.sleep(30)
    }
    return next(e)
  })
  await openTrack($)
  await $.tool.call({ tool: 'Bash', command: 'python3 /p/seat_runner.py write opencode:prov/model-x /w /w/p1.txt high', run_in_background: true, tool_use_id: 's1' })
  await clock.advance(100)
  expect(held).toBeGreaterThan(0)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'seats:main@board' })
  expect(await row(ui, /^ 指示 /)).toBe(' 指示 Review the diff in /w/diff.txt')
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
    expect(await row(ui, detailHead(surface))).toBeDefined()
    const underlined = (await ui.findAll({ type: 'Text' })).filter(one => one.props.underline === true).map(one => one.text)
    expect(underlined).toEqual(surface === 'terminal' ? [expect.stringMatching(/^█+$/), '確認'] : ['確認'])
    // A segment is an image on a graphical surface, so only the terminal has a Button for it.
    expect((await ui.find({ key: 'step:5@bar' })) !== undefined).toBe(surface === 'terminal')
    await ui.press({ key: surface === 'terminal' ? 'step:5@bar' : 'step:5@name' })
    expect(await row(ui, detailHead(surface))).toBeUndefined()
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
    if (surface === 'terminal') {
      expect((await screen(ui))[0]).toMatch(/^ ⏸ あなたの番 {1,2}作業の見える化/)
      expect((await ui.find({ type: 'Text', text: /^ ?⏸ $/ }))?.props.backgroundColor).toBe('warning')
    } else {
      // The amber is the badge image's; the ⏸ bars and the words are laid over it. The owner's task is marked with the
      // loud ⏸ in its amber square.
      expect((await screen(ui))[0]).toMatch(/^⏸あなたの番作業の見える化/)
      expect(await row(ui, /詳しい表示/)).toBe('⏸あなた詳しい表示を見て判断する')
      expect((await images(ui)).filter(one => one.props.alt === '⏸' && String(one.props.source).includes('class="f-waiting"'))).toHaveLength(1)
      const badge = (await images(ui)).find(one => one.props.alt === 'あなたの番')
      expect(badge?.props.source).toContain('class="f-waiting"')
      const words = walk(await ui.drawn()).find(one => one.type === 'Text' && one.text === 'あなたの番')
      expect(words?.props).toMatchObject({ color: 'inverseText', weight: 'semibold', size: 'caption' })
      expect(words?.overImage).toBe(true)
    }
    await ui.unmount()
  }
  await $.turn.start({ text: 'go', turnId: 't1' })
  await launchAgent($)
  await clock.settle()
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await screen(ui))[0]).toMatch(/^▶ 作業の見える化/)
  expect((await ui.find({ type: 'Text', text: /^⏸ $/ }))?.props.backgroundColor).toBeUndefined()
  await ui.unmount()
  const desktop = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect((await screen(desktop))[0]).toMatch(/^▶作業の見える化/)
  expect((await images(desktop)).filter(one => one.props.alt === 'あなたの番')).toEqual([])
  await desktop.unmount()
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
    const terminal = surface === 'terminal'
    expect(await row(ui, /^済み/)).toMatch(terminal ? /^済み ▮ 復元 +│動いている +$/ : /^済み▮復元│動いている$/)
    expect(await row(ui, /main/)).toMatch(terminal ? /^ main +│ なし +$/ : /^mainなし$/)
    expect(await row(ui, /poteto +opus|potetoopus/)).toMatch(terminal ? /^ poteto  opus 前の仕事 +│ +$/ : /^potetoopus前の仕事$/)
    expect(await row(ui, /^ ?◆/)).toMatch(terminal ? /^ ◆1 +│/ : /^◆1$/)
    // 復元 is drawn in its outlined image, under a Button that shows nothing: its label, its words unless given one,
    // is blank cells.
    if (!terminal) {
      const rebuilt = walk(await ui.drawn()).find(one => one.type === 'Button' && one.props.key === 'rebuilt@head')
      expect([rebuilt?.overImage, rebuilt?.text]).toEqual([true, ''])
      expect(String(rebuilt?.props.label)).toMatch(/^\u2800+$/)
      expect((await images(ui)).find(one => one.props.alt === '復元')?.props.source).toContain('>復元</text>')
    }
    await ui.press({ key: terminal ? 'agent:r1@board' : 'agent:r1@desc' })
    expect(await row(ui, /^起動したもの/)).toBe('起動したもの: main · 時刻 不明')
    expect(await row(ui, /^model:/)).toBe(`model: opus (${MODEL}) · effort: high`)
    expect(await row(ui, /^poteto {2}済み/)).toBe('poteto  済み 2 分')
    await ui.press({ key: 'rebuilt@head' })
    expect(await row(ui, /^復元/)).toBe('復元  claude --continue のあと、transcript から組み立て直した')
    await ui.press({ key: 'rebuilt@close' })
    await ui.unmount()
  }
})

test('after claude --continue an agent\'s detail lists the files its transcript wrote, not なし', async ($, on) => {
  const rows: SessionMessage[] = [{ role: 'assistant', text: '', toolUses: [{ tool_use_id: 'tu0', tool: 'Agent', input: { description: '前の仕事', prompt: 'p', subagent_type: 'pstack:poteto-agent' }, agentId: 'r1', result: { status: 'completed', agentId: 'r1', content: [{ type: 'text', text: '終えた' }] } }] }]
  const nested: Record<string, SessionMessage[]> = {
    r1: [{ role: 'assistant', text: '', toolUses: [{ tool_use_id: 'w1', tool: 'Write', input: { file_path: '/proj/hooks/board.ts', content: 'x' }, result: {} }, { tool_use_id: 'w2', tool: 'Edit', input: { file_path: '/proj/README.md', old_string: 'a', new_string: 'b' }, result: {} }] }],
  }
  const { clock } = world(on, { 'f.todo.md': FEATURE }, { rows, nested })
  await openTrack($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'agent:r1@board' })
  expect(await row(ui, /^▸ 書いたファイル/)).toBe('▸ 書いたファイル 2 · commit 0')
  await ui.press({ key: 'agent:r1/files' })
  expect((await screen(ui)).filter(line => line.startsWith('│ · '))).toEqual(['│ · /proj/hooks/board.ts', '│ · /proj/README.md'])
  await ui.unmount()
})

/** An assistant row of these tool uses; an Agent use that ran to completion starts the agent agentId. */
const said = (...toolUses: SessionMessage['toolUses']): SessionMessage => ({ role: 'assistant', text: '', toolUses })
const launch = (id: string, agentId: string, name: string, description: string) => ({ tool_use_id: id, tool: 'Agent', input: { description, prompt: 'p', subagent_type: 'pstack:poteto-agent', name }, agentId, result: { status: 'completed', agentId, content: [{ type: 'text', text: '終えた' }] } })

test('after claude --continue a launch three deep comes back whole: the third agent\'s card and the second one\'s skill, commit and seat, with each transcript read once', async ($, on) => {
  const rows = [said(launch('t1', 'ra', 'alpha', 'A の仕事'), launch('t2', 'ra', 'alpha', 'A をもう一度'))]
  const nested: Record<string, SessionMessage[]> = {
    ra: [said(launch('t3', 'rb', 'bravo', 'B の仕事'))],
    rb: [
      said(
        launch('t4', 'rc', 'charlie', 'C の仕事'),
        { tool_use_id: 't5', tool: 'Skill', input: { skill: 'pstack:unslop' } },
        { tool_use_id: 't6', tool: 'Bash', input: { command: 'git commit -m "表を足す"' }, result: { stdout: '[main 1a2b3c4] 表を足す', stderr: '', interrupted: false, gitOperation: { commit: { sha: '1a2b3c4d', kind: 'committed' } } } },
        { tool_use_id: 't7', tool: 'Bash', input: { command: 'python3 /p/seat_runner.py readonly pi:x/y /w /w/p.txt high' }, result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg-1' } },
      ),
    ],
    rc: [],
  }
  const { clock, transcripts } = world(on, { 'f.todo.md': FEATURE }, { rows, nested })
  await openTrack($)
  await clock.settle()
  expect(transcripts).toEqual(['ra', 'rb', 'rc'])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await row(ui, / alpha /)).toMatch(/^ alpha  \? A をもう一度 +│/)
  expect(await row(ui, / bravo /)).toMatch(/^└ bravo  \? ◇1 B の仕事 +│/)
  expect(await row(ui, / charlie /)).toMatch(/^└ charlie  \? C の仕事 +│/)
  expect(await row(ui, /^ ◆/)).toMatch(/^ ◆1 ●1 +│/)
  await ui.press({ key: 'changes@count' })
  expect(await row(ui, /commit 1a2b3c4/)).toBe('時刻 不明 commit 1a2b3c4 bravo 表を足す')
  await ui.press({ key: 'activity@count' })
  expect(await row(ui, /^skill /)).toBe('skill  unslop (bravo)')
  await ui.press({ key: 'seats:rb@board' })
  expect(await row(ui, /^外部席/)).toBe('外部席 1 席  起動したもの: bravo')
  await ui.press({ key: 'rebuilt@head' })
  expect(await row(ui, /^取れたもの/)).toMatch(/^取れたもの +起動 3 · /)
  await ui.unmount()
})

test('after claude --continue a chain of launches longer than the limit is read only up to it, nearest main first', async ($, on) => {
  const n = NESTED_LIMIT + 10
  const id = (i: number) => `c${i}`
  const rows = [said(launch('t0', id(0), 'c', '0 段目'))]
  const nested = Object.fromEntries(Array.from({ length: n }, (_, i) => [id(i), [said(launch(`t${i + 1}`, id(i + 1), 'c', `${i + 1} 段目`))]]))
  const { clock, transcripts } = world(on, { 'f.todo.md': FEATURE }, { rows, nested })
  await openTrack($)
  await clock.settle()
  expect(transcripts).toEqual(Array.from({ length: NESTED_LIMIT }, (_, i) => id(i)))
})

test('after claude --continue an agent whose writes left no stored result reads 取れない in its detail, while a live agent that wrote nothing reads なし', async ($, on) => {
  const rows = [said(launch('t1', 'r1', 'past', '前の仕事'))]
  const nested: Record<string, SessionMessage[]> = { r1: [said({ tool_use_id: 'w1', tool: 'Edit', input: { file_path: '/proj/a.ts', old_string: 'a', new_string: 'b' } })] }
  const { clock } = world(on, { 'f.todo.md': FEATURE }, { rows, nested })
  await openTrack($)
  await clock.settle()
  await launchAgent($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'agent:r1@board' })
  expect(await row(ui, /^▸ 書いたファイル/)).toBe('▸ 書いたファイル 取れない · commit 0')
  await ui.press({ key: 'agent:r1/files' })
  let lines = await screen(ui)
  expect(lines[lines.indexOf('│ 書いたファイル') + 1]).toBe('│ 取れない  書き込みの結果を確かめられない (記録から)')
  await ui.press({ key: 'agent:a1@board' })
  expect(await row(ui, /^▸ 書いたファイル/)).toBe('▸ 書いたファイル 0 · commit 0')
  await ui.press({ key: 'agent:a1/files' })
  lines = await screen(ui)
  expect(lines[lines.indexOf('│ 書いたファイル') + 1]).toBe('│ なし')
  await ui.unmount()
})

test('after claude --continue the past comes back even when live work is recorded before the rebuild first reads the board, and it is read once', async ($, on) => {
  const rows = [said(launch('t0', 'r1', 'past', '前の仕事'))]
  const { clock, reads } = world(on, { 'f.todo.md': FEATURE }, { rows })
  // The rebuild's first read of the board answers late, after a live skill was recorded.
  let held = 0
  on('state.get', async (_, e, next) => {
    if (e.key === 'activity' && held === 0) {
      held += 1
      await clock.sleep(30)
    }
    return next(e)
  })
  await $.session.start({ cwd: ROOT, surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'Skill', skill: 'pstack:unslop', tool_use_id: 'k1' })
  await clock.settle()
  await clock.advance(30)
  await $.command.run({ command: 'track', args: '', origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
  await clock.settle()
  expect(held).toBe(1)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await row(ui, / past /)).toMatch(/^ past  \? 前の仕事 +│/)
  expect(await row(ui, /^ ●/)).toMatch(/^ ●1 +│/)
  expect(reads.messages).toBe(1)
  await ui.unmount()
})

test('with only finished and stopped records the title says 何もない with no あなたの番, no step bar and no task list, and ほかのタスク opens each record, on terminal and desktop', async ($, on) => {
  world(on, { 'done.todo.md': record('済んだ調べもの', '2026-10-27 09:00'), 'picker.todo.md': STOPPED_NO_ROUNDS })
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const lines = await screen(ui)
    expect(lines[0]).toBe('◇ 何もない  進んでいる作業はない')
    expect(lines.filter(line => line.includes('あなたの番'))).toEqual([])
    for (const key of ['task@title', 'rounds@head', 'steps@tail', 'step:1@name']) expect(await ui.find({ key }), `${surface} ${key}`).toBeUndefined()
    await ui.press({ key: 'history@foot' })
    expect(await row(ui, /済んだ調べもの/)).toMatch(/^✓ ?09:00 ?済んだ調べもの ?調査$/)
    await ui.press({ key: 'history/picker.todo.md' })
    expect(await row(ui, /^│ ?中止/)).toMatch(/^│ ?中止 ?README の手順に切り替えた \(readme-setup\)$/)
    expect(await row(ui, /各クライアント/)).toMatch(/^│ ?✕ ?各クライアントのモデル一覧を数える$/)
    await ui.press({ key: 'history@foot' })
    await ui.unmount()
  }
})

test('in a folder another session also records in, the pane draws the record this session wrote and names the other one under the title, on terminal and desktop', async ($, on) => {
  const { clock } = world(on, { 'theirs.todo.md': THEIRS, 'mine.todo.md': FEATURE })
  await openTrack($)
  const before = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await screen(before))[0]).toBe(' ⏸ あなたの番  別のセッションの作業')
  await before.unmount()
  // A record of the other one's name in a worktree is not the one in this project's .audit.
  await $.tool.call({ tool: 'Write', file_path: '/proj/.claude/worktrees/w/.audit/theirs.todo.md', content: THEIRS, tool_use_id: 'w0' })
  await $.tool.call({ tool: 'Edit', file_path: `${AUDIT}/mine.todo.md`, old_string: '- [ ] 5.', new_string: '- [x] 5.', tool_use_id: 'w1' })
  await clock.settle()
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const lines = await screen(ui)
    expect(lines[0]).toMatch(surface === 'terminal' ? /^ ⏸ あなたの番  細い幅のペイン/ : /^⏸あなたの番細い幅のペイン/)
    expect(lines[1]).toBe('▷ 別のセッションが進行中  別のセッションの作業  0分前')
    await ui.press({ key: 'elsewhere' })
    expect(await row(ui, /^▷ ?12:02/)).toMatch(/^▷ ?12:02 ?別のセッションの作業 ?試作$/)
    await ui.press({ key: 'elsewhere' })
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

test('in a terminal pane 40 to 52 columns wide, and on desktop, the footer keeps a whole 閉じる beside items that wrap, and pressing it closes the pane', async ($, on) => {
  const { closes, clock } = world(on, { 'track.todo.md': STOPPED_TWO_ROUNDS, 'picker.todo.md': NO_ROUNDS })
  await openTrack($)
  for (let columns = 40; columns <= 52; columns++) {
    const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: columns }, surface: 'terminal' })
    expect((await ui.find({ key: 'close@foot' }))?.text, `${columns}`).toBe('[閉じる]')
    expect(await row(ui, /\[閉じる\]$/), `${columns}`).toMatch(/^▸ ほかのタスク 1 \(中止 1\) .*\[閉じる\]$/)
    expect((await screen(ui)).filter(line => cols(line) > columns), `${columns}`).toEqual([])
    await ui.press({ key: 'close@foot' })
    await clock.settle()
    expect(closes.splice(0), `${columns}`).toEqual(['pstack-track'])
    await ui.unmount()
  }
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 40 }, surface: 'desktop' })
  const foot = (((await ui.drawn()) as unknown as Drawn).children ?? []).at(-1) as Drawn
  const [items, close] = (foot.children ?? []).flat(Infinity) as Drawn[]
  const keys = (node: unknown) => walk(node).filter(one => one.type === 'Button').map(one => one.props.key)
  expect(items!.props).toMatchObject({ flexWrap: 'wrap', flexShrink: 1, minWidth: 0 })
  expect(keys(items)).toEqual(['history@foot', 'decisions@foot', 'legend@foot'])
  expect(close!.props.flexShrink).toBe(0)
  expect(keys(close)).toEqual(['close@foot'])
  await ui.press({ key: 'close@foot' })
  await clock.settle()
  expect(closes.splice(0)).toEqual(['pstack-track'])
  await ui.unmount()
})

test('an empty .audit says there is no record and still draws the board, on terminal and desktop', async ($, on) => {
  world(on, {})
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await shown(ui, /がありません/)).toBe('◇ /proj/.audit に作業の記録 (*.todo.md) がありません')
    expect(await row(ui, /main/)).toMatch(surface === 'terminal' ? /^ main +│ なし +$/ : /^mainなし$/)
    await ui.unmount()
  }
})

test('skill records draw their phases as step names under the bar, and the task detail names the playbook in Japanese, on terminal and desktop', async ($, on) => {
  const records: Record<string, string> = { 'arena.todo.md': ARENA }
  const { clock } = world(on, records)
  await openTrack($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    if (surface === 'terminal') {
      expect(await row(ui, /^Arena /)).toMatch(/^Arena  (█+ ){3}(░+ ?){3}$/)
      expect((await screen(ui))[2]?.replace(/\s+/g, ' ').trim()).toBe('枠組み 並列 判定 選定 移植 確認')
    } else {
      const names = await Promise.all([1, 2, 3, 4, 5, 6].map(async n => (await ui.find({ key: `step:${n}@name` }))?.text))
      expect(names).toEqual(['枠組み', '並列', '判定', '選定', '移植', '確認'])
    }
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
  expect((await screen(ui))[1]).toBe('▷ 別のセッションが進行中  TODO コメントを数える  0分前')
  expect((await screen(ui))[3]?.replace(/\s+/g, ' ').trim()).toBe('固定 構造 目標 削除 移行 確認 評価 整理')
  await ui.press({ key: 'history@foot' })
  expect(await row(ui, /^▷ 17:40/)).toBe('▷ 17:40 TODO コメントを数える 並列作業')
  expect(await row(ui, /pstack 一式/)).toBe('✓ 10:00 pstack 一式を入れる skill の作成')
  await ui.unmount()
})

test('in a 53-column terminal pane no drawn line runs past the body and every step name is under the bar', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE })
  await openTrack($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await launchAgent($)
  await clock.settle()
  const ui = await $.ui.mount({ ...PANE, props: { ...PANE.props, bodyColumns: 53 }, surface: 'terminal' })
  const lines = await screen(ui)
  expect(lines.filter(line => cols(line) > 53)).toEqual([])
  expect(lines[2]?.replace(/\s+/g, ' ').trim()).toBe(FEATURE_STEPS.join(' '))
  expect(lines[0]).toBe('▶ 細い幅のペインでレールや凡例が途中で折り返す')
  expect(lines.some(line => / poteto  opus /.test(line))).toBe(true)
  for (const line of lines.filter(line => line.includes('│'))) expect(cols(line.slice(0, line.indexOf('│')))).toBe(26)
  await ui.unmount()
})

test('on desktop the pane is caption text, images and flex boxes: every fixed shape is an image carrying both schemes, a chip draws its name in its image and one that presses has a Button that shows nothing laid over it, the board is as tall as its lines with its standing line out of the flow, the task list and the cards of each half are tables whose cells line up, a half\'s chips are one width, and every terminal key presses but the four items drawn as Texts', async ($, on) => {
  const { clock } = world(on, { 'f.todo.md': FEATURE }, {
    bash: command =>
      command.startsWith('git commit')
        ? { stdout: '[main 1a2b3c4] 表を足す', stderr: '', interrupted: false, gitOperation: { commit: { sha: '1a2b3c4d5e6f', kind: 'committed', branch: 'main' }, pr: { number: 7, action: 'created', url: 'https://x/pull/7' } } }
        : { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg-1' },
  })
  await openTrack($)
  await $.turn.start({ text: 'go', turnId: 't1' })
  await launchAgent($)
  // a2 runs under a1 with a wider chip, a3 ran and ended with a seat launched beside it, and a commit with its PR is counted.
  await $.tool.call({ ...AGENT_CALL, tool_use_id: 'tu2', agentId: 'a1', subagent_type: 'general-purpose', description: '下で調べる' })
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'tu2', parentAgentId: 'a1', subagentType: 'general-purpose', description: '下で調べる' })
  await $.tool.call({ ...AGENT_CALL, tool_use_id: 'tu3', description: '先に終えた' })
  await $.agent.spawn({ ...SPAWN, tool_use_id: 'tu3', description: '先に終えた' })
  await $.turn.complete({ agentId: 'a3', answer: '終えた', durationMs: 5_000, isAborted: false, turnId: 't3', reason: 'answer' })
  await $.tool.call({ tool: 'Bash', command: 'python3 /p/seat_runner.py write opencode:prov/model-x /w /w/p1.txt high', run_in_background: true, tool_use_id: 's1' })
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "表を足す"', tool_use_id: 'b1' })
  await clock.settle()
  const terminal = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const terminalKeys = (await terminal.findAll({ type: 'Button' })).map(one => one.key ?? '')
  await terminal.unmount()
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  const tree = (await ui.drawn()) as unknown as Drawn
  const seen = walk(tree)

  // Every Text is caption size and none carries a background; inside a Button none carries what a native button drops.
  const texts = seen.filter(one => one.type === 'Text')
  for (const one of texts) {
    expect(one.props.size, one.text).toBe('caption')
    expect(one.props.backgroundColor, one.text).toBeUndefined()
    if (!one.inButton) continue
    expect(one.props.color, one.text).toBeUndefined()
    expect(one.props.strikethrough, one.text).toBeUndefined()
  }
  // The colour sits in the images, each carrying both schemes. No image in the flow is taller than a chip, so the
  // standing line, as tall as any pane, adds nothing to the board's height.
  const svgs = seen.filter(one => one.type === 'Svg')
  expect(svgs.length).toBeGreaterThan(20)
  for (const one of svgs) expect(String(one.props.source), String(one.props.alt)).toContain(CSS)
  expect(svgs.filter(one => one.inButton)).toEqual([])
  // The desktop refuses the whole tree when an image's width or height is not whole pixels up to 4096.
  const size = (v: unknown) => Number.isInteger(v) && Number(v) >= 1 && Number(v) <= 4096
  expect(svgs.filter(one => !size(one.props.width) || !size(one.props.height)).map(one => [one.props.alt, one.props.width, one.props.height])).toEqual([])
  expect(Math.max(...svgs.filter(one => !one.afloat).map(one => Number(one.props.height)))).toBeLessThanOrEqual(18)
  expect(svgs.filter(one => Number(one.props.height) >= 3000).map(one => [one.props.alt, one.afloat])).toEqual([['│', true]])

  // A chip that presses draws its words in its image, and the image's alt names it. Over the chip lies a Button with
  // no label (a native button draws its label) and only blank braille cells for words, in an absolute Box that runs
  // past the chip's right edge; the chip's own Box cuts it there, with the … it draws where it cuts its words.
  const elements = (row: Drawn): Drawn[] => (row.children ?? []).flat(Infinity).filter((kid): kid is Drawn => typeof kid === 'object' && kid !== null)
  const nodes = (node: Drawn): Drawn[] => [node, ...elements(node).flatMap(nodes)]
  expect(seen.filter(one => one.type === 'Button' && one.overImage).map(one => one.props.key)).toEqual(['seats:a3@board', 'activity@board'])
  const pressed = nodes(tree).filter(box => isImage(elements(box)[0]) && isAbsolute(elements(box)[1]) && elements(elements(box)[1]!).some(kid => kid.type === 'Button'))
  expect(pressed.map(box => [elements(box)[0]!.props.alt, elements(elements(box)[1]!)[0]!.props.key])).toEqual([['◇1', 'seats:a3@board'], ['main', 'activity@board']])
  for (const box of pressed) {
    const [, cover] = elements(box)
    expect(box.props.overflow).toBe('hidden')
    expect(cover!.props).toMatchObject({ position: 'absolute', top: 0, left: 0, right: -4, bottom: 0, flexDirection: 'row', alignItems: 'center' })
    const [press] = elements(cover!)
    // Given no label, a Button takes its words as one, so what the surface draws is blank cells.
    expect(String(press!.props.label)).toMatch(/^\u2800+$/)
    const words = elements(press!)
    expect(words.map(one => [one.type, one.props.size])).toEqual([['Text', 'caption']])
    expect((words[0]!.children ?? []).flat(Infinity).join('')).toMatch(/^\u2800+$/)
  }

  // The terminal's keys, less the bar segments, the agent chips, the playbook prefix and the legend line, which are
  // Texts here, and with the ▲ count, which is a Button of its own here.
  const desktopKeys = (await ui.findAll({ type: 'Button' })).map(one => one.key ?? '')
  expect(desktopKeys.filter((key, i) => desktopKeys.indexOf(key) !== i)).toEqual([])
  const textHere = (key: string) => key.endsWith('@bar') || (key.startsWith('agent:') && key.endsWith('@board')) || key === 'legend@legend'
  expect([...desktopKeys].sort()).toEqual([...terminalKeys.filter(key => !textHere(key)), 'changes@pr'].sort())

  // Each step is a column of its strip over its full name, the strip saying the step's state. A narrow pane takes
  // room in the terminal's order: the playbook shrinks far faster than any step and is cut to nothing first, then each
  // column shrinks to below its strip and its name, cutting the strip in its Box and the name with ….
  const rows = (tree.children ?? []) as Drawn[]
  const bar = rows[1]!
  expect(bar.props.alignItems).toBe('flex-end')
  const [prefix, ...columns] = elements(bar)
  expect(unwrappedLines(prefix).join('')).toBe('Feature')
  expect(prefix!.props).toMatchObject({ minWidth: 0, overflow: 'hidden' })
  expect(walk(prefix).find(one => one.type === 'Text')?.props.wrap).toBe('truncate-end')
  expect(columns).toHaveLength(FEATURE_STEPS.length)
  columns.forEach((column, i) => {
    expect(column.props).toMatchObject({ flexDirection: 'column', alignItems: 'stretch', flexGrow: cols(FEATURE_STEPS[i]!), minWidth: 0, overflow: 'hidden' })
    expect(Number(column.props.flexShrink)).toBeGreaterThan(0)
    expect(Number(prefix!.props.flexShrink)).toBeGreaterThan(100 * Number(column.props.flexShrink))
    const [band, under] = elements(column)
    expect(band!.props).toMatchObject({ justifyContent: 'center', overflow: 'hidden' })
    const [strip] = elements(band!)
    expect(strip!.type).toBe('Svg')
    expect(Number(strip!.props.width)).toBeGreaterThan(est(FEATURE_STEPS[i]!))
    expect(under!.props.justifyContent).toBe('center')
    expect(elements(under!)[0]!.props).toMatchObject({ minWidth: 0, overflow: 'hidden' })
    const name = walk(under).find(one => one.type === 'Button')
    expect(name?.props.key).toBe(`step:${i + 1}@name`)
    expect(name?.text).toBe(FEATURE_STEPS[i])
    expect(walk(under).find(one => one.type === 'Text')?.props.wrap).toBe('truncate-end')
  })
  expect(columns.map(column => elements(elements(column)[0]!)[0]!.props.alt)).toEqual(['済み', '省いた', '済み', '済み', 'いま', 'これから', 'これから', 'これから'])

  // The task list and the cards of each half are tables: a column Box per column, every column holding a cell for
  // every row and every cell one height, so a column is as wide as its widest cell and its cells line up.
  const isTable = (box: Drawn) => elements(box).length > 1 && elements(box).every(kid => kid.type === 'Box' && kid.props.flexDirection === 'column' && kid.props.alignItems === 'stretch')
  const list = rows.find(isTable)!
  const board = rows.find(row => elements(row).some(kid => kid.props.width === '50%'))!
  const [left, right] = elements(board)
  const [line, content] = elements(right!)
  const doneCards = elements(left!).find(isTable)!
  const runningCards = elements(content!).find(isTable)!
  expect(nodes(tree).filter(isTable)).toEqual([list, doneCards, runningCards])
  const height = elements(elements(list)[0]!)[0]!.props.height
  expect(typeof height).toBe('number')
  for (const table of [list, doneCards, runningCards]) {
    const columns = elements(table)
    expect(new Set(columns.map(column => elements(column).length)).size).toBe(1)
    for (const column of columns.slice(0, -1)) expect(column.props.flexShrink).toBe(0)
    expect(columns.at(-1)!.props).toMatchObject({ flexGrow: 1, flexShrink: 1, minWidth: 0, overflow: 'hidden' })
    for (const cell of columns.flatMap(elements)) expect(cell.props.height).toBe(height)
  }

  // The list: every task's text Button sits in the third column, cut with …, after its centred mark icon and the
  // あなた tag, whose word is laid over its image.
  // The head leaves the mark and tag cells empty: no 回 and no round marks.
  expect(unwrappedLines(list)).toEqual([expect.stringMatching(/^第 2 回のやること1\/2記録 \d+分前$/), '✓凡例を記号ごとに並べる', '⏸あなた幅 53 桁のペインで /track を開いて確かめる'])
  expect(elements(list).slice(0, 2).map(column => elements(elements(column)[0]!))).toEqual([[], []])
  const [marks, asks, textCells] = elements(list)
  const taskKeys = (node: Drawn) => walk(node).filter(one => one.type === 'Button' && /^task:\d+:\d+$/.test(String(one.props.key))).length
  expect([taskKeys(marks!), taskKeys(asks!), taskKeys(textCells!)]).toEqual([0, 0, 2])
  for (const mark of elements(marks!).slice(1)) {
    expect(mark.props.justifyContent).toBe('center')
    expect(elements(mark).map(kid => kid.type)).toEqual(['Svg'])
  }
  expect(walk(asks).filter(one => one.type === 'Text').map(one => [one.text, one.overImage])).toEqual([['あなた', true]])
  for (const cell of elements(textCells!).slice(1)) expect(walk(cell).find(one => one.type === 'Text' && one.inButton)?.props.wrap).toBe('truncate-end')
  // The head's text cell keeps the record's age at its right end, at its own width.
  const tail = elements(elements(textCells!)[0]!).at(-1)!
  expect(unwrappedLines(tail).join('')).toMatch(/^記録 \d+分前$/)
  expect(tail.props.flexShrink).toBe(0)
  expect(walk(tail).find(one => one.type === 'Text')?.props.wrap).toBe('truncate-end')

  // The board: two half-width columns of lines one cell high with the same gap. The right half's left edge is one
  // standing line image in an absolute Box spanning the half from top to bottom, which cuts it there; the half's
  // lines start past it, and no │ is a Text.
  expect([left!.props.width, right!.props.width]).toEqual(['50%', '50%'])
  expect(unwrappedLines(left)).toEqual(['済み▮', 'potetoopus◇1先に終えた', '◆1▲1'])
  expect(unwrappedLines(content)).toEqual(['動いている▮▮', 'main', 'potetoopus段階名の表を埋める', '└generalopus下で調べる'])
  expect(right!.props.alignItems ?? 'stretch').toBe('stretch')
  expect(line!.props).toMatchObject({ position: 'absolute', top: 0, bottom: 0, left: 0, width: 1, overflow: 'hidden' })
  expect(line!.props.height).toBeUndefined()
  expect(content!.props.position).toBeUndefined()
  expect(content!.props.paddingLeft).toBeDefined()
  expect(elements(line!).map(one => [one.type, one.props.alt, one.props.width])).toEqual([['Svg', '│', 1]])
  expect(walk(right).filter(one => one.type === 'Text' && one.text.includes('│'))).toEqual([])
  for (const one of [...elements(left!), ...elements(content!)].filter(one => !isTable(one))) expect(one.props.height).toBe(height)
  for (const box of [left!, content!, ...elements(doneCards), ...elements(runningCards)]) expect(box.props.rowGap).toBe('xs')
  // A half's chips are images of one width, its widest name's, each drawing its name inside: a running chip in its
  // own colour with white words, a done one grey with the marks' ink. No chip's words are a Text. A nested chip comes
  // after its └.
  const chips = (table: Drawn) => walk(elements(table)[0]).filter(one => one.type === 'Svg' && one.props.alt !== '└')
  const paintOf = (one: Seen) => /class="f-(\w+)"/.exec(String(one.props.source))?.[1]
  const inkOf = (one: Seen) => new RegExp(`<text [^>]*class="f-(\\w+)"[^>]*>${String(one.props.alt)}</text>`).exec(String(one.props.source))?.[1]
  const [running, done] = [chips(runningCards), chips(doneCards)]
  expect(running.map(one => [one.props.alt, paintOf(one), inkOf(one)])).toEqual([['main', 'main', 'ink'], ['poteto', 'agent', 'ink'], ['general', 'agent', 'ink']])
  expect(done.map(one => [one.props.alt, paintOf(one), inkOf(one)])).toEqual([['poteto', 'grey', 'now']])
  expect(new Set(running.map(one => one.props.width)).size).toBe(1)
  expect(Number(running[0]!.props.width)).toBeGreaterThan(est('general'))
  expect(Number(done[0]!.props.width)).toBeLessThan(Number(running[0]!.props.width))
  expect([runningCards, doneCards].flatMap(table => walk(elements(table)[0]).filter(one => one.type === 'Text' && one.text !== ''))).toEqual([])
  expect(elements(elements(elements(runningCards)[0]!)[2]!).map(one => [one.type, one.props.alt])).toEqual([['Svg', '└'], ['Svg', 'general']])
  // The seats chip draws ◇ and its number in its image.
  const seats = walk(doneCards).filter(one => one.type === 'Svg' && String(one.props.alt).startsWith('◇'))
  expect(seats.map(one => one.props.alt)).toEqual(['◇1'])
  expect(String(seats[0]!.props.source)).toContain('>1</text>')
  // Each count is its icon against its own number's Button; ▲ after ◆ presses at changes@pr and opens the same block.
  const counts = elements(left!).at(-1)!
  expect(walk(counts).filter(one => one.type === 'Svg' || one.type === 'Button').map(one => (one.type === 'Svg' ? one.props.alt : one.props.key))).toEqual(['◆', 'changes@count', '▲', 'changes@pr'])

  // The divider is 実行, a rule and the time on one line: the two texts keep their width and never wrap, and the
  // rule, a line image its Box cuts, alone shrinks.
  const divider = rows.find(row => unwrappedLines(row).join('').startsWith('実行'))!
  const [label, rule, time] = elements(divider)
  expect(divider.props.alignItems).toBe('center')
  for (const fixed of [label!, time!]) {
    expect(fixed.props.flexShrink).toBe(0)
    expect((fixed.children as Drawn[])[0]!.props.wrap).toBe('truncate-end')
  }
  expect(unwrappedLines(time).join('')).toMatch(/^\d\d:\d\d \+\d+分$/)
  expect(rule!.props).toMatchObject({ flexGrow: 1, flexShrink: 1, minWidth: 0, height: 1, overflow: 'hidden' })
  expect(elements(rule!).map(one => [one.type, one.props.alt])).toEqual([['Svg', '━']])
  expect(elements(divider)).toHaveLength(3)
  // The legend is LEGEND item by item, each the icon of its first character against the rest as words.
  const legend = rows.find(row => unwrappedLines(row).join('').startsWith('✓済み'))!
  expect(unwrappedLines(legend).join('')).toBe(LEGEND.replaceAll(' ', ''))
  expect(elements(legend)).toHaveLength(LEGEND.split(' ').length)
  for (const item of elements(legend)) expect(elements(item).map(kid => kid.type)).toEqual(['Svg', 'Text'])
  // The footer's ▸ is an icon before each Button, so the row starts at the left edge as the lines above it do.
  expect(await row(ui, /^▸/)).toMatch(/^▸ほかのタスク 0▸決めたこと \d+▸記号閉じる$/)
  expect(walk(rows.at(-1)).filter(one => one.type === 'Svg').map(one => [one.props.alt, one.inButton])).toEqual([['▸', false], ['▸', false], ['▸', false]])
  expect((await ui.find({ key: 'history@foot' }))?.text).toBe('ほかのタスク 0')
  expect((await ui.find({ key: 'close@foot' }))?.text).toBe('閉じる')

  await ui.press({ key: 'changes@pr' })
  expect(await row(ui, /PR #7/)).toMatch(/^.+ PR #7 created main https:\/\/x\/pull\/7$/)
  await ui.press({ key: 'step:5@name' })
  expect(await row(ui, /^詳細━$/)).toBeDefined()
  expect(await row(ui, /^5 確認/)).toBe('5 確認  実際の画面で動きを確かめる')
  expect((await ui.find({ key: 'step:5@detail' }))?.text).toBe('▾ 5 確認')
  await ui.press({ key: 'agent:a1@desc' })
  expect(await row(ui, /^model:/)).toBe(`model: opus (${MODEL}) · effort: xhigh`)
  expect((await ui.find({ key: 'agent:a1@detail' }))?.text).toBe('▾ poteto opus 段階名の表を埋める')
  for (const one of walk(await ui.drawn()).filter(one => one.type === 'Text')) expect(one.props.size, one.text).toBe('caption')
  await ui.press({ key: 'agent:a1@close' })
  expect(await row(ui, /^詳細━$/)).toBeUndefined()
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
