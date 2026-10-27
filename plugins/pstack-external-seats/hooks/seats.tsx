import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Entry, Fetch, Runner, Save } from '../types'

const PANE = 'seats'
const SHOWN = 80
const RUNNERS: readonly Runner[] = ['opencode', 'pi', 'cursor']
// The pattern session-start.sh and seat_runner.py accept, so Save never writes an entry the hook refuses.
const ENTRY = /^((opencode|pi):[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+|cursor:[A-Za-z0-9._-]+)$/

type Env = { HOME?: string; OPENCODE_BIN?: string; CURSOR_AGENT_BIN?: string }

type Source = {
  // seat_runner.py's lookup order. A bare name is found on PATH.
  candidates: (env: Env) => (string | undefined)[]
  missing: string
  args: readonly string[]
  parse: (stdout: string) => { id: string; label: string }[]
}

const SOURCES: Record<Runner, Source> = {
  opencode: {
    candidates: env => [env.OPENCODE_BIN, 'opencode', env.HOME && `${env.HOME}/.opencode/bin/opencode`],
    missing: 'opencode not found in $OPENCODE_BIN, on PATH, or at ~/.opencode/bin/opencode',
    args: ['models', '--standalone'],
    parse: stdout => lines(stdout).map(id => ({ id, label: '' })),
  },
  pi: {
    candidates: () => ['pi'],
    missing: 'pi not found on PATH',
    args: ['--list-models'],
    // A header row, then columns: provider, model, context, max-out, thinking, images.
    parse: stdout =>
      lines(stdout)
        .slice(1)
        .map(row => row.split(/\s+/))
        .filter(columns => columns.length >= 2)
        .map(([provider, model, context = '', , thinking]) => ({
          id: `${provider}/${model}`,
          label: thinking === 'yes' ? `${context} thinking` : context,
        })),
  },
  cursor: {
    candidates: env => [env.CURSOR_AGENT_BIN, 'cursor-agent', env.HOME && `${env.HOME}/.local/bin/cursor-agent`],
    missing: 'cursor-agent not found in $CURSOR_AGENT_BIN, on PATH, or at ~/.local/bin/cursor-agent',
    args: ['--list-models'],
    // "id - Label" rows; some labels end in zero-width spaces.
    parse: stdout =>
      lines(stdout).flatMap(row => {
        const [, id, label] = /^(\S+) - (.+)$/.exec(row) ?? []
        return id === undefined || label === undefined
          ? []
          : [{ id, label: label.replace(/\u200b/g, '').replace(/\s+/g, ' ').trim() }]
      }),
  },
}

const catalog = atom(
  { plugin: 'pstack-external-seats', key: 'catalog' } as const,
  { opencode: { status: 'idle' }, pi: { status: 'idle' }, cursor: { status: 'idle' } },
  { shape: 'catalog-1' },
)
const picked = atom({ plugin: 'pstack-external-seats', key: 'picked' } as const, [])
const filter = atom({ plugin: 'pstack-external-seats', key: 'filter' } as const, '')
const save = atom({ plugin: 'pstack-external-seats', key: 'save' } as const, { status: 'idle' }, { shape: 'save-1' })

function lines(text: string): string[] {
  return text
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')
}

// The same split session-start.sh makes.
function entries(value: string): string[] {
  return value
    .split(',')
    .map(entry => entry.trim())
    .filter(entry => entry !== '')
}

const seatOf = (entry: Entry) => `${entry.runner}:${entry.id}`

// Like the hook, a value with no entries means the plugin.json default.
// A seat keys its button, so each seat shows once.
async function currentSeats($: EngineInterface, stored: string): Promise<string[]> {
  const seats = entries(stored)
  if (seats.length > 0) return [...new Set(seats)]
  const manifest = JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`))
  return [...new Set(entries(manifest.userConfig.external_models.default))]
}

async function readEnv($: EngineInterface): Promise<Env> {
  return {
    HOME: await $.env.get('HOME'),
    OPENCODE_BIN: await $.env.get('OPENCODE_BIN'),
    CURSOR_AGENT_BIN: await $.env.get('CURSOR_AGENT_BIN'),
  }
}

// The first candidate that starts is the one a seat runs, so its failure is the runner's failure.
async function fetchEntries($: EngineInterface, runner: Runner): Promise<Fetch> {
  const { candidates, missing, args, parse } = SOURCES[runner]
  const started = await $.clock.now()
  for (const binary of candidates(await readEnv($))) {
    if (!binary) continue
    const run = await $.process.run([binary, ...args]).catch(() => undefined)
    if (run === undefined) continue
    if (run.exitCode !== 0) {
      const reason = lines(run.stderr)[0]
      const exited = `${binary} exited ${run.exitCode}`
      return { status: 'error', message: reason === undefined ? exited : `${exited}: ${reason}` }
    }
    const listed = parse(run.stdout)
      .map(({ id, label }): Entry => ({ runner, id, label }))
      .filter(entry => ENTRY.test(seatOf(entry)))
    return { status: 'ok', entries: listed, ms: (await $.clock.now()) - started }
  }
  return { status: 'error', message: missing }
}

async function load($: EngineInterface, runner: Runner) {
  await update($, catalog, all => ({ ...all, [runner]: { status: 'loading' } }))
  const fetched = await fetchEntries($, runner)
  await update($, catalog, all => ({ ...all, [runner]: fetched }))
}

async function saveSeats($: EngineInterface) {
  const value = (await read($, picked)).join(', ')
  await update($, save, (): Save => ({ status: 'saving', value }))
  const result = await $.config.set({ key: 'pstack-external-seats.external_models', value })
  await update($, save, (): Save =>
    result.deny === undefined ? { status: 'saved', value } : { status: 'denied', value, reason: result.deny },
  )
}

function fetchText(runner: Runner, fetch: Fetch): string {
  switch (fetch.status) {
    case 'ok':
      return `${runner} ${fetch.entries.length} (${(fetch.ms / 1000).toFixed(1)}s)`
    case 'error':
      return `${runner} failed: ${fetch.message}`
    default:
      return `${runner} ${fetch.status}`
  }
}

// A save reloads this plugin, which can drop the handler before it records the result.
// The reloaded module's stored value then says whether the write landed.
function saveText(state: Save, value: string, stored: string): string {
  if (state.status === 'idle' || state.value !== value) return ''
  if (state.status === 'denied') return `Save refused: ${state.reason}`
  if (state.status === 'saved' || state.value === stored) return 'Saved. The next session uses these seats.'
  return 'Saving...'
}

export const register: Register = (on, options) => {
  const stored = typeof options.external_models === 'string' ? options.external_models : ''

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'seats', description: 'Pick the external seats on pstack panels' })
    return next(e)
  })

  on('command.run', { command: 'seats' }, async $ => {
    const seats = await currentSeats($, stored)
    await update($, picked, () => seats)
    await update($, filter, () => '')
    await update($, save, (): Save => ({ status: 'idle' }))
    const all = await read($, catalog)
    for (const runner of RUNNERS) {
      if (all[runner].status !== 'ok') void load($, runner)
    }
    await $.ui.open({ id: PANE, title: 'External seats', focus: true, closeOnEscape: true, rows: 24 })
    return { text: 'Opened the external seats picker.' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const Input = 'Input' in ui ? ui.Input : undefined
    const all = await read($, catalog)
    const seats = await read($, picked)
    const query = await read($, filter)
    const saving = await read($, save)

    const words = query.toLowerCase().split(/\s+/).filter(word => word !== '')
    const matches = RUNNERS.flatMap(runner => {
      const fetch = all[runner]
      return fetch.status === 'ok' ? fetch.entries : []
    }).filter(entry => {
      const text = `${seatOf(entry)} ${entry.label}`.toLowerCase()
      return words.every(word => text.includes(word))
    })
    const toggle = (seat: string) =>
      update($, picked, list => (list.includes(seat) ? list.filter(one => one !== seat) : [...list, seat]))
    const count =
      matches.length > SHOWN ? `${SHOWN} of ${matches.length} rows shown` : `${matches.length} rows`

    return (
      <Box flexDirection="column">
        <Text dimColor>{`${RUNNERS.map(runner => fetchText(runner, all[runner])).join('   ')}   ${count}`}</Text>
        <Box flexWrap="wrap" columnGap={1}>
          {seats.length === 0 && <Text dimColor>No seats picked. Save to use the default list.</Text>}
          {seats.map(seat => (
            <Button key={`seat-${seat}`} onPress={() => toggle(seat)}>
              {`${seat} ×`}
            </Button>
          ))}
        </Box>
        <Box columnGap={1}>
          <Button key="save" label="Save" variant="primary" onPress={() => saveSeats($)} />
          <Button
            key="reload"
            label="Reload"
            onPress={() => {
              for (const runner of RUNNERS) void load($, runner)
            }}
          />
          <Text>{saveText(saving, seats.join(', '), stored)}</Text>
        </Box>
        {Input !== undefined && (
          <Input
            key="filter"
            label="Filter "
            placeholder="words, such as cursor grok high"
            value={query}
            autoFocus
            onInput={value => update($, filter, () => value)}
            onSubmit={value => update($, filter, () => value)}
          />
        )}
        {matches.slice(0, SHOWN).map(entry => {
          const seat = seatOf(entry)
          return (
            <Button key={`row-${seat}`} plain onPress={() => toggle(seat)}>
              {seats.includes(seat) ? '[x] ' : '[ ] '}
              {seat} <Text dimColor>{entry.label}</Text>
            </Button>
          )
        })}
      </Box>
    )
  })
}
