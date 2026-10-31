// View -> element tree. The only module that imports Box, Text and Button. Two drawings of one View:
// - The terminal draws paint(view): one line is one row Box; a maximal run of adjacent runs that share a press key
//   and site is one plain Button with Text children; the rest are Text. A line whose key is set and whose runs name
//   no key of their own is one Button around the whole row.
// - Every other surface draws a proportional face and its own native button, which drops the colour, background and
//   strikethrough of the Texts inside it. So it lays the View out with flex boxes and counts no cells. A fixed shape
//   (a state mark, a chip, a step's strip, a rule) is an image from art.ts, which switches its own colours with the
//   scheme, since an image does not read the theme. A chip draws its name in the image; one that presses (main, ◇n,
//   復元) has a Button laid over it that shows nothing, since a Button holds only text. A shape is as wide as est()
//   guesses its words at caption size, the one text size here. The task list and the cards of each half are tables,
//   one column Box per column with every cell one height, so a column is as wide as its widest cell and its cells
//   line up across rows with no width measured. A long text is cut with … by its Box instead of pushing the row
//   wider.

import type { BoxProps, ButtonProps, ElementConstructor, RenderSurface, SvgProps, TextProps } from 'claude-code'

import { HLINE, ICON, LOUD, VLINE, badge, chip, chipWidth, dots, iconOf, outline, seat, strip, tag } from './art'
import type { Art } from './art'
import { MAX_MARKS, TASK_MARK, buttonId, elsewhereText, footerText, paint } from './board'
import type { Bar, Board, Card, Column, Count, Detail, Divider, Elsewhere, Footer, Frame, Line, PressKey, Run, Style, TaskList, Title, View } from './board'
import { cols } from './cells'
import type { Key } from '../types'

/** What draw() needs from $.ui.resolve(e): the three elements every surface carries, and Svg, which every surface
 *  but the terminal carries. */
export type Ui = {
  Box: ElementConstructor<BoxProps>
  Text: ElementConstructor<TextProps>
  Button: ElementConstructor<ButtonProps>
  Svg?: ElementConstructor<SvgProps>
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

/** The height of every table cell and of each board line beside the tables. A row lines up across columns only when
 *  every column gives it the same height, and an image, a Text and a native button differ on their own. */
const CELL = 1

/** The one text size on a graphical surface: every Text, inside a Button and in a block too. */
const CAPTION = { size: 'caption' } as const

/** The words of a Button laid over a chip: blank braille cells (U+2800), which draw nothing and still take a width. */
const BLANK = '\u2800'.repeat(40)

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
 * prefix and the legend line, which are plain Texts there; and each count is a Button of its own there, so a ▲
 * after a ◆ adds `changes@pr`.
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

function boxes(view: View, { Box, Text, Button, Svg }: Ui, pressFor: Press): ReturnType<Ui['Box']> {
  const open = view.detail?.key ?? null
  type Kids = ReturnType<Ui['Box'] | Ui['Text'] | Ui['Button']>[]
  type Kid = Kids[number]
  const text = (label: string, style: TextProps = {}) => (
    <Text {...CAPTION} {...style}>
      {label}
    </Text>
  )
  const row = (kids: Kids, gap: 'xs' | 'sm' = 'xs') => (
    <Box flexDirection="row" alignItems="center" gap={gap}>
      {kids}
    </Box>
  )
  /** Kids side by side with no gap, so an icon sits against the words it marks. */
  const tight = (kids: Kids) => (
    <Box flexDirection="row" alignItems="center" gap={0}>
      {kids}
    </Box>
  )
  const spacer = () => <Box flexGrow={1} />
  /** A Box whose text is cut with … instead of pushing the row wider. */
  const cut = (kid: Kid) => (
    <Box flexShrink={1} minWidth={0} overflow="hidden">
      {kid}
    </Box>
  )
  /** A Box that keeps its width, so the text in it never wraps however narrow the row gets. */
  const fixed = (kid: Kid) => <Box flexShrink={0}>{kid}</Box>
  /** An image, or on a surface without Svg the words it stands for. */
  const img = (art: Art) => (Svg === undefined ? text(art.alt) : <Svg source={art.source} alt={art.alt} width={art.width} height={art.height} />)
  /** A glyph the board paints, as its icon; one with no icon stays a Text. */
  const glyph = (mark: string) => {
    const art = iconOf(mark)
    return art === undefined ? text(mark) : img(art)
  }
  /** A shape with words laid over its middle: the image draws the shape and the pane the words. */
  const over = (shape: Art, top: Kid) => (
    <Box flexShrink={0}>
      {img(shape)}
      <Box position="absolute" top={0} left={0} right={0} bottom={0} flexDirection="row" justifyContent="center" alignItems="center">
        {top}
      </Box>
    </Box>
  )
  /** A chip that presses: its image, words and all, under a Button over the whole of it; a reader hears the chip's
   *  name from the image's alt. A native button draws its label, so this one has none, and is only as wide as its
   *  words, so they are blank cells longer than any chip. It draws … where it cuts them, so the Box over the chip
   *  runs past its right edge and the chip's own Box cuts the Button and its … there. */
  const pressable = (shape: Art, id: string, key: PressKey) => (
    <Box flexShrink={0} overflow="hidden">
      {img(shape)}
      <Box position="absolute" top={0} left={0} right={-4} bottom={0} flexDirection="row" alignItems="center">
        <Button key={id} plain onPress={pressFor(key)}>
          <Text {...CAPTION}>{BLANK}</Text>
        </Button>
      </Box>
    </Box>
  )
  /** A rule that fills what is left of the row: a line longer than any pane, cut by its Box. It is the one part of its
   *  row that shrinks. */
  const rule = () => (
    <Box flexGrow={1} flexShrink={1} minWidth={0} height={1} overflow="hidden" alignItems="center">
      {img(HLINE)}
    </Box>
  )
  /** A press target: the native button holding one Text with nothing a native button drops, underlined while its
   *  block is open (marked). dim is the Button's own dimColor, which survives. */
  type Opts = { wrap?: TextProps['wrap']; weight?: TextProps['weight']; dim?: boolean; marked?: boolean }
  const button = (id: string, key: PressKey, label: string, opts: Opts = {}) => (
    <Button key={id} plain onPress={pressFor(key)} {...(opts.dim ? { dimColor: true } : {})}>
      <Text {...CAPTION} {...(opts.wrap === undefined ? {} : { wrap: opts.wrap })} {...(opts.weight === undefined ? {} : { weight: opts.weight })} {...((opts.marked ?? key === open) ? SEL : {})}>
        {label}
      </Text>
    </Button>
  )
  /** One table cell: its kids in a row, CELL high. */
  const cell = (kids: Kids, props: BoxProps = {}) => (
    <Box flexDirection="row" alignItems="center" gap="xs" height={CELL} {...props}>
      {kids}
    </Box>
  )
  /** Rows of cells drawn as one column Box per column. A column is as wide as its widest cell and stretches every
   *  cell to that width, so the cells of a column start and end at the same x on every row, with no width measured.
   *  The last column takes the rest of the row and cuts its text with …. */
  const table = (rows: Kids[], rowGap?: 'xs') => {
    const n = rows[0]?.length ?? 0
    return (
      <Box flexDirection="row" columnGap="xs">
        {Array.from({ length: n }, (_, c) => (
          <Box flexDirection="column" alignItems="stretch" {...(rowGap === undefined ? {} : { rowGap })} {...(c < n - 1 ? { flexShrink: 0 } : { flexGrow: 1, flexShrink: 1, minWidth: 0, overflow: 'hidden' as const })}>
            {rows.map(r => r[c])}
          </Box>
        ))}
      </Box>
    )
  }

  /** ⏸ あなたの番 is the ⏸ bars and the words over the amber badge; ▶ otherwise. */
  const title = (t: Title) =>
    t.key === null
      ? row([text(t.text, { dimColor: true })])
      : row([
          t.status === 'waiting' ? over(badge('あなたの番'), row([img(LOUD.bars), text('あなたの番', { color: 'inverseText', weight: 'semibold' })])) : img(ICON['▶']),
          cut(button('task@title', 'task', t.text, { wrap: 'truncate-end', weight: 'semibold' })),
        ])

  /** One Button holding the line's words, as on the terminal, cut with … where the row ends. */
  const elsewhere = (e: Elsewhere) => row([cut(button('elsewhere', 'elsewhere', `▷ ${elsewhereText(e.n)}  ${e.title}  ${e.age}分前`, { wrap: 'truncate-end', dim: true }))])

  /** The playbook, then one column per step: its strip over its name, both as wide as the name and centred. A column
   *  grows by its name's cell count, so the steps keep the spacing the terminal gives them. A narrow pane takes room
   *  in the terminal's order with nothing measured: the playbook shrinks a thousand times faster than a step, so it
   *  is cut with … and then gone before any step gives way; then each column shrinks, cutting its strip and its
   *  name with …. */
  const bar = (b: Bar) => (
    <Box flexDirection="row" alignItems="flex-end" gap="xs">
      {b.playbook === '' ? [] : [<Box flexShrink={1000} minWidth={0} overflow="hidden">{text(b.playbook, { ...STYLE.label, wrap: 'truncate-end' })}</Box>]}
      {b.steps.map(step => (
        <Box flexDirection="column" alignItems="stretch" flexGrow={cols(step.name)} flexShrink={1} minWidth={0} overflow="hidden" gap="xs">
          <Box flexDirection="row" justifyContent="center" overflow="hidden">
            {img(strip(step.name, step.state))}
          </Box>
          <Box flexDirection="row" justifyContent="center">
            {cut(button(`${step.key}@name`, step.key, step.name, { wrap: 'truncate-end', ...(step.state === 'current' ? { weight: 'semibold' } : {}), dim: step.state === 'todo' || step.state === 'skipped' }))}
          </Box>
        </Box>
      ))}
    </Box>
  )

  /** The head, then one row per task: its mark, the あなた tag on the owner's tasks, and its text. The head leaves
   *  the mark and tag cells empty; its text cell holds the count and, pushed to the right end, the record's age. */
  const list = (l: TaskList) =>
    table([
      [
        cell([]),
        cell([]),
        cell([
          button('rounds@head', 'rounds', `第 ${l.round} 回のやること`, { dim: true }),
          text(`${l.done}/${l.total}`, { dimColor: true }),
          spacer(),
          ...(l.allDone ? [fixed(tight([img(ICON['✔']), text('すべて済み', { ...STYLE.done, wrap: 'truncate-end' })]))] : []),
          fixed(button('steps@tail', 'steps', `記録 ${l.age}分前`, { wrap: 'truncate-end', dim: true })),
        ]),
      ],
      ...l.tasks.map(task => [
        cell([task.loud ? img(LOUD.mark) : glyph(TASK_MARK[task.state][0])], { justifyContent: 'center' }),
        cell(task.ask ? [over(tag('あなた'), text('あなた'))] : []),
        cell([cut(button(task.key, task.key, task.text, { wrap: 'truncate-end', ...(task.state === 'now' ? { weight: 'semibold' } : {}), dim: task.done }))]),
      ]),
      ...(l.tasks.length === 0 ? [[cell([]), cell([]), cell([text('まだない', STYLE.faint)])]] : []),
    ])

  const divider = (d: Divider | null) =>
    row([
      fixed(text('実行', { ...STYLE.faint, wrap: 'truncate-end' })),
      rule(),
      ...(d === null ? [] : [fixed(text(`${d.started} +${d.elapsed}分`, { ...STYLE.faint, wrap: 'truncate-end' }))]),
    ])

  /** A card as a row of its half's table: the chip, the model with the seats chip, the description. main has only the
   *  chip and its seats, and both press. Every chip of a half is the given width; a nested one comes after its └. */
  const cardCells = (card: Card, width: number): Kids => {
    const seats = card.seats === null ? [] : [pressable(seat(card.seats.n, card.seats.running), `${card.seats.key}@board`, card.seats.key)]
    if (card.kind === 'main') return [cell([pressable(chip('main', width, card.running ? 'main' : 'grey'), 'activity@board', 'activity')]), cell(seats), cell([])]
    const shape = img(chip(card.chip, width, card.running ? 'agent' : 'grey'))
    return [
      cell(card.nested ? [img(ICON['└']), shape] : [shape]),
      cell([text(card.model, STYLE[card.running ? 'dim' : 'faint']), ...seats]),
      cell([cut(button(`${card.key}@desc`, card.key, card.description, { wrap: 'truncate-end', dim: !card.running }))]),
    ]
  }
  /** Each count as its icon against its number's Button. The first count of a key keeps the terminal's `@count`
   *  address; a later one of the same key (▲ after ◆) is `@pr`, so no two Buttons share one. */
  const counts = (all: readonly Count[]) => {
    const seen = new Set<Count['key']>()
    return all.map(count => {
      const site = seen.has(count.key) ? 'pr' : 'count'
      seen.add(count.key)
      return tight([img(ICON[count.glyph]), button(`${count.key}@${site}`, count.key, `${count.n}`)])
    })
  }
  /** A half's lines: the head, its cards as one table, then the line the View puts last (the counts, or what an
   *  empty half says), which spans the columns. */
  const half = (c: Column): Kids => {
    const cards = c.rows.flatMap(r => (r.kind === 'card' ? [r.card] : []))
    const width = chipWidth(cards.map(card => (card.kind === 'main' ? 'main' : card.chip)))
    return [
      cell([
        text(c.label, STYLE.label),
        ...(c.count > 0 ? [img(dots(Math.min(c.count, MAX_MARKS)))] : []),
        ...(c.count > MAX_MARKS ? [text(`${c.count}`, { dimColor: true })] : []),
        ...(c.rebuilt ? [pressable(outline('復元'), 'rebuilt@head', 'rebuilt')] : []),
      ]),
      ...(cards.length === 0 ? [] : [table(cards.map(card => cardCells(card, width)), 'xs')]),
      ...c.rows.flatMap(r => {
        if (r.kind === 'card') return []
        if (r.kind === 'empty') return [cell([text(r.text, STYLE.faint)])]
        return [cell(counts(r.counts))]
      }),
    ]
  }
  /** Two half-width columns of lines one cell high with the same gap. The right half's left edge is one standing line
   *  out of the flow, its Box spanning the half from top to bottom and cutting the line there, so the board is as tall
   *  as its lines and no taller; the half's lines start past it. */
  const board = (b: Board) => (
    <Box flexDirection="row">
      <Box width="50%" minWidth={0} overflow="hidden" flexDirection="column" alignItems="stretch" rowGap="xs">
        {half(b.done)}
      </Box>
      <Box width="50%" minWidth={0} overflow="hidden" flexDirection="row">
        <Box position="absolute" top={0} bottom={0} left={0} width={1} overflow="hidden">
          {img(VLINE)}
        </Box>
        <Box flexDirection="column" alignItems="stretch" rowGap="xs" flexGrow={1} minWidth={0} paddingLeft="sm">
          {half(b.running)}
        </Box>
      </Box>
    </Box>
  )

  /** LEGEND item by item: the icon of its first character against the rest as words. */
  const legend = (line: string) => (
    <Box flexDirection="row" alignItems="center" gap="sm" flexWrap="wrap">
      {line.split(' ').map(item => {
        const [first = '', ...rest] = [...item]
        return tight([glyph(first), text(rest.join(''), STYLE.faint)])
      })}
    </Box>
  )

  /** A footer item: the ▸ chevron against its Button, so the row starts at the left edge with the lines above it
   *  instead of inside the native button's padding. */
  const more = (id: string, key: PressKey, label: string) => tight([img(ICON['▸']), button(id, key, label.replace(/^▸ /, ''))])
  /** The items wrap in the room 閉じる leaves, and 閉じる keeps its width at the right end of the first line, as on the
   *  terminal, so a narrow pane never pushes out the one control that closes it. */
  const footer = (f: Footer) => {
    const words = footerText(f)
    return (
      <Box flexDirection="row" alignItems="flex-start" gap="sm">
        <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap="sm" flexGrow={1} flexShrink={1} minWidth={0}>
          {[more('history@foot', 'history', `${words.history}${words.cancelled}`), more('decisions@foot', 'decisions', words.decisions), more('legend@foot', 'legend', words.legend)]}
        </Box>
        {fixed(button('close@foot', 'close', '閉じる'))}
      </Box>
    )
  }

  /** A block line. Text to read is one Text of Texts, so it wraps as a paragraph; a line that presses is a Button of
   *  plain Texts, as on the terminal. */
  const runText = (run: Run, style: TextStyle) => (
    <Text {...CAPTION} {...style}>
      {run.text}
    </Text>
  )
  const detailLine = (line: Line) => {
    if (!line.runs.some(run => run.key !== undefined)) {
      if (line.key === undefined) return <Text {...CAPTION}>{line.runs.map(run => runText(run, STYLE[run.style]))}</Text>
      return row([
        <Button key={line.key} plain onPress={pressFor(line.key)}>
          {line.runs.map(run => runText(run, inButton(run.style)))}
        </Button>,
      ])
    }
    return (
      <Box flexDirection="row" flexWrap="wrap">
        {groups(line.runs).map(group =>
          group.id === undefined ? (
            group.runs.map(run => runText(run, STYLE[run.style]))
          ) : (
            <Button key={group.id} plain onPress={pressFor(group.key)}>
              {group.runs.map(run => runText(run, inButton(run.style)))}
            </Button>
          ),
        )}
      </Box>
    )
  }
  /** 詳細 and its rule, the header, and the block's lines, kept together with no gap between them. Both header Buttons
   *  press the frame key again, which closes the block; only the footer's 閉じる closes the pane. */
  const detail = (d: Detail) => (
    <Box flexDirection="column">
      {row([fixed(text('詳細', STYLE.faint)), rule()])}
      {row([button(`${d.key}@detail`, d.key, `▾ ${d.label}`, { weight: 'semibold', marked: false }), spacer(), button(`${d.key}@close`, d.key, '閉じる', { marked: false })])}
      {d.lines.map(detailLine)}
    </Box>
  )

  return (
    <Box flexDirection="column" gap="xs">
      {title(view.title)}
      {view.elsewhere === null ? [] : [elsewhere(view.elsewhere)]}
      {view.bar === null ? [] : [bar(view.bar)]}
      {view.list === null ? [] : [list(view.list)]}
      {divider(view.divider)}
      {board(view.board)}
      {legend(view.legend)}
      {footer(view.footer)}
      {view.detail === null ? [] : [detail(view.detail)]}
    </Box>
  )
}
