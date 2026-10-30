import { expect, test } from 'claude-code/testing'

import { CSS, HLINE, ICON, LOUD, PAINT, VLINE, badge, chip, chipWidth, dots, est, iconOf, outline, seat, strip, tag } from '../hooks/art'
import type { Art } from '../hooks/art'
import { LEGEND, TASK_MARK } from '../hooks/board'
import type { StepState } from '../types'

const STATES: StepState[] = ['done', 'skipped', 'current', 'todo']
const EVERY: Art[] = [
  ...Object.values(ICON),
  LOUD.mark,
  LOUD.bars,
  badge('あなたの番'),
  tag('あなた'),
  chip('main', 60, 'main'),
  chip('poteto', 60, 'agent'),
  chip('general', 60, 'grey'),
  seat(3, true),
  seat(12, false),
  outline('復元'),
  ...STATES.map(state => strip('確認', state)),
  dots('▪', ['plan', 'now']),
  dots('▮', ['now']),
  HLINE,
  VLINE,
]
const [DARK = '', LIGHT = ''] = CSS.split('@media (prefers-color-scheme: light)')

/** WCAG contrast of two #rrggbb colours. */
function contrast(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r = 0, g = 0, bl = 0] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

test('every task state and every legend symbol has an icon whose alt is the glyph the terminal paints there', () => {
  for (const [state, [glyph]] of Object.entries(TASK_MARK)) expect(iconOf(glyph)?.alt, state).toBe(glyph)
  for (const item of LEGEND.split(' ')) {
    const first = [...item][0] ?? ''
    expect(iconOf(first)?.alt, item).toBe(first)
  }
  expect(iconOf('x')).toBeUndefined()
  expect(iconOf('constructor')).toBeUndefined()
  for (const icon of Object.values(ICON)) expect([icon.width, icon.height]).toEqual([12, 12])
})

test('est grows with the label and counts a CJK character wider than a Latin one, and every shape is wider than the words laid over it', () => {
  expect(est('')).toBe(0)
  expect(est('main')).toBeLessThan(est('general'))
  expect(est('general')).toBeLessThan(est('general-purpose'))
  expect(est('あなた')).toBeGreaterThan(est('abc'))
  expect(est('a b')).toBeLessThan(est('abc'))
  for (const [shape, label] of [[badge('あなたの番'), 'あなたの番'], [tag('あなた'), 'あなた'], [outline('復元'), '復元'], [seat(12, false), '◇12']] as const) expect(shape.width, label).toBeGreaterThan(est(label))
  const names = ['main', 'poteto', 'general-purpose']
  for (const name of names) expect(chipWidth(names)).toBeGreaterThan(est(name))
  expect(chipWidth(['main'])).toBeLessThan(chipWidth(names))
})

test('every image is one svg document of its own size, carrying both schemes, and every class it paints with has a colour in each', () => {
  expect(CSS).toContain('@media (prefers-color-scheme: light)')
  for (const one of EVERY) {
    expect(one.source.startsWith(`<svg xmlns="http://www.w3.org/2000/svg" width="${one.width}" height="${one.height}" viewBox="0 0 ${one.width} ${one.height}">`), one.alt).toBe(true)
    expect(one.source.endsWith('</svg>'), one.alt).toBe(true)
    expect(one.source, one.alt).toContain(CSS)
    expect(one.source.length).toBeLessThanOrEqual(131072)
    expect(one.alt).not.toBe('')
    const body = one.source.slice(one.source.indexOf(CSS) + CSS.length)
    const classes = [...body.matchAll(/class="([^"]+)"/g)].map(match => match[1]!)
    expect(classes.length, one.alt).toBeGreaterThan(0)
    for (const name of classes) {
      expect(DARK, `${one.alt} ${name}`).toContain(`.${name}{`)
      expect(LIGHT, `${one.alt} ${name}`).toContain(`.${name}{`)
    }
  }
})

test('the ink of the marks turns from light to dark with the scheme, a running chip reads with dark or light words in both, and a done chip is grey under the default text', () => {
  expect(contrast(PAINT.now[0], '#000000')).toBeGreaterThan(12)
  expect(contrast(PAINT.now[1], '#FFFFFF')).toBeGreaterThan(12)
  for (const paint of ['agent', 'main', 'seat'] as const) {
    for (const colour of PAINT[paint]) {
      expect(contrast(colour, '#000000'), `${paint} ${colour} under black`).toBeGreaterThan(3)
      expect(contrast(colour, '#FFFFFF'), `${paint} ${colour} under white`).toBeGreaterThan(3)
    }
  }
  expect(PAINT.grey).toEqual(['#444441', '#D3D1C7'])
  expect(contrast(PAINT.grey[0], '#FFFFFF')).toBeGreaterThan(7)
  expect(contrast(PAINT.grey[1], '#000000')).toBeGreaterThan(7)
})

test('a strip is as wide as its name with room and says its state, and only a skipped one is hatched', () => {
  const strips = STATES.map(state => strip('段取り', state))
  expect(new Set(strips.map(one => one.alt)).size).toBe(STATES.length)
  for (const one of strips) {
    expect(one.width).toBeGreaterThan(est('段取り'))
    expect(one.height).toBe(5)
  }
  expect(strips.map(one => one.source.includes('url(#h)'))).toEqual([false, true, false, false])
})

test('dots draw one square per item and say the glyph once per item', () => {
  const three = dots('▪', ['plan', 'plan', 'now'])
  expect(three.alt).toBe('▪▪▪')
  expect([...three.source.matchAll(/<rect x=/g)]).toHaveLength(3)
  expect(three.width).toBeGreaterThan(dots('▪', ['plan', 'now']).width)
  expect(dots('▮', ['now', 'now']).alt).toBe('▮▮')
})
