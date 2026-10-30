// Frame -> element tree. The only module that imports Box, Text and Button. One line is one row Box; a maximal run
// of adjacent runs that share a press key and site is one plain Button with Text children; the rest are Text. A line
// whose key is set and whose runs name no key of their own is one Button around the whole row.

import type { BoxProps, ButtonProps, ElementConstructor, TextProps } from 'claude-code'

import { buttonId } from './board'
import type { Frame, Key, Run, Style } from './board'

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

/**
 * The tree for one frame. onPress gets the run's Key; 'close' goes to onClose instead and never reaches press().
 * Button keys follow buttonKeys() in board.ts exactly, so a test that read the frame can address the Button the
 * owner would press.
 */
export function draw(frame: Frame, ui: Ui, onPress: (key: Key) => void, onClose: () => void): ReturnType<Ui['Box']> {
  const { Box, Text, Button } = ui
  const text = (run: Run) => <Text {...STYLE[run.style]} {...(run.sel ? SEL : {})}>{run.text}</Text>
  const pressFor = (key: Run['key']) => () => (key === 'close' ? onClose() : key === undefined ? undefined : onPress(key))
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
