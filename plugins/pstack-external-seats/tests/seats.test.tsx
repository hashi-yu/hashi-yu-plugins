import { expect, mock, test } from 'claude-code/testing'
import type { Engine, Mounted } from 'claude-code/testing'
import type { On, ProcessRunResult } from 'claude-code'

const KEY = 'pstack-external-seats.external_models'
const SURFACES = ['terminal', 'desktop'] as const
const SAVED = 'Saved. The next session uses these seats.'

const PANE = {
  plugin: 'pstack-external-seats',
  component: 'Pane',
  requestId: 'seats',
  props: {
    title: 'External seats',
    isFocused: true,
    bodyColumns: 100,
    placement: 'inline',
    scroll: { offset: 0, bodyRows: 24 },
    view: {},
  },
} as const

// Trimmed from what each client printed when run by hand.
const OPENCODE = ['opencode/deepseek-v4.1-flash-free', 'opencode/glm-5.3-flash-free', 'opencode-go/kimi-k3'].join('\n')
const PI = [
  'provider     model                       context  max-out  thinking  images',
  'opencode-go  kimi-k3                     256K     32.8K    yes       no    ',
  'openai       gpt-4.1                     1.0M     32.8K    no        yes   ',
].join('\n')
const CURSOR = [
  'Available models',
  '',
  'auto - Auto (default)',
  'grok-4.7-high - Grok 4.7  High',
  'grok-4.7-low-fast - Grok 4.7  Low Fast\u200b\u200b',
  'claude-opus-4-8[effort=high] - An ID the hook refuses',
  '',
  'Tip: use --model <id> (or /model <id> in interactive mode) to switch.',
].join('\n')

const CODEX = JSON.stringify({
  models: [
    { slug: 'gpt-6.1-sol', display_name: 'GPT-6.1-Sol', visibility: 'list' },
    { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
    { slug: 'gpt-6-luna', display_name: 'GPT-6-Luna', visibility: 'list' },
  ],
})
const AGY = [
  'Fetching available models...',
  'gemini-4-neon-high\tGemini 4 Neon (High)',
  'claude-sonnet-5-5-low\tClaude Sonnet 5.5 (Low)',
].join('\n')

// The plugin.json default, picked first in a fresh pane.
const DEFAULT_ROWS = [
  'opencode:opencode/deepseek-v4.1-flash-free',
  'opencode:opencode/glm-5.3-flash-free',
  'cursor:grok-4.7-high',
]
const ROWS = [
  ...DEFAULT_ROWS,
  'opencode:opencode-go/kimi-k3',
  'pi:opencode-go/kimi-k3',
  'pi:openai/gpt-4.1',
  'cursor:auto',
  'cursor:grok-4.7-low-fast',
  'codex:gpt-6.1-sol',
  'codex:gpt-6-luna',
  'agy:gemini-4-neon-high',
  'agy:claude-sonnet-5-5-low',
]
const DEFAULT_LINE = 'Seats 1 opencode:deepseek-v4.1-flash-free  2 opencode:glm-5.3-flash-free  3 cursor:grok-4.7-high'
const HEAD = ['save', 'revert', 'reload', 'filter']

const ok = (stdout: string): ProcessRunResult => ({
  exitCode: 0,
  stdout,
  stderr: '',
  isStdoutTruncated: false,
  isStderrTruncated: false,
})

// Binaries the host can start, by argv[0]; any other one fails to start, as a missing file does.
const INSTALLED: Record<string, ProcessRunResult> = {
  opencode: ok(OPENCODE),
  pi: ok(PI),
  'cursor-agent': ok(CURSOR),
  codex: ok(CODEX),
  agy: ok(AGY),
}

type World = {
  binaries?: Record<string, ProcessRunResult>
  env?: Record<string, string>
  deny?: string
  // How long each client takes to list its models, on the mocked clock. Without it, at once.
  delay?: number
}

function world(on: On, { binaries = INSTALLED, env = { HOME: '/home/me' }, deny, delay }: World = {}) {
  const saved: { key: string; value: unknown }[] = []
  const clock = mock.clock(on)
  mock.env(on, env)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', async (_, e) => {
    if (delay !== undefined) await clock.sleep(delay)
    const run = binaries[e.argv[0] ?? '']
    if (run === undefined) throw new Error(`spawn ${e.argv[0]} ENOENT`)
    return { value: run }
  })
  on('config.set', (_, e) => {
    saved.push({ key: e.key, value: e.value })
    return deny === undefined ? { value: e.value } : { deny }
  })
  return { saved, clock }
}

async function runSeats($: Engine) {
  await $.command.run({
    command: 'seats',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
}

async function openSeats($: Engine) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await runSeats($)
}

type Ui = Pick<Mounted, 'find' | 'findAll'>

async function keys(ui: Ui, prefix: string) {
  const buttons = await ui.findAll({ type: 'Button' })
  return buttons.flatMap(button => (button.key?.startsWith(prefix) ? [button.key.slice(prefix.length)] : []))
}

// The elements Tab walks, in order. The engine keeps focus by position, so a row that keeps its
// place in this list keeps the focus.
async function focusables(ui: Ui) {
  const all = await ui.findAll({})
  return all.flatMap(one => (one.type === 'Button' || one.type === 'Input' ? [one.key ?? ''] : []))
}

const text = async (ui: Ui, pattern: RegExp) => (await ui.find({ type: 'Text', text: pattern }))?.text
const seatsLine = (ui: Ui) => text(ui, /^Seats /)
const change = (ui: Ui) => text(ui, /^(Unsaved|Saved|Saving|Save refused)/)
const loadLine = (ui: Ui) => text(ui, /loading|failed/)
const row = async (ui: Ui, seat: string) => (await ui.find({ key: `row-${seat}` }))?.text
const props = async (ui: Ui, key: string) => (await ui.find({ key }))?.props ?? {}

test('picked seats lead the list with their numbers, on terminal and desktop', async ($, on) => {
  world(on)
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await seatsLine(ui)).toBe(DEFAULT_LINE)
    expect(await keys(ui, 'row-')).toEqual(ROWS)
    expect(await row(ui, 'opencode:opencode/deepseek-v4.1-flash-free')).toBe(
      '[1] opencode:opencode/deepseek-v4.1-flash-free',
    )
    expect(await row(ui, 'cursor:grok-4.7-high')).toBe('[3] cursor:grok-4.7-high Grok 4.7 High')
    expect(await row(ui, 'pi:opencode-go/kimi-k3')).toBe('[ ] pi:opencode-go/kimi-k3 256K thinking')
    expect(await row(ui, 'cursor:grok-4.7-low-fast')).toBe('[ ] cursor:grok-4.7-low-fast Grok 4.7 Low Fast')
    expect((await props(ui, 'filter')).label).toBe('Filter 12/12 ')
    expect(await change(ui)).toBeUndefined()
    expect(await loadLine(ui)).toBeUndefined()
    expect((await props(ui, 'save')).variant).toBeUndefined()
    expect((await props(ui, 'revert')).dimColor).toBe(true)
    await ui.unmount()
  }
})

test('each runner says it is loading until its list arrives, on terminal and desktop', async ($, on) => {
  const { clock } = world(on, { delay: 1000 })
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await loadLine(ui)).toBe('opencode loading   pi loading   cursor loading   codex loading   agy loading')
    await ui.unmount()
  }
  await clock.advance(1000)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await loadLine(ui)).toBeUndefined()
    expect(await keys(ui, 'row-')).toEqual(ROWS)
    await ui.unmount()
  }
})

test(
  'the list stops at 80 rows and says how many are cut, on terminal and desktop',
  { options: { external_models: 'cursor:grok-4.7-high' } },
  async ($, on) => {
    const many = Array.from({ length: 100 }, (_, n) => `opencode/model-${n}`).join('\n')
    world(on, { binaries: { ...INSTALLED, opencode: ok(many) } })
    await openSeats($)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, surface })
      expect(await keys(ui, 'row-')).toHaveLength(80)
      expect((await props(ui, 'filter')).label).toBe('Filter 109/109 ')
      expect(await text(ui, /more rows/)).toBe('29 more rows. Add words to the filter.')
      await ui.input({ key: 'filter', text: 'model-9', kind: 'change' })
      expect(await keys(ui, 'row-')).toHaveLength(11)
      expect((await props(ui, 'filter')).label).toBe('Filter 11/109 ')
      expect(await text(ui, /more rows/)).toBeUndefined()
      await ui.input({ key: 'filter', text: '', kind: 'change' })
      await ui.unmount()
    }
  },
)

test('each client is found where seat_runner.py looks for it', async ($, on) => {
  world(on, {
    env: { HOME: '/home/me', CURSOR_AGENT_BIN: '/opt/cursor-agent' },
    binaries: {
      '/home/me/.opencode/bin/opencode': ok('opencode/from-home'),
      pi: ok(PI),
      '/opt/cursor-agent': ok('from-env - From $CURSOR_AGENT_BIN'),
      'cursor-agent': ok('from-path - From PATH'),
    },
  })
  await openSeats($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const rows = await keys(ui, 'row-')
  expect(rows).toContain('opencode:opencode/from-home')
  expect(rows).toContain('cursor:from-env')
  expect(rows).not.toContain('cursor:from-path')
  await ui.unmount()
})

test('filter words narrow the list, on terminal and desktop', async ($, on) => {
  world(on)
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.input({ key: 'filter', text: 'Cursor  grok HIGH', kind: 'change' })
    expect(await keys(ui, 'row-')).toEqual(['cursor:grok-4.7-high'])
    await ui.input({ key: 'filter', text: 'kimi', kind: 'change' })
    expect(await keys(ui, 'row-')).toEqual(['opencode:opencode-go/kimi-k3', 'pi:opencode-go/kimi-k3'])
    expect((await props(ui, 'filter')).label).toBe('Filter 2/12 ')
    await ui.input({ key: 'filter', text: 'thinking', kind: 'change' })
    expect(await keys(ui, 'row-')).toEqual(['pi:opencode-go/kimi-k3'])
    await ui.input({ key: 'filter', text: '', kind: 'change' })
    await ui.unmount()
  }
})

test('pressing a row adds or removes its seat and the row keeps its place, on terminal and desktop', async ($, on) => {
  world(on)
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const before = await focusables(ui)
    expect(before).toEqual([...HEAD, ...ROWS.map(seat => `row-${seat}`)])

    await ui.press({ key: 'row-pi:opencode-go/kimi-k3' })
    expect(await focusables(ui)).toEqual(before)
    expect(await row(ui, 'pi:opencode-go/kimi-k3')).toBe('[4] pi:opencode-go/kimi-k3 256K thinking')
    expect(await seatsLine(ui)).toBe(`${DEFAULT_LINE}  4 pi:kimi-k3`)

    await ui.press({ key: 'row-pi:opencode-go/kimi-k3' })
    expect(await focusables(ui)).toEqual(before)
    expect(await row(ui, 'pi:opencode-go/kimi-k3')).toBe('[ ] pi:opencode-go/kimi-k3 256K thinking')

    await ui.press({ key: 'row-opencode:opencode/glm-5.3-flash-free' })
    expect(await focusables(ui)).toEqual(before)
    expect(await row(ui, 'opencode:opencode/glm-5.3-flash-free')).toBe('[ ] opencode:opencode/glm-5.3-flash-free')
    expect(await row(ui, 'cursor:grok-4.7-high')).toBe('[2] cursor:grok-4.7-high Grok 4.7 High')
    expect(await seatsLine(ui)).toBe('Seats 1 opencode:deepseek-v4.1-flash-free  2 cursor:grok-4.7-high')

    await ui.press({ key: 'revert' })
    expect(await focusables(ui)).toEqual(before)
    await ui.unmount()
  }
})

test('the pinned order holds until the filter changes, on terminal and desktop', async ($, on) => {
  world(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  for (const surface of SURFACES) {
    await runSeats($)
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'row-pi:opencode-go/kimi-k3' })
    expect(await keys(ui, 'row-')).toEqual(ROWS)
    await ui.input({ key: 'filter', text: 'kimi', kind: 'change' })
    expect(await keys(ui, 'row-')).toEqual(['pi:opencode-go/kimi-k3', 'opencode:opencode-go/kimi-k3'])
    await ui.input({ key: 'filter', text: '', kind: 'change' })
    expect((await keys(ui, 'row-')).slice(0, 4)).toEqual([...DEFAULT_ROWS, 'pi:opencode-go/kimi-k3'])
    await ui.press({ key: 'revert' })
    await ui.unmount()
  }
})

test('the button row counts unsaved changes, and Revert restores the stored seats, on terminal and desktop', async ($, on) => {
  world(on)
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'row-pi:opencode-go/kimi-k3' })
    expect(await change(ui)).toBe('Unsaved: 1 added, 0 removed')
    expect((await props(ui, 'save')).variant).toBe('primary')
    expect((await props(ui, 'revert')).dimColor).toBe(false)

    await ui.press({ key: 'row-opencode:opencode/deepseek-v4.1-flash-free' })
    expect(await change(ui)).toBe('Unsaved: 1 added, 1 removed')

    await ui.press({ key: 'revert' })
    expect(await change(ui)).toBeUndefined()
    expect(await seatsLine(ui)).toBe(DEFAULT_LINE)
    expect(await row(ui, 'pi:opencode-go/kimi-k3')).toStartWith('[ ] ')
    expect((await props(ui, 'save')).variant).toBeUndefined()

    await ui.press({ key: 'row-opencode:opencode/deepseek-v4.1-flash-free' })
    await ui.press({ key: 'row-opencode:opencode/deepseek-v4.1-flash-free' })
    expect(await change(ui)).toBe('Unsaved: order changed')
    expect(await row(ui, 'opencode:opencode/deepseek-v4.1-flash-free')).toStartWith('[3] ')

    await ui.press({ key: 'revert' })
    await ui.unmount()
  }
})

test('unsaved picks are still there at the next /seats, on terminal and desktop', async ($, on) => {
  world(on)
  await openSeats($)
  for (const surface of SURFACES) {
    const first = await $.ui.mount({ ...PANE, surface })
    await first.press({ key: 'row-pi:opencode-go/kimi-k3' })
    await first.input({ key: 'filter', text: 'gpt', kind: 'change' })
    await first.unmount()

    await runSeats($)
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await seatsLine(ui)).toBe(`${DEFAULT_LINE}  4 pi:kimi-k3`)
    expect(await change(ui)).toBe('Unsaved: 1 added, 0 removed')
    expect((await keys(ui, 'row-')).slice(0, 4)).toEqual([...DEFAULT_ROWS, 'pi:opencode-go/kimi-k3'])
    expect((await props(ui, 'filter')).value).toBe('')
    await ui.press({ key: 'revert' })
    await ui.unmount()
  }
})

test('a /seats with nothing pressed starts from the stored seats', async ($, on) => {
  world(on)
  await openSeats($)
  await (await $.ui.mount({ ...PANE, surface: 'terminal' })).unmount()
  await runSeats($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await seatsLine(ui)).toBe(DEFAULT_LINE)
  expect(await change(ui)).toBeUndefined()
  await ui.unmount()
})

test(
  'Save writes the seats in panel order, on terminal and desktop',
  { options: { external_models: 'pi:opencode-go/kimi-k3' } },
  async ($, on) => {
    const { saved } = world(on)
    await openSeats($)
    for (const surface of SURFACES) {
      const ui = await $.ui.mount({ ...PANE, surface })
      await ui.press({ key: 'row-cursor:grok-4.7-high' })
      await ui.press({ key: 'row-opencode:opencode/glm-5.3-flash-free' })
      await ui.press({ key: 'save' })
      expect(saved.at(-1)).toEqual({
        key: KEY,
        value: 'pi:opencode-go/kimi-k3, cursor:grok-4.7-high, opencode:opencode/glm-5.3-flash-free',
      })
      expect(await change(ui)).toBe(SAVED)
      expect((await focusables(ui)).slice(0, HEAD.length)).toEqual(HEAD)
      await ui.press({ key: 'row-cursor:grok-4.7-high' })
      expect(await text(ui, /Saved/)).toBeUndefined()
      await ui.press({ key: 'revert' })
      await ui.unmount()
    }
  },
)

test('a refused save shows the reason until the picks change, on terminal and desktop', async ($, on) => {
  world(on, { deny: 'managed settings own this row' })
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'save' })
    expect(await change(ui)).toBe('Save refused: managed settings own this row')

    await ui.press({ key: 'row-pi:opencode-go/kimi-k3' })
    await ui.press({ key: 'save' })
    expect(await change(ui)).toBe('Save refused: managed settings own this row')
    expect((await props(ui, 'save')).variant).toBe('primary')

    await ui.press({ key: 'row-pi:openai/gpt-4.1' })
    expect(await change(ui)).toBe('Unsaved: 2 added, 0 removed')
    await ui.press({ key: 'revert' })
    await ui.unmount()
  }
})

test('a failing client shows why and the others stay listed, on terminal and desktop', async ($, on) => {
  world(on, {
    binaries: {
      opencode: ok(OPENCODE),
      pi: { ...ok(''), exitCode: 1, stderr: 'No API key for provider\nrun pi login\n' },
    },
  })
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await loadLine(ui)).toBe(
      'pi failed: pi exited 1: No API key for provider   ' +
        'cursor failed: cursor-agent not found in $CURSOR_AGENT_BIN, on PATH, or at ~/.local/bin/cursor-agent   ' +
        'codex failed: codex not found in $CODEX_BIN, on PATH, or at ~/.local/bin/codex   ' +
        'agy failed: agy not found in $AGY_BIN, on PATH, or at ~/.local/bin/agy',
    )
    // The picked cursor seat keeps a row, so it can still be removed.
    expect(await keys(ui, 'row-')).toEqual([...DEFAULT_ROWS, 'opencode:opencode-go/kimi-k3'])
    expect(await row(ui, 'cursor:grok-4.7-high')).toBe('[3] cursor:grok-4.7-high')
    await ui.press({ key: 'row-cursor:grok-4.7-high' })
    expect(await row(ui, 'cursor:grok-4.7-high')).toBe('[ ] cursor:grok-4.7-high')
    expect(await change(ui)).toBe('Unsaved: 0 added, 1 removed')
    await ui.press({ key: 'revert' })
    await ui.unmount()
  }
})

const MANIFEST = JSON.stringify({ userConfig: { external_models: { default: 'pi:openai/gpt-4.1, cursor:auto' } } })

for (const stored of ['', ' , ']) {
  test(
    `a stored ${JSON.stringify(stored)} shows the plugin.json default, as the hook uses it`,
    { options: { external_models: stored } },
    async ($, on) => {
      world(on)
      on('fs.read', (_, e) => ({ value: e.path.endsWith('/.claude-plugin/plugin.json') ? MANIFEST : '' }))
      await openSeats($)
      const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
      expect(await seatsLine(ui)).toBe('Seats 1 pi:gpt-4.1  2 cursor:auto')
      expect((await keys(ui, 'row-')).slice(0, 2)).toEqual(['pi:openai/gpt-4.1', 'cursor:auto'])
      expect(await change(ui)).toBeUndefined()
      await ui.unmount()
    },
  )
}

// What the module wrote before a save reloaded it, with the save's handler dropped mid-flight. A test's
// $ has no state noun, so a hook beneath the plugin answers these at version 0 until the module's
// first write lands in the kit's own store.
function seed(on: On, before: Record<string, unknown>) {
  on('state.get', { plugin: 'pstack-external-seats' }, async (_, e, next) => {
    const held = await next(e)
    return (held.value?.version ?? 0) > 0 ? held : { value: { value: before[e.key], version: 0 } }
  })
}

for (const surface of SURFACES) {
  test(
    `the pane after the reload a save causes says Saved, then picks and saves again, on ${surface}`,
    { options: { external_models: 'cursor:grok-4.7-high' } },
    async ($, on) => {
      const { saved } = world(on, { binaries: {} })
      seed(on, {
        catalog: {
          shape: 'catalog-3',
          value: {
            opencode: {
              status: 'ok',
              entries: [{ runner: 'opencode', id: 'opencode/glm-5.3-flash-free', label: '' }],
            },
            pi: { status: 'error', message: 'pi not found on PATH' },
            cursor: { status: 'ok', entries: [{ runner: 'cursor', id: 'grok-4.7-high', label: 'Grok 4.7 High' }] },
            codex: { status: 'ok', entries: [] },
            agy: { status: 'ok', entries: [] },
          },
        },
        draft: {
          shape: 'draft-1',
          value: {
            picked: ['cursor:grok-4.7-high'],
            pinned: ['cursor:grok-4.7-high'],
            filter: '',
            save: { status: 'saving', value: 'cursor:grok-4.7-high' },
          },
        },
      })
      const redrawn = await $.ui.mount({ ...PANE, surface })
      expect(await keys(redrawn, 'row-')).toEqual(['cursor:grok-4.7-high', 'opencode:opencode/glm-5.3-flash-free'])
      expect(await change(redrawn)).toBe(SAVED)
      expect((await props(redrawn, 'save')).variant).toBeUndefined()
      expect(await loadLine(redrawn)).toBe('pi failed: pi not found on PATH')
      await redrawn.unmount()

      await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
      await runSeats($)
      const ui = await $.ui.mount({ ...PANE, surface })
      expect(await change(ui)).toBe(SAVED)
      await ui.press({ key: 'row-opencode:opencode/glm-5.3-flash-free' })
      expect(await change(ui)).toBe('Unsaved: 1 added, 0 removed')
      await ui.press({ key: 'save' })
      expect(saved.at(-1)).toEqual({ key: KEY, value: 'cursor:grok-4.7-high, opencode:opencode/glm-5.3-flash-free' })
      await ui.unmount()
    },
  )
}

test(
  'a save of no seats reloads to the plugin.json default and still says Saved',
  { options: { external_models: '' } },
  async ($, on) => {
    const { saved } = world(on)
    on('fs.read', (_, e) => ({ value: e.path.endsWith('/.claude-plugin/plugin.json') ? MANIFEST : '' }))
    seed(on, { draft: { shape: 'draft-1', value: { picked: [], pinned: [], filter: '', save: { status: 'saving', value: '' } } } })
    await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
    await runSeats($)
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    expect(await seatsLine(ui)).toBe('Seats 1 pi:gpt-4.1  2 cursor:auto')
    expect((await keys(ui, 'row-')).slice(0, 2)).toEqual(['pi:openai/gpt-4.1', 'cursor:auto'])
    expect(await change(ui)).toBe(SAVED)
    expect((await props(ui, 'save')).variant).toBeUndefined()
    await ui.press({ key: 'save' })
    expect(saved.at(-1)).toEqual({ key: KEY, value: '' })
    await ui.unmount()
  },
)

test('the pane draws on vscode, and on mobile without the filter its table lacks', async ($, on) => {
  world(on)
  await openSeats($)
  for (const [surface, hasFilter] of [['vscode', true], ['mobile', false]] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await keys(ui, 'row-')).toHaveLength(12)
    expect((await ui.find({ key: 'filter' })) !== undefined).toBe(hasFilter)
    await ui.unmount()
  }
})
