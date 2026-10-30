// View -> element tree. The only module that imports Box, Text and Button. Two drawings of one View:
// - The terminal draws paint(view): one line is one row Box; a maximal run of adjacent runs that share a press key
//   and site is one plain Button with Text children; the rest are Text. A line whose key is set and whose runs name
//   no key of their own is one Button around the whole row.
// - Every other surface draws a proportional face and its own native button, which drops the colour, background and
//   strikethrough of the Texts inside it. So it lays the View out with flex boxes and counts no cells: each state
//   mark, chip and segment is a coloured Text or Box beside its Button, a step is a column of segment over name, the
//   board is two half-width columns, and a long text is cut with … by its Box instead of pushing the row wider.

import type { BoxProps, ButtonProps, Color, ElementConstructor, RenderSurface, TextProps } from 'claude-code'

import { MAX_MARKS, TASK_MARK, buttonId, countText, footerText, paint } from './board'
import type { Bar, Board, BoardRow, Column, Detail, Divider, Footer, Frame, Line, PressKey, Run, Style, TaskList, Title, View } from './board'
import { cols } from './cells'
import type { Key, StepState } from '../types'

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

/** The segment over a step's name on a graphical surface: the state as a background. */
const SEGMENT: Record<StepState, Color> = { done: 'success', skipped: 'subtle', current: 'text', todo: 'inactive' }

/** The styles a graphical surface keeps inside a Button: what its native button does not paint over. */
function inButton(style: Style): TextStyle {
  const { color: _color, backgroundColor: _background, strikethrough: _strike, ...kept } = STYLE[style]
  return kept
}

type Press = (key: Run['key']) => () => void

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
 * The tree for one view on the given surface. onPress gets the run's Key; 'close' goes to onClose instead and never
 * reaches press(). On the terminal the Button keys follow buttonKeys() in board.ts exactly, so a test that read the
 * frame can address the Button the owner would press. On every other surface the keys are the same but for the bar
 * segments (the names under them press), the agent chips (the description presses, as `@desc`), the playbook
 * prefix and the legend line, which are plain Texts there.
 */
export function draw(view: View, ui: Ui, onPress: (key: Key) => void, onClose: () => void, surface: RenderSurface): ReturnType<Ui['Box']> {
  const pressFor: Press = key => () => (key === 'close' ? onClose() : key === undefined ? undefined : onPress(key))
  return surface === 'terminal' ? terminal(paint(view), ui, pressFor) : boxes(view, ui, pressFor)
}

function terminal(frame: Frame, { Box, Text, Button }: Ui, pressFor: Press): ReturnType<Ui['Box']> {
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

function boxes(view: View, { Box, Text, Button }: Ui, pressFor: Press): ReturnType<Ui['Box']> {
  const open = view.detail?.key ?? null
  type Kids = ReturnType<Ui['Box'] | Ui['Text'] | Ui['Button']>[]
  const row = (kids: Kids, gap: 'xs' | 'sm' = 'xs') => (
    <Box flexDirection="row" alignItems="center" gap={gap}>
      {kids}
    </Box>
  )
  const spacer = () => <Box flexGrow={1} />
  /** A Box whose text is cut with … instead of pushing the row wider. */
  const cut = (kid: Kids[number]) => (
    <Box flexShrink={1} minWidth={0} overflow="hidden">
      {kid}
    </Box>
  )
  /** A Box that keeps its width, so the text in it never wraps however narrow the row gets. */
  const fixed = (kid: Kids[number]) => <Box flexShrink={0}>{kid}</Box>
  /** A rule that fills what is left of the row: one row of ━ that the Box clips, so no … ends it and it never wraps.
   *  It is the one part of its row that shrinks. */
  const rule = () => (
    <Box flexGrow={1} flexShrink={1} minWidth={0} height={1} overflow="hidden">
      <Text {...STYLE.faint} wrap="wrap">
        {'━'.repeat(240)}
      </Text>
    </Box>
  )
  /** A press target: the native button holding one Text with nothing a native button drops, underlined while its
   *  block is open (marked). dim is the Button's own dimColor, which survives. */
  type Opts = { wrap?: TextProps['wrap']; weight?: TextProps['weight']; dim?: boolean; marked?: boolean }
  const button = (id: string, key: PressKey, label: string, opts: Opts = {}) => (
    <Button key={id} plain onPress={pressFor(key)} {...(opts.dim ? { dimColor: true } : {})}>
      <Text {...(opts.wrap === undefined ? {} : { wrap: opts.wrap })} {...(opts.weight === undefined ? {} : { weight: opts.weight })} {...((opts.marked ?? key === open) ? SEL : {})}>
        {label}
      </Text>
    </Button>
  )
  /** A chip: the colour sits on a padded Box, since a desktop Text drops the spaces around its label and a native
   *  button paints over its own background. */
  const chipBox = (kid: Kids[number], backgroundColor: Color) => (
    <Box backgroundColor={backgroundColor} paddingX={1}>
      {kid}
    </Box>
  )
  const chip = (id: string, key: PressKey, label: string, backgroundColor: Color) => chipBox(button(id, key, label), backgroundColor)
  const mark = (style: Style) => {
    const { strikethrough: _strike, ...rest } = STYLE[style]
    return rest
  }

  const title = (t: Title) =>
    row([
      t.waiting ? <Text {...STYLE.loud}> ⏸ あなたの番 </Text> : <Text {...STYLE.run}>▶</Text>,
      ...(t.mark === null ? [] : [<Text {...(t.mark === 'done' ? STYLE.done : STYLE.faint)}>{t.mark === 'done' ? '✔' : '✕'}</Text>]),
      t.key === null ? <Text dimColor>{t.text}</Text> : cut(button('task@title', 'task', t.text, { wrap: 'truncate-end', weight: 'semibold' })),
    ])

  /** The playbook, then one column per step: a coloured segment over the name. A column grows by its name's cell
   *  count, so the segments keep the proportions the terminal gives them, and a name is never cut: the column
   *  cannot shrink under its Button, only its segment gives way. */
  const bar = (b: Bar) => (
    <Box flexDirection="row" alignItems="flex-start" gap="xs">
      {b.playbook === '' ? [] : [<Text {...STYLE.label}>{b.playbook}</Text>]}
      {b.steps.map(step => (
        <Box flexDirection="column" alignItems="center" flexGrow={cols(step.name)}>
          <Box width="100%" justifyContent="center" backgroundColor={SEGMENT[step.state]}>
            <Text {...STYLE.faint}>{step.state === 'skipped' ? '⊘' : ' '}</Text>
          </Box>
          {button(`${step.key}@name`, step.key, step.name, { ...(step.state === 'current' ? { weight: 'semibold' } : {}), dim: step.state === 'todo' || step.state === 'skipped' })}
        </Box>
      ))}
    </Box>
  )

  const list = (l: TaskList) => [
    row([
      <Text dimColor>回</Text>,
      <Box flexDirection="row">{l.rounds.map(n => <Text {...(n === l.round ? {} : STYLE.faint)}>▪</Text>)}</Box>,
      button('rounds@head', 'rounds', `第 ${l.round} 回のやること`, { dim: true }),
      <Text dimColor>{`${l.done}/${l.total}`}</Text>,
      spacer(),
      ...(l.allDone ? [fixed(<Text {...STYLE.done} wrap="truncate-end">✔すべて済み</Text>)] : []),
      fixed(button('steps@tail', 'steps', `記録 ${l.age}分前`, { wrap: 'truncate-end', dim: true })),
    ]),
    ...l.tasks.map(task => {
      const [glyph, style] = TASK_MARK[task.state]
      return row([
        task.loud ? <Text {...STYLE.loud}>{` ${glyph} `}</Text> : <Text {...mark(style)}>{glyph}</Text>,
        ...(task.ask ? [<Text {...STYLE.label}>あなた</Text>] : []),
        cut(button(task.key, task.key, task.text, { wrap: 'truncate-end', ...(task.state === 'now' ? { weight: 'semibold' } : {}), dim: task.done })),
      ])
    }),
    ...(l.tasks.length === 0 ? [row([<Text {...STYLE.faint}>まだない</Text>])] : []),
  ]

  const divider = (d: Divider | null) =>
    row([
      fixed(<Text {...STYLE.faint} wrap="truncate-end">実行</Text>),
      rule(),
      ...(d === null ? [] : [fixed(<Text {...STYLE.faint} wrap="truncate-end">{`${d.started} +${d.elapsed}分`}</Text>)]),
    ])

  /** One of the board's two halves. The right one starts with the │ between them, so the row never overflows. */
  const half = (kids: Kids, right: boolean) => (
    <Box width="50%" minWidth={0} overflow="hidden" flexDirection="row" alignItems="center" gap="xs">
      {right ? [<Text {...STYLE.bar}>│</Text>, ...kids] : kids}
    </Box>
  )
  const head = (c: Column): Kids => [
    <Text {...STYLE.label}>{c.label}</Text>,
    ...(c.count > 0 ? [<Text>{'▮'.repeat(Math.min(c.count, MAX_MARKS))}</Text>] : []),
    ...(c.count > MAX_MARKS ? [<Text dimColor>{`${c.count}`}</Text>] : []),
    ...(c.rebuilt ? [button('rebuilt@head', 'rebuilt', '復元')] : []),
  ]
  const cell = (r: BoardRow | undefined): Kids => {
    if (r === undefined) return []
    if (r.kind === 'empty') return [<Text {...STYLE.faint}>{r.text}</Text>]
    if (r.kind === 'counts') {
      const keys = [...new Set(r.counts.map(count => count.key))]
      return keys.map(key => button(`${key}@count`, key, countText(r.counts.filter(count => count.key === key))))
    }
    const { card } = r
    const seats = card.seats === null ? [] : [chip(`${card.seats.key}@board`, card.seats.key, `◇${card.seats.n}`, card.seats.running ? 'permission' : 'inactive')]
    if (card.kind === 'main') return [chip('activity@board', 'activity', 'main', card.running ? 'claude' : 'inactive'), ...seats]
    return [
      ...(card.nested ? [<Text {...STYLE.faint}>└</Text>] : []),
      chipBox(<Text color="inverseText">{card.chip}</Text>, card.running ? 'suggestion' : 'inactive'),
      <Text {...STYLE[card.running ? 'dim' : 'faint']}>{card.model}</Text>,
      ...seats,
      cut(button(`${card.key}@desc`, card.key, card.description, { wrap: 'truncate-end', dim: !card.running })),
    ]
  }
  const board = (b: Board) => {
    const rows = Math.max(b.done.rows.length, b.running.rows.length)
    return (
      <Box flexDirection="column" rowGap="xs">
        <Box flexDirection="row">
          {half(head(b.done), false)}
          {half(head(b.running), true)}
        </Box>
        {Array.from({ length: rows }, (_, i) => (
          <Box flexDirection="row">
            {half(cell(b.done.rows[i]), false)}
            {half(cell(b.running.rows[i]), true)}
          </Box>
        ))}
      </Box>
    )
  }

  const footer = (f: Footer) => {
    const text = footerText(f)
    return row([button('history@foot', 'history', `${text.history}${text.cancelled}`), button('decisions@foot', 'decisions', text.decisions), button('legend@foot', 'legend', text.legend), spacer(), button('close@foot', 'close', '閉じる')], 'sm')
  }

  /** A block line. Text to read is one Text of Texts, so it wraps as a paragraph; a line that presses is a Button of
   *  plain Texts, as on the terminal. */
  const detailLine = (line: Line) => {
    if (!line.runs.some(run => run.key !== undefined)) {
      if (line.key === undefined) return <Text>{line.runs.map(run => <Text {...STYLE[run.style]}>{run.text}</Text>)}</Text>
      return row([
        <Button key={line.key} plain onPress={pressFor(line.key)}>
          {line.runs.map(run => <Text {...inButton(run.style)}>{run.text}</Text>)}
        </Button>,
      ])
    }
    return (
      <Box flexDirection="row" flexWrap="wrap">
        {groups(line.runs).map(group =>
          group.id === undefined ? (
            group.runs.map(run => <Text {...STYLE[run.style]}>{run.text}</Text>)
          ) : (
            <Button key={group.id} plain onPress={pressFor(group.key)}>
              {group.runs.map(run => <Text {...inButton(run.style)}>{run.text}</Text>)}
            </Button>
          ),
        )}
      </Box>
    )
  }
  const detail = (d: Detail) => [
    row([<Text {...STYLE.faint}>━━ 詳細</Text>, rule()]),
    // Both header Buttons press the frame key again, which closes the block; only the footer's 閉じる closes the pane.
    row([button(`${d.key}@detail`, d.key, `▾ ${d.label}`, { weight: 'semibold', marked: false }), spacer(), button(`${d.key}@close`, d.key, '閉じる', { marked: false })]),
    ...d.lines.map(detailLine),
  ]

  return (
    <Box flexDirection="column">
      {title(view.title)}
      {view.bar === null ? [] : [bar(view.bar)]}
      {view.list === null ? [] : list(view.list)}
      {divider(view.divider)}
      {board(view.board)}
      <Text {...STYLE.faint}>{view.legend}</Text>
      {footer(view.footer)}
      {view.detail === null ? [] : detail(view.detail)}
    </Box>
  )
}
