// Frame -> element tree. The only module that imports Box, Text and Button. Two drawings of the same frame:
// - The terminal: one line is one row Box; a maximal run of adjacent runs that share a press key and site is one
//   plain Button with Text children; the rest are Text. A line whose key is set and whose runs name no key of their
//   own is one Button around the whole row.
// - Every other surface draws a proportional face and its own native button, which drops the colours of the Texts
//   inside it and pads between Buttons. So there every run sits in a Box of its own cell count holding a mono Text,
//   and a pressable group keeps only its label run inside the Button (see pressCells); the runs beside it stay Texts
//   with their colour.

import type { BoxProps, ButtonProps, ElementConstructor, RenderSurface, TextProps } from 'claude-code'

import { buttonId } from './board'
import type { Frame, Line, Run, Style } from './board'
import { cols } from './cells'
import type { Key } from '../types'

/** What draw() needs from $.ui.resolve(e): the three elements every surface carries. */
export type Ui = {
  Box: ElementConstructor<BoxProps>
  Text: ElementConstructor<TextProps>
  Button: ElementConstructor<ButtonProps>
}

export type TextStyle = Pick<TextProps, 'color' | 'backgroundColor' | 'dimColor' | 'weight' | 'strikethrough' | 'underline'>

/** Every Style named once. Theme keys, never hex, so the pane follows the theme. inverse is not used: it means
 *  focus. A pressed item (Run.sel) adds underline and semibold on top of its style. */
export const STYLE: Record<Style, TextStyle> = {
  text: {},
  dim: { dimColor: true },
  faint: { color: 'inactive' },
  bold: { weight: 'semibold' },
  label: { color: 'permission' },
  press: { color: 'suggestion' },
  bar: { dimColor: true },
  na: { color: 'inactive' },
  done: { color: 'success' },
  now: { weight: 'semibold' },
  todo: { color: 'inactive' },
  cancel: { color: 'inactive', strikethrough: true },
  nameSkip: { color: 'inactive', strikethrough: true },
  loud: { backgroundColor: 'warning', color: 'inverseText', weight: 'semibold' },
  askText: { color: 'warning' },
  run: { color: 'warning' },
  segDone: { color: 'success' },
  segSkip: { color: 'inactive' },
  segNow: { weight: 'semibold' },
  segTodo: { color: 'subtle' },
  chipMain: { backgroundColor: 'claude', color: 'inverseText' },
  chipMainDim: { backgroundColor: 'inactive', color: 'inverseText' },
  chipAgent: { backgroundColor: 'suggestion', color: 'inverseText' },
  chipAgentDim: { backgroundColor: 'inactive', color: 'inverseText' },
  chipSeat: { backgroundColor: 'permission', color: 'inverseText' },
  chipSeatDim: { backgroundColor: 'inactive', color: 'inverseText' },
  seat: { color: 'permission' },
}
export const SEL: TextStyle = { underline: true, weight: 'semibold' }

type Group = { id: string | undefined; key: Run['key']; runs: Run[] }

/** Adjacent runs sharing key and site, in order; a keyless run is a group of its own. */
function groups(runs: readonly Run[]): Group[] {
  const out: Group[] = []
  for (const run of runs) {
    const id = run.key === undefined ? undefined : buttonId(run)
    const last = out[out.length - 1]
    if (last !== undefined && id !== undefined && last.id === id) last.runs.push(run)
    else out.push({ id, key: run.key, runs: [run] })
  }
  return out
}

/** One cell of a graphical line: a run in a Box of its own width, and the Button around it when it is a group's label. */
type Cell = { run: Run; button?: { id: string; key: Run['key'] } }

/** A run no Button should hold: a bar segment (the name under it is the press target) or blank padding. */
const isDecor = (run: Run) => run.style.startsWith('seg') || run.text.trim() === ''

/** The cells of one pressable group. The last run that is not decor is the label and gets the group's Button; the
 *  runs beside it (a state mark, a chip, a blank) are Texts, so their colour survives a native button. A group of
 *  decor alone (a bar segment) has no Button. */
function pressCells(id: string, key: Run['key'], runs: readonly Run[]): Cell[] {
  let label = -1
  for (let i = runs.length - 1; i >= 0 && label < 0; i--) if (!isDecor(runs[i]!)) label = i
  return runs.map((run, i) => (i === label ? { run, button: { id, key } } : { run }))
}

/** The cells of one line. An empty run (a zero pad fit() kept) is dropped: it is never a label, and would be a
 *  width-0 Box. */
function cellsOf(line: Line): Cell[] {
  const cells = !line.runs.some(run => run.key !== undefined)
    ? line.key === undefined
      ? line.runs.map(run => ({ run }))
      : pressCells(line.key, line.key, line.runs)
    : groups(line.runs).flatMap(group => (group.id === undefined ? group.runs.map(run => ({ run })) : pressCells(group.id, group.key, group.runs)))
  return cells.filter(cell => cell.run.text !== '')
}

/**
 * The tree for one frame on the given surface. onPress gets the run's Key; 'close' goes to onClose instead and never
 * reaches press(). On the terminal the Button keys follow buttonKeys() in board.ts exactly, so a test that read the
 * frame can address the Button the owner would press. On every other surface the same keys name the label cell of
 * each group, and a group of decor alone (a bar segment) has none.
 */
export function draw(frame: Frame, ui: Ui, onPress: (key: Key) => void, onClose: () => void, surface: RenderSurface): ReturnType<Ui['Box']> {
  const { Box, Text, Button } = ui
  const pressFor = (key: Run['key']) => () => (key === 'close' ? onClose() : key === undefined ? undefined : onPress(key))
  if (surface !== 'terminal') {
    const cell = ({ run, button }: Cell) => {
      const sel = run.sel ? SEL : {}
      const width = cols(run.text)
      if (button === undefined) {
        return (
          <Box width={width} flexShrink={0}>
            <Text mono wrap="truncate-end" {...STYLE[run.style]} {...sel}>
              {run.text}
            </Text>
          </Box>
        )
      }
      // A native button draws its label in its own colour, so colour and background come off the Text; a background
      // moves to the Box, which is how a lone chip stays both coloured and pressable.
      const { color: _dropped, backgroundColor, ...kept } = STYLE[run.style]
      return (
        <Box width={width} flexShrink={0} {...(backgroundColor === undefined ? {} : { backgroundColor })}>
          <Button key={button.id} plain onPress={pressFor(button.key)}>
            <Text mono wrap="truncate-end" {...kept} {...sel}>
              {run.text}
            </Text>
          </Button>
        </Box>
      )
    }
    return (
      <Box flexDirection="column">
        {frame.lines.map(line => (
          <Box gap={0}>{cellsOf(line).map(cell)}</Box>
        ))}
      </Box>
    )
  }
  const text = (run: Run) => <Text {...STYLE[run.style]} {...(run.sel ? SEL : {})}>{run.text}</Text>
  return (
    <Box flexDirection="column">
      {frame.lines.map(line => {
        if (!line.runs.some(run => run.key !== undefined)) {
          const texts = line.runs.map(text)
          return line.key === undefined ? (
            <Box>{texts}</Box>
          ) : (
            <Box>
              <Button key={line.key} plain onPress={pressFor(line.key)}>
                {texts}
              </Button>
            </Box>
          )
        }
        return (
          <Box>
            {groups(line.runs).map(group =>
              group.id === undefined ? (
                group.runs.map(text)
              ) : (
                <Button key={group.id} plain onPress={pressFor(group.key)}>
                  {group.runs.map(text)}
                </Button>
              ),
            )}
          </Box>
        )
      })}
    </Box>
  )
}
