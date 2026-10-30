// The fixed shapes of a graphical surface as SVG documents: the marks, badges, chips, step strips, dots and rules.
// Pure strings and sizes, no elements, so draw.tsx stays the one module that imports Box, Text and Button. An image
// does not read the theme, so every document carries both schemes' colours and switches them with
// prefers-color-scheme. A chip draws its name in the image (main, an agent, ◇n, 復元); the words laid over the
// badge and the あなた tag are the pane's own Text.

import type { StepState } from '../types'

/** An image: its document, its size in CSS pixels, and what it says to a reader that cannot see it. An icon's alt
 *  is the glyph the terminal paints in its place. */
export type Art = { source: string; width: number; height: number; alt: string }

/** Every colour by what it means, [dark scheme, light scheme]. A running chip is mid-bright in both schemes, so its
 *  white ink reads on it in either; a done chip's grey takes the marks' ink, light in the dark scheme. */
export const PAINT = {
  done: ['#97C459', '#3B6D11'],
  now: ['#F1EFE8', '#2C2C2A'],
  plan: ['#888780', '#888780'],
  faint: ['#888780', '#888780'],
  you: ['#85B7EB', '#185FA5'],
  youTag: ['#0C447C', '#E6F1FB'],
  label: ['#85B7EB', '#185FA5'],
  waiting: ['#EF9F27', '#EF9F27'],
  waitingInk: ['#412402', '#412402'],
  grey: ['#444441', '#D3D1C7'],
  agent: ['#7F77DD', '#7F77DD'],
  main: ['#D85A30', '#D85A30'],
  seat: ['#1D9E75', '#1D9E75'],
  line: ['#888780', '#888780'],
  ink: ['#FFFFFF', '#FFFFFF'],
} as const satisfies Record<string, readonly [string, string]>
export type Paint = keyof typeof PAINT

const rules = (scheme: 0 | 1) => Object.entries(PAINT).map(([name, pair]) => `.f-${name}{fill:${pair[scheme]}}.s-${name}{stroke:${pair[scheme]}}`).join('')
/** Class f-<paint> fills a shape and s-<paint> strokes it; the dark scheme unless the surface asks for light. */
export const CSS = `<style>${rules(0)}@media (prefers-color-scheme: light){${rules(1)}}</style>`

/** One SVG document of the given size in CSS pixels, with the scheme CSS before its body. */
export const doc = (width: number, height: number, body: string): string =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${CSS}${body}</svg>`

const art = (width: number, height: number, body: string, alt: string): Art => ({ source: doc(width, height, body), width, height, alt })

/** A label's width in CSS pixels at caption size (12px): a CJK character a full em, a space 0.35, anything else
 *  0.64. A guess that errs wide, so a shape never falls short of its words. */
export const est = (label: string): number =>
  Math.round([...label].reduce((w, ch) => w + 12 * ((ch.codePointAt(0) ?? 0) > 0x2e80 ? 1 : ch === ' ' ? 0.35 : 0.64), 0))

const check = (paint: Paint, weight: number) => `<path d="M2.5 6.3 L5 8.7 L9.6 3.6" class="s-${paint}" stroke-width="${weight}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`
const diamond = 'M6 1.8 L10.2 6 L6 10.2 L1.8 6 Z'
const bars = (paint: Paint) => `<rect x="3.6" y="3" width="1.7" height="6" rx="0.7" class="f-${paint}"/><rect x="6.7" y="3" width="1.7" height="6" rx="0.7" class="f-${paint}"/>`

/** The 12×12 icon of every glyph the board paints as a mark: the task states, the title's marks, the counts, the
 *  seats, a nested card's corner, the footer's chevron and the count mark ▮. */
const GLYPH = {
  '✓': check('done', 1.7),
  '✔': check('done', 2.1),
  '◉': '<circle cx="6" cy="6" r="4.8" class="s-now" stroke-width="1.3" fill="none"/><circle cx="6" cy="6" r="2.4" class="f-now"/>',
  '◷': '<circle cx="6" cy="6" r="4.8" class="s-plan" stroke-width="1.2" fill="none"/><path d="M6 3.4 V6 L7.9 7.2" class="s-plan" stroke-width="1.2" fill="none" stroke-linecap="round"/>',
  '⏸': '<rect x="3.4" y="2.8" width="1.9" height="6.4" rx="0.8" class="f-you"/><rect x="6.7" y="2.8" width="1.9" height="6.4" rx="0.8" class="f-you"/>',
  '✕': '<path d="M3.2 3.2 L8.8 8.8 M8.8 3.2 L3.2 8.8" class="s-faint" stroke-width="1.3" stroke-linecap="round"/>',
  '▶': '<path d="M3.6 2.2 L10 6 L3.6 9.8 Z" class="f-now"/>',
  '◆': `<path d="${diamond}" class="f-now"/>`,
  '▲': '<path d="M6 2 L10.4 10 H1.6 Z" class="f-now"/>',
  '●': '<circle cx="6" cy="6" r="4" class="f-label"/>',
  '◇': `<path d="${diamond}" class="s-faint" stroke-width="1.2" fill="none"/>`,
  '└': '<path d="M4 0.5 V6.5 H11" class="s-line" stroke-width="1.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  '▸': '<path d="M4.6 3.2 L7.6 6 L4.6 8.8" class="s-faint" stroke-width="1.3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>',
  '▮': '<rect x="3" y="3" width="6" height="6" rx="1.5" class="f-now"/>',
} as const
export type Glyph = keyof typeof GLYPH

export const ICON = Object.fromEntries(Object.entries(GLYPH).map(([glyph, body]) => [glyph, art(12, 12, body, glyph)])) as Record<Glyph, Art>

/** The icon of a glyph the board paints, or undefined for one that has none. */
export const iconOf = (glyph: string): Art | undefined => (Object.hasOwn(ICON, glyph) ? ICON[glyph as Glyph] : undefined)

/** The one strong mark, ⏸ on the owner's turn: in its amber square before a task, and its bars alone over the
 *  title's amber badge. */
export const LOUD = {
  mark: art(12, 12, `<rect width="12" height="12" rx="3" class="f-waiting"/>${bars('waitingInk')}`, '⏸'),
  bars: art(12, 12, bars('waitingInk'), '⏸'),
}

const pill = (width: number, height: number, paint: Paint) => `<rect width="${width}" height="${height}" rx="${Math.min(4, height / 2)}" class="f-${paint}"/>`

const ESCAPE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }
/** A label as words inside an 18-high shape, centred on x at caption size. A chip's name is the Agent call's, so it
 *  is escaped: one & would leave the document unreadable and the image blank. */
const words = (label: string, x: number, paint: Paint) =>
  `<text x="${x}" y="13" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="12" class="f-${paint}">${label.replace(/[&<>]/g, ch => ESCAPE[ch] ?? ch)}</text>`
/** The ink of a chip's words: white on a running chip's colour, the marks' ink on a done one's grey. */
const inkOn = (paint: Paint): Paint => (paint === 'grey' ? 'now' : 'ink')

/** The title's amber badge, room for the ⏸ bars and the label laid over it. */
export const badge = (label: string): Art => {
  const width = est(label) + 30
  return art(width, 18, pill(width, 18, 'waiting'), label)
}

/** The あなた tag before an owner's task. */
export const tag = (label: string): Art => {
  const width = est(label) + 12
  return art(width, 16, pill(width, 16, 'youTag'), label)
}

/** The width of the chips of one half: its widest name with room on both sides, so every chip there is one width. */
export const chipWidth = (labels: readonly string[]): number => Math.max(0, ...labels.map(est)) + 18

/** A card's chip with its name in the middle: grey once done, mid-bright while it runs. */
export const chip = (label: string, width: number, paint: 'grey' | 'agent' | 'main'): Art => art(width, 18, pill(width, 18, paint) + words(label, width / 2, inkOn(paint)), label)

/** The seats chip: its ◇ at the left and the number in the room after it, the ◇ in the number's ink while it runs. */
export const seat = (n: number, running: boolean): Art => {
  const width = est(`◇${n}`) + 14
  const paint = running ? 'seat' : 'grey'
  const mark = `<path d="M8 5 L12 9 L8 13 L4 9 Z" class="s-${running ? inkOn(paint) : 'faint'}" stroke-width="1.2" fill="none"/>`
  return art(width, 18, pill(width, 18, paint) + mark + words(`${n}`, (12 + width) / 2, inkOn(paint)), `◇${n}`)
}

/** An outlined chip with no fill and its words inside, for 復元 beside the 済み label. */
export const outline = (label: string): Art => {
  const width = est(label) + 14
  return art(width, 18, `<rect x="0.5" y="0.5" width="${width - 1}" height="17" rx="4" class="s-label" fill="none"/>${words(label, width / 2, 'label')}`, label)
}

const STRIP: Record<Exclude<StepState, 'skipped'>, Paint> = { done: 'done', current: 'now', todo: 'grey' }
const STEP_WORD: Record<StepState, string> = { done: '済み', skipped: '省いた', current: 'いま', todo: 'これから' }
const HATCH = '<defs><pattern id="h" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="4" class="f-faint"/></pattern></defs>'

/** A step's strip over its name: as wide as the name, its state as the fill, hatched when the step was skipped. */
export const strip = (name: string, state: StepState): Art => {
  const width = est(name) + 16
  const fill = state === 'skipped' ? 'fill="url(#h)"' : `class="f-${STRIP[state]}"`
  return art(width, 5, `${state === 'skipped' ? HATCH : ''}<rect width="${width}" height="5" rx="2.5" ${fill}/>`, STEP_WORD[state])
}

/** A row of n small squares, the ▮ marks that count the cards of a half. */
export const dots = (n: number): Art =>
  art(Math.max(1, n * 9 - 3), 12, Array.from({ length: n }, (_, i) => `<rect x="${i * 9}" y="3" width="6" height="6" rx="1.5" class="f-now"/>`).join(''), '▮'.repeat(n))

/** A rule longer than any pane, cut to its row by the Box that holds it; and the same standing up, cut to its half. */
export const HLINE = art(3000, 1, '<rect width="3000" height="1" class="f-line" fill-opacity="0.7"/>', '━')
export const VLINE = art(1, 3000, '<rect width="1" height="3000" class="f-line" fill-opacity="0.7"/>', '│')
