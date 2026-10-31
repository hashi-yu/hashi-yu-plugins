// The shell: atoms, the .audit poll, /track, and a ui.render that calls the pure board and hands the view to draw.
// Nothing here decides what the board shows. The observers that feed the activity atom live in observe.ts.

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import { NO_OPEN, board, press } from './board'
import { draw } from './draw'
import { ensureRebuilt, observe, readActivity } from './observe'
import { focusOf, parseTrack } from './record'
import type { Key, Open, Track } from '../types'

const PANE = 'pstack-track'
const AUDIT = '.audit'
const TICK_MS = 3000
const MIN_COLS = 40

const tracksAtom = atom({ plugin: 'pstack-track', key: 'tracks' } as const, [] as Track[], { shape: 'tracks-9' })
const openAtom = atom({ plugin: 'pstack-track', key: 'open' } as const, NO_OPEN as Open, { shape: 'open-1' })
const nowAtom = atom({ plugin: 'pstack-track', key: 'now' } as const, 0)
const auditDirAtom = atom({ plugin: 'pstack-track', key: 'auditDir' } as const, '')

// A hot reload cancels the old module's timers, so the pane's entry points restart it when missing.
let timer: { cancel: () => void } | undefined

/** Every tick while /track has been opened: re-read .audit into tracks and stamp now. */
async function refresh($: EngineInterface): Promise<void> {
  // The project root, not the cwd: a shell cd inside .audit moved the cwd and hid every file.
  const dir = `${await $.session.root()}/${AUDIT}`
  await update($, auditDirAtom, () => dir)
  const entries = await $.fs.list(dir).catch(() => [])
  const parsed: Track[] = []
  for (const entry of entries.filter(one => one.kind === 'file' && one.name.endsWith('.todo.md'))) {
    const text = await $.fs.read(`${dir}/${entry.name}`).catch(() => '')
    const track = parseTrack(entry.name, text, entry.mtimeMs)
    if (track !== undefined) parsed.push(track)
  }
  const at = await $.clock.now()
  await update($, tracksAtom, () => parsed)
  await update($, nowAtom, () => at)
}

function ensureTimer($: EngineInterface): void {
  if (timer === undefined) timer = $.clock.every(TICK_MS, () => void refresh($))
}

export const register: Register = on => {
  observe(on)

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'track', description: 'pstack がいま何のタスクのどの段階にいるかを図で表示する' })
    ensureRebuilt($)
    return next(e)
  })

  on('command.run', { command: 'track' }, async $ => {
    ensureTimer($)
    ensureRebuilt($)
    await refresh($)
    // No closeOnEscape: Escape hands the keys back and the pane stays up, so it can be watched while a turn runs.
    await $.ui.open({ id: PANE, title: 'pstack', focus: true, rows: 40, backgroundColor: 'transparent' })
    return { text: 'pstack の作業状況を開きました。' }
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    ensureTimer($)
    const ui = $.ui.resolve(e)
    const all = await read($, tracksAtom)
    const activity = await readActivity($)
    const open = await read($, openAtom)
    const now = await read($, nowAtom)
    const auditDir = await read($, auditDirAtom)
    const { shown: track, elsewhere } = focusOf(all, activity.records, auditDir)
    const view = board({ track, others: all.filter(one => one !== track), elsewhere, activity, width: Math.max(MIN_COLS, e.props.bodyColumns), open, now, auditDir })
    const onPress = (key: Key) =>
      void update($, openAtom, was => press(was, key, view.keys))
        // A frame key that just opened appends its block at the bottom; 'end' follows the tree as it grows.
        .then(next => (next.frame !== null && view.keys.has(key) ? $.ui.scroll({ in: PANE, to: 'end' }) : undefined))
        .catch(() => undefined)
    return draw(view, ui, onPress, () => void $.ui.close({ id: PANE }), e.surface)
  })
}
