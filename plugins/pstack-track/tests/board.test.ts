import { expect, test } from 'claude-code/testing'

import { EMPTY } from '../hooks/activity'
import { CLOSE, NO_OPEN, board as view, buttonKeys, footerText, frameText, paint, press } from '../hooks/board'
import type { BoardInput, Frame } from '../hooks/board'
import { cols } from '../hooks/cells'
import type { Key, Open, Track } from '../types'
import { FEATURE, FEATURE_STEPS, NOTED, NOW, STOPPED, STOPPED_TWO_ROUNDS, THEIRS, TWO_ROUNDS, record } from './fixtures'
import { SCENES, input, parse } from './scenes'

/** The terminal frame of a scene: the view painted. */
const board = (one: BoardInput): Frame => paint(view(one))
const text = (frame: Frame) => frameText(frame)
const line = (frame: Frame, pattern: RegExp) => text(frame).find(one => pattern.test(one))

/** Closed, then each frame key opened alone, and when asked each key drawn inside that block opened in place. */
function everyOpen(scene: (typeof SCENES)[number], width: number, withInner: boolean): Open[] {
  const closed = board(input(scene, width))
  const out: Open[] = [NO_OPEN]
  for (const frame of closed.keys) {
    const open: Open = { frame, inner: [] }
    out.push(open)
    if (!withInner) continue
    const drawn = board(input(scene, width, open))
    const inner = new Set<Key>()
    for (const one of drawn.lines.slice(closed.lines.length)) for (const key of [one.key, ...one.runs.map(run => run.key)]) if (key !== undefined && key !== 'close' && !closed.keys.has(key)) inner.add(key)
    for (const key of inner) out.push({ frame, inner: [key] })
  }
  return out
}

test('from 40 to 120 columns, closed and with every detail open, no line runs past the pane and no Button key repeats', { timeoutMs: 30_000 }, () => {
  for (const scene of SCENES)
    for (let width = 40; width <= 120; width++)
      for (const open of everyOpen(scene, width, [40, 53, 80, 120].includes(width))) {
        const frame = board(input(scene, width, open))
        const wide = text(frame).filter(one => cols(one) > width)
        expect(wide, `${scene.name} at ${width} with ${JSON.stringify(open)}`).toEqual([])
        const keys = buttonKeys(frame)
        expect(keys.filter((key, i) => keys.indexOf(key) !== i), `${scene.name} at ${width} with ${JSON.stringify(open)}`).toEqual([])
      }
})

test('from 40 to 120 columns the footer ends its first line with a whole [閉じる], keeps every item whole, and takes a second line only when one does not hold it', () => {
  for (const scene of SCENES)
    for (let width = 40; width <= 120; width++) {
      const at = `${scene.name} at ${width}`
      const foot = board(input(scene, width)).lines.filter(one => one.runs.some(run => run.site === 'foot'))
      expect(foot[0]?.runs.at(-1), at).toMatchObject({ text: CLOSE, key: 'close' })
      expect(cols(foot[0]!.runs.map(run => run.text).join('')), at).toBe(width)
      const words = footerText(view(input(scene, width)).footer)
      const drawn = (key: string) => foot.flatMap(one => one.runs).filter(run => run.key === key).map(run => run.text).join('')
      expect([drawn('history'), drawn('decisions'), drawn('legend')], at).toEqual([`${words.history}${words.cancelled}`, words.decisions, words.legend])
      const oneLine = cols(`${words.history}${words.cancelled}  ${words.decisions}  ${words.legend} ${CLOSE}`) <= width
      expect(foot.length === 1, at).toBe(oneLine)
    }
})

test('on the closed frame each task of the latest round is drawn once, ◉ marks at most one, and あなたの番 shows exactly when a record is drawn and nobody works', () => {
  for (const scene of SCENES)
    for (const width of [40, 53, 80, 120]) {
      const lines = text(board(input(scene, width)))
      for (const task of scene.track?.rounds.at(-1)?.tasks ?? []) {
        const head = [...task.text].slice(0, 6).join('')
        expect(lines.filter(one => one.includes(head)), `${scene.name} ${task.text} at ${width}`).toHaveLength(1)
      }
      expect(lines.filter(one => /^ ◉ /.test(one)).length).toBeLessThanOrEqual(1)
      const waiting = scene.track !== undefined && !scene.activity.main.working && Object.values(scene.activity.agents).every(card => card.run.state === 'done')
      expect(lines.filter(one => one.includes('あなたの番')), `${scene.name} at ${width}`).toHaveLength(waiting ? 1 : 0)
    }
})

test('the task marks read ✓ ◉ ◷ ⏸ by state, and ⏸ loud only on the owner\'s turn', () => {
  const three = board(input(SCENES[4]!, 80))
  expect(line(three, /押した回の/)).toBe(' ◉ 押した回のやることだけを出す')
  expect(line(three, /ほかの回の見出し/)).toBe(' ◷ ほかの回の見出しを薄くする')
  expect(line(three, /回を切り替えて/)).toBe(' ⏸ あなた 回を切り替えて判断する')
  expect(three.lines.find(one => one.key === 'task:3:2')?.runs[1]?.style).toBe('label')
  const two = board(input(SCENES[3]!, 80))
  expect(line(two, /日本語の見出し/)).toBe(' ✓ 日本語の見出しと凡例を足す')
  expect(two.lines.find(one => one.key === 'task:2:1')?.runs[1]?.style).toBe('loud')
})

test('the list head names the round and its count, and ends with ✔すべて済み only when every step is ticked, then the record\'s age', () => {
  const open = line(board(input(SCENES[1]!, 80)), /^回 /) ?? ''
  expect(open).toMatch(/^回 ▪▪  第 2 回のやること 1\/2 +記録 2分前$/)
  expect(cols(open)).toBe(80)
  const done = line(board(input(SCENES[2]!, 80)), /^回 /) ?? ''
  expect(done).toMatch(/^回 ▪▪  第 2 回のやること 1\/2 +✔すべて済み  記録 2分前$/)
  expect(text(board(input(SCENES[2]!, 80)))[0]).toMatch(/^ ⏸ あなたの番 {2}細い幅のペイン/)
})

test('every step name sits under its own segment, and the playbook prefix shrinks at 49 columns and drops at 46', () => {
  const feature = SCENES[1]!
  for (const width of [40, 46, 49, 50, 80, 120]) {
    const frame = board(input(feature, width))
    const bar = frame.lines[1]!
    const names = frame.lines[2]!
    const span = (runs: typeof bar.runs, key: string) => {
      let at = 0
      for (const run of runs) {
        if (run.key === key) return [at, at + cols(run.text)] as const
        at += cols(run.text)
      }
      throw new Error(`${key} not drawn`)
    }
    FEATURE_STEPS.forEach((short, i) => {
      const [segFrom, segTo] = span(bar.runs, `step:${i + 1}`)
      const [nameFrom, nameTo] = span(names.runs, `step:${i + 1}`)
      expect(nameFrom, `${short} at ${width}`).toBeGreaterThanOrEqual(segFrom)
      expect(nameTo, `${short} at ${width}`).toBeLessThanOrEqual(segTo)
      if (width >= 50) expect(names.runs.find(run => run.key === `step:${i + 1}`)?.text).toBe(short)
    })
  }
  const prefixAt = (width: number) => text(board(input(feature, width)))[1]?.slice(0, 7)
  expect(prefixAt(50)).toBe('Feature')
  expect(prefixAt(49)).toBe('Featu… ')
  expect(prefixAt(46)).not.toMatch(/Feat/)
  const skipped = board(input(feature, 80)).lines[1]!.runs.find(run => run.key === 'step:2')
  expect(skipped?.text).toContain('⊘')
  expect(skipped?.style).toBe('segSkip')
})

test('the board puts running cards right and done cards left with the chip, the model and the description, nests under the launcher, and ends 済み with the counts', () => {
  const frame = board(input(SCENES[1]!, 80))
  const lines = text(frame)
  const head = lines.find(one => one.startsWith('済み')) ?? ''
  expect(head).toMatch(/^済み ▮ +│動いている ▮▮ *$/)
  expect(lines.find(one => one.includes(' Explore '))).toMatch(/^ Explore  haiku 参考になる実装を探す。.*… │ main +$/)
  expect(lines.find(one => one.includes(' poteto '))).toMatch(/^ ◆1 ▲1 ●1 +│ poteto  opus ◇2 a1 の仕事をする +$/)
  expect(lines.find(one => one.includes('└'))).toMatch(/^ {39} │└ general  sonnet a3 の仕事をする +$/)
  const rows = lines.filter(one => one.includes('│'))
  expect(rows.length).toBeGreaterThanOrEqual(4)
  for (const one of rows) expect(cols(one.slice(0, one.indexOf('│')))).toBe(40)
  for (const width of [40, 53, 120])
    for (const one of text(board(input(SCENES[1]!, width))).filter(one => one.includes('│'))) expect(cols(one.slice(0, one.indexOf('│'))), `${width}: ${one}`).toBe(Math.floor((width - 2) / 2) + 1)
  const desc = frame.lines.find(one => one.runs.some(run => run.text.includes('参考になる')))?.runs.find(run => run.text.includes('参考になる'))
  expect(desc?.style).toBe('dim')
  expect(buttonKeys(frame)).toEqual(expect.arrayContaining(['agent:a1@board', 'agent:a1@desc', 'seats:a1@board', 'agent:a3@board', 'activity@board', 'changes@count', 'activity@count']))
})

test('an empty .audit still draws the board, and the title says where it looked with no あなたの番', () => {
  const frame = board(input(SCENES[0]!, 80))
  expect(text(frame)[0]).toBe('◇ /proj/.audit に作業の記録 (*.todo.md) がありません')
  expect(line(frame, /^済み/)).toMatch(/^済み +│動いている +$/)
  expect(line(frame, /まだない/)).toBeUndefined()
  expect(line(frame, / main /)).toMatch(/^ main +│ なし +$/)
  expect(text(frame).at(-1)).toMatch(/^▸ ほかのタスク 0  ▸ 決めたこと 0  ▸ 記号 +\[閉じる\]$/)
})

test('with records but none in progress, the title says 何もない with no あなたの番, no step bar and no task list, and ほかのタスク counts them all', () => {
  const stopped = parse('s.todo.md', STOPPED_TWO_ROUNDS, NOW - 60_000)
  const finished = parse('d.todo.md', record('済んだ調べもの', '2026-10-27 09:00'), NOW)
  const nothing = { ...input(SCENES[0]!, 80), others: [finished, stopped] }
  const lines = text(board(nothing))
  expect(lines[0]).toBe('◇ 何もない  進んでいる作業はない')
  expect(lines.filter(one => one.includes('あなたの番'))).toEqual([])
  expect(lines.filter(one => /^回 |第 \d 回|詳しい表示/.test(one))).toEqual([])
  expect(lines.at(-1)).toMatch(/^▸ ほかのタスク 2 \(中止 1\)  ▸ 決めたこと 0  ▸ 記号 +\[閉じる\]$/)
})

test('in a 40-column pane a record ほかのタスク opens reads whole: a long title, path and task fold instead of being cut', () => {
  const long = 'ペインの幅を超える長いやることの本文で、終わりに結果と条件を書いておく (結果: 通った)'
  const title = 'とても長い題名の記録で、ほかのタスクの行では途中で切れてしまうもの'
  const stopped = parse('a-long-record-file-name.todo.md', STOPPED_TWO_ROUNDS.replace('# 作業の見える化 /track の試作', `# ${title}`).replace('- [ ] Operator: 詳しい表示を見て判断する', `- [ ] Operator: ${long}`), NOW - 60_000)
  const frame = board({ ...input(SCENES[0]!, 40), others: [stopped], open: { frame: 'history', inner: ['history/a-long-record-file-name.todo.md'] } })
  const lines = text(frame)
  expect(lines.filter(one => cols(one) > 40)).toEqual([])
  const read = lines.filter(one => one.startsWith('│ ')).map(one => one.slice(2).trim()).join('')
  for (const whole of [title, '.audit/a-long-record-file-name.todo.md', long]) expect(read.replace(/\s+/g, ''), whole).toContain(whole.replace(/\s+/g, ''))
})

test('an active record another session wrote shows under the title with how many there are and its minutes since it changed, and a press lists each one', () => {
  const scene = SCENES.find(one => one.name === 'another session')!
  const lines = text(board(input(scene, 80)))
  expect(lines[0]).toMatch(/^▶ 細い幅のペイン/)
  expect(lines[1]).toBe('▷ 別のセッションが進行中  別のセッションの作業  12分前')
  const older = parse('older.todo.md', THEIRS.replace('# 別のセッションの作業', '# もう 1 つの作業'), NOW - 60 * 60_000)
  expect(text(board({ ...input(scene, 80), elsewhere: [...scene.elsewhere!, older] }))[1]).toBe('▷ 別のセッションが進行中 2  別のセッションの作業  12分前')
  const open = board(input(scene, 80, { frame: 'elsewhere', inner: [] }))
  expect(open.lines.filter(one => one.key === 'history/theirs.todo.md').map(one => one.runs.map(run => run.text).join(''))).toEqual(['▷ 12:02 別のセッションの作業 試作'])
  const nothing = text(board({ ...input(scene, 80), track: undefined, others: [scene.track!, ...scene.others] }))
  expect(nothing.slice(0, 2)).toEqual(['◇ 何もない  進んでいる作業はない', '▷ 別のセッションが進行中  別のセッションの作業  12分前'])
})

test('a press on a record in ほかのタスク opens what it holds: the request, the purpose, the 中止 reason, the decisions, the steps with their notes, and every round with its tasks and their notes', () => {
  const stopped = parse('s.todo.md', NOTED.replace('全部日本語', `全部日本語\n${STOPPED}`), NOW - 60_000)
  const finished = parse('d.todo.md', record('済んだ調べもの', '2026-10-27 09:00'), NOW)
  const nothing = { ...input(SCENES[0]!, 80), others: [finished, stopped] }
  const history = board({ ...nothing, open: { frame: 'history', inner: [] } })
  expect(history.lines.filter(one => one.key === 'history/s.todo.md' || one.key === 'history/d.todo.md')).toHaveLength(2)
  const open = text(board({ ...nothing, open: { frame: 'history', inner: ['history/s.todo.md'] } }))
  expect(open).toEqual(expect.arrayContaining(['│ 記録 .audit/s.todo.md  1 分前に更新', '│ 依頼 pstack の動きを図で見せる mod を試作する', '│ 中止 README の手順に切り替えた (readme-setup)', '│ 決めたこと 文章でなく図で示す · 全部日本語', '│ 段 ✓範囲 ⊘参考 ✓作成 ✓比較 ◉確認 ○決定']))
  const at = (text: string) => open.indexOf(text)
  const read = ['│   1 範囲 decision: which figure shows what the session is doing.', '│   2 参考 skip: the operator set the direction.', '│ 第 1 回 12:02  やること 2/2', '│ 依頼 playbook トラッカーを試作する', '│ ✓ 試作の mod /track を作る', '│   メモ 記号のレールと木の 2 案。状況は .audit の記録から読む', '│ ✓ あなた 本番のセッションで /track を開いて判断する', '│   メモ あなた: 見ても何が何だか分からない', '│ 第 2 回 12:12  やること 1/2', '│ ✓ 日本語の見出しと凡例を足す', '│   メモ 見出しは「いま」と「次」にした', '│ ✕ あなた 詳しい表示を見て判断する']
  expect(read.map(at).every((i, n, all) => i >= 0 && (n === 0 || i > all[n - 1]!)), JSON.stringify(open)).toBe(true)
})

test('pressing a card opens its detail at the bottom with the model, the effort and the launcher, and a second press closes it', () => {
  const scene = SCENES[1]!
  const closed = board(input(scene, 80))
  const opened = press(NO_OPEN, 'agent:a1', closed.keys)
  expect(opened).toEqual({ frame: 'agent:a1', inner: [] })
  const frame = board(input(scene, 80, opened))
  const lines = text(frame)
  const rule = lines.findIndex(one => one.startsWith('━━ 詳細 '))
  expect(rule).toBe(closed.lines.length)
  expect(lines[rule + 1]).toMatch(/^▾ poteto opus a1 の仕事をする +\[閉じる\]$/)
  expect(lines.slice(rule)).toEqual(expect.arrayContaining(['model: opus (claude-opus-4-1) · effort: xhigh', 'poteto  動いている 8 分 経過', '▸ 書いたファイル 1 · commit 1']))
  expect(lines.slice(rule).some(one => /^起動したもの: main · \d\d:\d\d に起動$/.test(one))).toBe(true)
  expect(frame.lines.filter(one => one.runs.some(run => run.sel)).length).toBeGreaterThan(0)
  expect(press(opened, 'agent:a1', closed.keys)).toEqual(NO_OPEN)
  expect(press(opened, 'task', closed.keys)).toEqual({ frame: 'task', inner: [] })
  const inner = press(opened, 'agent:a1/files', closed.keys)
  expect(inner).toEqual({ frame: 'agent:a1', inner: ['agent:a1/files'] })
  const withFiles = text(board(input(scene, 80, inner)))
  expect(withFiles).toEqual(expect.arrayContaining(['│ 書いたファイル', '│ · /p/hooks/board.ts', '│ 1a2b3c4 表を足す']))
  expect(press(inner, 'agent:a1/files', closed.keys)).toEqual(opened)
})

test('the detail of an unknown-time card says so, a replayed card carries 復元 on the 済み head, and effort without a request reads 既定', () => {
  const scene = SCENES[5]!
  const closed = board(input(scene, 80))
  expect(line(closed, /^済み/)).toMatch(/^済み ▮ 復元 +│/)
  const lines = text(board(input(scene, 80, { frame: 'agent:r1', inner: [] })))
  expect(lines).toEqual(expect.arrayContaining(['model: opus (claude-opus-4-1) · effort: 既定', '起動したもの: main · 時刻 不明', 'poteto  済み 12 秒']))
  const rebuilt = text(board(input(scene, 80, { frame: 'rebuilt', inner: [] })))
  expect(rebuilt.join('').replace(/\s+/g, '')).toContain('子エージェントのtranscript1件')
})

test('the task detail carries the request, the purpose and the playbook, and the steps detail every step with its note', () => {
  const scene = SCENES[3]!
  const task = text(board(input(scene, 80, { frame: 'task', inner: [] })))
  expect(task).toEqual(expect.arrayContaining(['Prototype  /track の呼び名 試作', '依頼 pstack の動きを図で見せる mod を試作する', '目的 いま何のタスクのどの段階かを、ひと目で分かるようにする']))
  const steps = text(board(input(scene, 80, { frame: 'steps', inner: [] })))
  expect(steps.some(one => /^⊘ 2 参考  先行例を集める$/.test(one))).toBe(true)
  const step = text(board(input(scene, 80, { frame: 'step:2', inner: [] })))
  expect(step).toEqual(expect.arrayContaining(['2. Gather references when the design space is open.', 'メモ skip: the operator set the direction.']))
  const history = text(board(input(scene, 80, { frame: 'history', inner: [] })))
  expect(history.some(one => /^✕ 12:02 作業の見える化 \/track の試作 中止$/.test(one))).toBe(true)
})

const alone = (track: Track, width = 80): BoardInput => ({ track, others: [], elsewhere: [], activity: EMPTY, width, open: NO_OPEN, now: NOW, auditDir: '/proj/.audit' })

test('a heading that drops the word playbook or writes it in lower case draws the same step names, and an unknown name draws step numbers beside that name', () => {
  const bar = (paren: string) => view(alone(parse('f.todo.md', FEATURE.replace('(Feature playbook)', `(${paren})`)))).bar
  expect(bar('feature')).toEqual(bar('Feature playbook'))
  expect(bar('Feature')).toEqual(bar('Feature playbook'))
  const unknown = bar('Foo')
  expect([unknown?.playbook, unknown?.steps.map(step => step.name)]).toEqual(['Foo', ['1', '2', '3', '4', '5', '6', '7', '8']])
})

test('a record started before today dates the start on the 実行 line, and the line still fits 40 columns', () => {
  const overnight = parse('t.todo.md', TWO_ROUNDS.replace('開始: 2026-10-27 12:02', '開始: 2026-10-26 23:00').replace('### 第 1 回 12:02', '### 第 1 回 23:00').replace('### 第 2 回 12:12', '### 第 2 回 0:10'))
  expect(view(alone(overnight)).divider).toEqual({ started: '10/26 23:00', elapsed: 1140 })
  const divider = line(board(alone(overnight, 40)), /^━━ 実行/)!
  expect(divider).toMatch(/ 10\/26 23:00 \+1140分 ━━$/)
  expect(cols(divider)).toBe(40)
})
