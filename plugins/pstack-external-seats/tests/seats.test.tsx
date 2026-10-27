import { expect, mock, test } from 'claude-code/testing'
import type { Engine, Mounted } from 'claude-code/testing'
import type { On, ProcessRunResult } from 'claude-code'

const KEY = 'pstack-external-seats.external_models'
const SURFACES = ['terminal', 'desktop'] as const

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
}

type World = {
  binaries?: Record<string, ProcessRunResult>
  env?: Record<string, string>
  deny?: string
}

function world(on: On, { binaries = INSTALLED, env = { HOME: '/home/me' }, deny }: World = {}) {
  const saved: { key: string; value: unknown }[] = []
  mock.clock(on)
  mock.env(on, env)
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_, e) => {
    const run = binaries[e.argv[0] ?? '']
    if (run === undefined) throw new Error(`spawn ${e.argv[0]} ENOENT`)
    return { value: run }
  })
  on('config.set', (_, e) => {
    saved.push({ key: e.key, value: e.value })
    return deny === undefined ? { value: e.value } : { deny }
  })
  return saved
}

async function openSeats($: Engine) {
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  await $.command.run({
    command: 'seats',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
}

async function keys(ui: Pick<Mounted, 'findAll'>, prefix: string) {
  const buttons = await ui.findAll({ type: 'Button' })
  return buttons.flatMap(button => (button.key?.startsWith(prefix) ? [button.key.slice(prefix.length)] : []))
}

const status = async (ui: Pick<Mounted, 'find'>) => (await ui.find({ type: 'Text', text: /^opencode / }))?.text

test('the lists render from the three clients, on terminal and desktop', async ($, on) => {
  world(on)
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await status(ui)).toMatch(/^opencode 3 \(.*\) {3}pi 2 \(.*\) {3}cursor 3 \(.*\) {3}8 rows$/)
    expect(await keys(ui, 'row-')).toEqual([
      'opencode:opencode/deepseek-v4.1-flash-free',
      'opencode:opencode/glm-5.3-flash-free',
      'opencode:opencode-go/kimi-k3',
      'pi:opencode-go/kimi-k3',
      'pi:openai/gpt-4.1',
      'cursor:auto',
      'cursor:grok-4.7-high',
      'cursor:grok-4.7-low-fast',
    ])
    expect((await ui.find({ key: 'row-pi:opencode-go/kimi-k3' }))?.text).toBe(
      '[ ] pi:opencode-go/kimi-k3 256K thinking',
    )
    expect((await ui.find({ key: 'row-cursor:grok-4.7-low-fast' }))?.text).toBe(
      '[ ] cursor:grok-4.7-low-fast Grok 4.7 Low Fast',
    )
    await ui.unmount()
  }
})

test('the list stops at 80 rows and says so, on terminal and desktop', async ($, on) => {
  const many = Array.from({ length: 100 }, (_, n) => `opencode/model-${n}`).join('\n')
  world(on, { binaries: { ...INSTALLED, opencode: ok(many) } })
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await keys(ui, 'row-')).toHaveLength(80)
    expect(await status(ui)).toEndWith('80 of 105 rows shown')
    await ui.input({ key: 'filter', text: 'model-9', kind: 'change' })
    expect(await keys(ui, 'row-')).toHaveLength(11)
    expect(await status(ui)).toEndWith('11 rows')
    await ui.input({ key: 'filter', text: '', kind: 'change' })
    await ui.unmount()
  }
})

test('the default seats show checked in the list', async ($, on) => {
  world(on)
  await openSeats($)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await keys(ui, 'seat-')).toEqual([
    'opencode:opencode/deepseek-v4.1-flash-free',
    'opencode:opencode/glm-5.3-flash-free',
    'cursor:grok-4.7-high',
  ])
  expect((await ui.find({ key: 'row-cursor:grok-4.7-high' }))?.text).toStartWith('[x] ')
  await ui.unmount()
})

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
    await ui.input({ key: 'filter', text: 'thinking', kind: 'change' })
    expect(await keys(ui, 'row-')).toEqual(['pi:opencode-go/kimi-k3'])
    await ui.input({ key: 'filter', text: '', kind: 'change' })
    await ui.unmount()
  }
})

test('pressing a row adds a seat at the end, on terminal and desktop', async ($, on) => {
  world(on)
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'row-pi:opencode-go/kimi-k3' })
    expect((await keys(ui, 'seat-')).at(-1)).toBe('pi:opencode-go/kimi-k3')
    expect((await ui.find({ key: 'row-pi:opencode-go/kimi-k3' }))?.text).toStartWith('[x] ')
    await ui.press({ key: 'row-pi:opencode-go/kimi-k3' })
    expect(await keys(ui, 'seat-')).not.toContain('pi:opencode-go/kimi-k3')
    await ui.unmount()
  }
})

test('pressing a seat removes it, on terminal and desktop', async ($, on) => {
  world(on)
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const before = await keys(ui, 'seat-')
    await ui.press({ key: 'seat-opencode:opencode/glm-5.3-flash-free' })
    expect(await keys(ui, 'seat-')).toEqual(before.filter(seat => seat !== 'opencode:opencode/glm-5.3-flash-free'))
    await ui.press({ key: 'row-opencode:opencode/glm-5.3-flash-free' })
    await ui.unmount()
  }
})

test(
  'Save writes the seats in panel order, on terminal and desktop',
  { options: { external_models: 'pi:opencode-go/kimi-k3' } },
  async ($, on) => {
    const saved = world(on)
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
      expect(await ui.find({ type: 'Text', text: 'Saved. The next session uses these seats.' })).toBeDefined()
      await ui.press({ key: 'seat-cursor:grok-4.7-high' })
      await ui.press({ key: 'seat-opencode:opencode/glm-5.3-flash-free' })
      expect(await ui.find({ type: 'Text', text: /Saved/ })).toBeUndefined()
      await ui.unmount()
    }
  },
)

test('a refused save shows the reason, on terminal and desktop', async ($, on) => {
  world(on, { deny: 'managed settings own this row' })
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    await ui.press({ key: 'save' })
    expect(await ui.find({ type: 'Text', text: 'Save refused: managed settings own this row' })).toBeDefined()
    await ui.unmount()
  }
})

test('a failing client shows its error and the others stay listed, on terminal and desktop', async ($, on) => {
  world(on, {
    binaries: {
      opencode: ok(OPENCODE),
      pi: { ...ok(''), exitCode: 1, stderr: 'No API key for provider\nrun pi login\n' },
    },
  })
  await openSeats($)
  for (const surface of SURFACES) {
    const ui = await $.ui.mount({ ...PANE, surface })
    const line = await status(ui)
    expect(line).toContain('pi failed: pi exited 1: No API key for provider')
    expect(line).toContain(
      'cursor failed: cursor-agent not found in $CURSOR_AGENT_BIN, on PATH, or at ~/.local/bin/cursor-agent',
    )
    expect(await keys(ui, 'row-')).toEqual([
      'opencode:opencode/deepseek-v4.1-flash-free',
      'opencode:opencode/glm-5.3-flash-free',
      'opencode:opencode-go/kimi-k3',
    ])
    await ui.unmount()
  }
})

for (const stored of ['', ' , ']) {
  test(
    `a stored ${JSON.stringify(stored)} shows the plugin.json default, as the hook uses it`,
    { options: { external_models: stored } },
    async ($, on) => {
      world(on)
      const manifest = { userConfig: { external_models: { default: 'pi:openai/gpt-4.1, cursor:auto' } } }
      on('fs.read', (_, e) => ({
        value: e.path.endsWith('/.claude-plugin/plugin.json') ? JSON.stringify(manifest) : '',
      }))
      await openSeats($)
      const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
      expect(await keys(ui, 'seat-')).toEqual(['pi:openai/gpt-4.1', 'cursor:auto'])
      await ui.unmount()
    },
  )
}

for (const surface of SURFACES) {
  test(
    `the pane redrawn after the reload a save causes still lists, picks, and saves, on ${surface}`,
    { options: { external_models: 'cursor:grok-4.7-high' } },
    async ($, on) => {
      const saved = world(on, { binaries: {} })
      // What the module wrote before the save reloaded it, with the save still in flight. A test's $ has
      // no state noun, so a hook beneath the plugin answers these at version 0 until the module's first
      // write lands in the kit's own store.
      const before: Record<string, unknown> = {
        catalog: {
          shape: 'catalog-1',
          value: {
            opencode: {
              status: 'ok',
              entries: [{ runner: 'opencode', id: 'opencode/glm-5.3-flash-free', label: '' }],
              ms: 900,
            },
            pi: { status: 'error', message: 'pi not found on PATH' },
            cursor: {
              status: 'ok',
              entries: [{ runner: 'cursor', id: 'grok-4.7-high', label: 'Grok 4.7 High' }],
              ms: 3100,
            },
          },
        },
        picked: ['cursor:grok-4.7-high'],
        save: { shape: 'save-1', value: { status: 'saving', value: 'cursor:grok-4.7-high' } },
      }
      on('state.get', { plugin: 'pstack-external-seats' }, async (_, e, next) => {
        const held = await next(e)
        return (held.value?.version ?? 0) > 0 ? held : { value: { value: before[e.key], version: 0 } }
      })
      const ui = await $.ui.mount({ ...PANE, surface })
      expect(await keys(ui, 'row-')).toEqual(['opencode:opencode/glm-5.3-flash-free', 'cursor:grok-4.7-high'])
      expect(await ui.find({ type: 'Text', text: 'Saved. The next session uses these seats.' })).toBeDefined()
      await ui.press({ key: 'row-opencode:opencode/glm-5.3-flash-free' })
      await ui.press({ key: 'save' })
      expect(saved.at(-1)).toEqual({ key: KEY, value: 'cursor:grok-4.7-high, opencode:opencode/glm-5.3-flash-free' })
      await ui.unmount()
    },
  )
}

test('the pane draws on vscode, and on mobile without the filter its table lacks', async ($, on) => {
  world(on)
  await openSeats($)
  for (const [surface, hasFilter] of [['vscode', true], ['mobile', false]] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect(await keys(ui, 'row-')).toHaveLength(8)
    expect((await ui.find({ key: 'filter' })) !== undefined).toBe(hasFilter)
    await ui.unmount()
  }
})
