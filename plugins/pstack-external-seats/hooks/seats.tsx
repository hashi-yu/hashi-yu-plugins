import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Catalog, Draft, Entry, Fetch, Listed, Save } from '../types'

const PANE = 'seats'
const KEY = 'pstack-external-seats.external_models'
const SHOWN = 80
// DeepSeek Harness has no command that lists its models, so a dsh seat is typed into the option
// and shows here only once picked.
const RUNNERS: readonly Listed[] = ['opencode', 'pi', 'cursor', 'codex', 'agy']
// The pattern session-start.sh and seat_runner.py accept, so Save never writes an entry the hook refuses.
const ENTRY = /^((opencode|pi|dsh):[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+|(cursor|codex|agy):[A-Za-z0-9._-]+)$/
const SAVED = 'Saved. The next session uses these seats.'
const IDLE: Save = { status: 'idle' }

type Env = { HOME?: string; OPENCODE_BIN?: string; CURSOR_AGENT_BIN?: string; CODEX_BIN?: string; AGY_BIN?: string }

type Source = {
  // seat_runner.py's lookup order. A bare name is found on PATH.
  candidates: (env: Env) => (string | undefined)[]
  missing: string
  args: readonly string[]
  parse: (stdout: string) => { id: string; label: string }[]
}

const SOURCES: Record<Listed, Source> = {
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
  codex: {
    candidates: env => [env.CODEX_BIN, 'codex', env.HOME && `${env.HOME}/.local/bin/codex`],
    missing: 'codex not found in $CODEX_BIN, on PATH, or at ~/.local/bin/codex',
    args: ['debug', 'models'],
    // One JSON object; models marked hide are not offered in Codex's own picker either.
    parse: stdout =>
      (JSON.parse(stdout).models as { slug: string; display_name: string; visibility: string }[])
        .filter(model => model.visibility === 'list')
        .map(model => ({ id: model.slug, label: model.display_name })),
  },
  agy: {
    candidates: env => [env.AGY_BIN, 'agy', env.HOME && `${env.HOME}/.local/bin/agy`],
    missing: 'agy not found in $AGY_BIN, on PATH, or at ~/.local/bin/agy',
    args: ['models'],
    // "id<TAB>Label" rows after a "Fetching available models..." line.
    parse: stdout =>
      lines(stdout).flatMap(row => {
        const [id, label] = row.split('\t')
        return id === undefined || label === undefined ? [] : [{ id, label }]
      }),
  },
}

const catalog = atom(
  { plugin: 'pstack-external-seats', key: 'catalog' } as const,
  {
    opencode: { status: 'idle' },
    pi: { status: 'idle' },
    cursor: { status: 'idle' },
    codex: { status: 'idle' },
    agy: { status: 'idle' },
  },
  { shape: 'catalog-3' },
)
const draft = atom(
  { plugin: 'pstack-external-seats', key: 'draft' } as const,
  { picked: null, pinned: [], filter: '', save: IDLE },
  { shape: 'draft-1' },
)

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
const sameSeats = (a: string[], b: string[]) => a.length === b.length && a.every((seat, n) => seat === b[n])

// Like the hook, a value with no entries means the plugin.json default.
// A seat keys its row, so each seat shows once.
async function seatsOf($: EngineInterface, value: string): Promise<string[]> {
  const seats = entries(value)
  if (seats.length > 0) return [...new Set(seats)]
  const manifest = JSON.parse(await $.fs.read(`${$.plugin.root}/.claude-plugin/plugin.json`))
  return [...new Set(entries(manifest.userConfig.external_models.default))]
}

async function readEnv($: EngineInterface): Promise<Env> {
  return {
    HOME: await $.env.get('HOME'),
    OPENCODE_BIN: await $.env.get('OPENCODE_BIN'),
    CURSOR_AGENT_BIN: await $.env.get('CURSOR_AGENT_BIN'),
    CODEX_BIN: await $.env.get('CODEX_BIN'),
    AGY_BIN: await $.env.get('AGY_BIN'),
  }
}

// The first candidate that starts is the one a seat runs, so its failure is the runner's failure.
async function fetchEntries($: EngineInterface, runner: Listed): Promise<Fetch> {
  const { candidates, missing, args, parse } = SOURCES[runner]
  for (const binary of candidates(await readEnv($))) {
    if (!binary) continue
    const run = await $.process.run([binary, ...args]).catch(() => undefined)
    if (run === undefined) continue
    if (run.exitCode !== 0) {
      const reason = lines(run.stderr)[0]
      const exited = `${binary} exited ${run.exitCode}`
      return { status: 'error', message: reason === undefined ? exited : `${exited}: ${reason}` }
    }
    let parsed: { id: string; label: string }[]
    try {
      parsed = parse(run.stdout)
    } catch (err) {
      return { status: 'error', message: `${binary} printed a list this pane cannot read: ${String(err)}` }
    }
    const listed = parsed
      .map(({ id, label }): Entry => ({ runner, id, label }))
      .filter(entry => ENTRY.test(seatOf(entry)))
    return { status: 'ok', entries: listed }
  }
  return { status: 'error', message: missing }
}

async function load($: EngineInterface, runner: Listed) {
  await update($, catalog, all => ({ ...all, [runner]: { status: 'loading' } }))
  const fetched = await fetchEntries($, runner)
  await update($, catalog, all => ({ ...all, [runner]: fetched }))
}

type View = { seats: string[]; save: Save; landed: boolean }

// `raw` is this activation's stored value and `stored` the seats it means. Both change only through
// the reload that a save or a /config edit causes.
function view(d: Draft, raw: string, stored: string[]): View {
  const picks = d.picked ?? stored
  // A save result applies only while the picks are the ones it wrote, so a press after a save shows Unsaved.
  const save = d.save.status !== 'idle' && d.save.value === picks.join(', ') ? d.save : IDLE
  // The reload can drop the save's handler before it records the result. The stored value
  // then shows the write landed.
  const landed = (save.status === 'saving' || save.status === 'saved') && save.value === raw
  // A landed save of no picks stored "", which the hook reads as the default seats.
  return { seats: landed ? stored : picks, save, landed }
}

// Save writes the picks, not the shown seats, so that after a landed save of no picks it writes "" again.
async function saveSeats($: EngineInterface, stored: string[]) {
  const value = ((await read($, draft)).picked ?? stored).join(', ')
  await update($, draft, (d): Draft => ({ ...d, save: { status: 'saving', value } }))
  const result = await $.config.set({ key: KEY, value })
  await update($, draft, (d): Draft => ({
    ...d,
    save: result.deny === undefined ? { status: 'saved', value } : { status: 'denied', value, reason: result.deny },
  }))
}

function changeText({ seats, save, landed }: View, stored: string[]): string {
  switch (save.status) {
    case 'denied':
      return `Save refused: ${save.reason}`
    case 'saving':
      return landed ? SAVED : 'Saving...'
    case 'saved':
      return SAVED
    case 'idle': {
      if (sameSeats(seats, stored)) return ''
      const added = seats.filter(seat => !stored.includes(seat)).length
      const removed = stored.filter(seat => !seats.includes(seat)).length
      return added + removed === 0 ? 'Unsaved: order changed' : `Unsaved: ${added} added, ${removed} removed`
    }
  }
}

function loadText(all: Catalog): string {
  return RUNNERS.flatMap(runner => {
    const fetch = all[runner]
    switch (fetch.status) {
      case 'ok':
        return []
      case 'error':
        return [`${runner} failed: ${fetch.message}`]
      default:
        return [`${runner} loading`]
    }
  }).join('   ')
}

// The seats line drops each seat's provider, as `opencode:glm-5.3-flash-free`.
function seatsLine(seats: string[]): string {
  if (seats.length === 0) return 'No seats picked. Save to use the default list.'
  return seats.map((seat, n) => `${n + 1} ${seat.replace(/:.*\//, ':')}`).join('  ')
}

export const register: Register = (on, options) => {
  const raw = typeof options.external_models === 'string' ? options.external_models : ''

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'seats', description: 'Pick the external seats on pstack panels' })
    return next(e)
  })

  // Picks the person has not saved stay for the next /seats.
  on('command.run', { command: 'seats' }, async $ => {
    const stored = await seatsOf($, raw)
    await update($, draft, d => {
      const { seats, landed } = view(d, raw, stored)
      return { ...d, filter: '', pinned: seats, save: landed ? d.save : IDLE }
    })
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
    const d = await read($, draft)
    const stored = await seatsOf($, raw)
    const shown = view(d, raw, stored)
    const dirty = !sameSeats(shown.seats, stored)

    const listed = RUNNERS.flatMap(runner => {
      const fetch = all[runner]
      return fetch.status === 'ok' ? fetch.entries.map(entry => ({ seat: seatOf(entry), label: entry.label })) : []
    })
    // A pinned seat keeps its row while its runner loads or fails, so pressing the row still removes it.
    const rows = [
      ...d.pinned.map(seat => listed.find(row => row.seat === seat) ?? { seat, label: '' }),
      ...listed.filter(row => !d.pinned.includes(row.seat)),
    ]
    const words = d.filter.toLowerCase().split(/\s+/).filter(word => word !== '')
    const matches = rows.filter(row => {
      const text = `${row.seat} ${row.label}`.toLowerCase()
      return words.every(word => text.includes(word))
    })
    const change = changeText(shown, stored)
    const loading = loadText(all)

    const toggle = (seat: string) =>
      update($, draft, x => {
        const { seats } = view(x, raw, stored)
        return { ...x, picked: seats.includes(seat) ? seats.filter(one => one !== seat) : [...seats, seat] }
      })
    const filterBy = (value: string) =>
      update($, draft, x => (x.filter === value ? x : { ...x, filter: value, pinned: view(x, raw, stored).seats }))

    // The engine keeps focus by position across redraws. Save, Revert, Reload, and the filter are
    // drawn in every state so that a press never shifts the rows below them under the focus.
    return (
      <Box flexDirection="column">
        <Text>
          <Text bold>Seats </Text>
          {seatsLine(shown.seats)}
        </Text>
        <Box columnGap={1}>
          <Button key="save" label="Save" variant={dirty ? 'primary' : undefined} onPress={() => saveSeats($, stored)} />
          <Button
            key="revert"
            label="Revert"
            dimColor={!dirty}
            onPress={() => update($, draft, x => ({ ...x, picked: null }))}
          />
          <Button
            key="reload"
            label="Reload"
            dimColor
            onPress={() => {
              for (const runner of RUNNERS) void load($, runner)
            }}
          />
          {change !== '' && <Text bold={dirty}>{change}</Text>}
          {loading !== '' && <Text dimColor>{loading}</Text>}
        </Box>
        {Input !== undefined && (
          <Input
            key="filter"
            label={`Filter ${matches.length}/${rows.length} `}
            placeholder="words, such as cursor grok high"
            value={d.filter}
            autoFocus
            onInput={filterBy}
            onSubmit={filterBy}
          />
        )}
        {matches.slice(0, SHOWN).map(({ seat, label }) => {
          const n = shown.seats.indexOf(seat)
          const runner = seat.slice(0, seat.indexOf(':') + 1)
          return (
            <Button key={`row-${seat}`} plain onPress={() => toggle(seat)}>
              {n < 0 ? '[ ] ' : `[${n + 1}] `}
              <Text dimColor>{runner}</Text>
              {seat.slice(runner.length)}
              <Text dimColor>{label === '' ? '' : ` ${label}`}</Text>
            </Button>
          )
        })}
        {matches.length > SHOWN && (
          <Text dimColor>{`${matches.length - SHOWN} more rows. Add words to the filter.`}</Text>
        )}
      </Box>
    )
  })
}
