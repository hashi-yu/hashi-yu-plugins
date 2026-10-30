import { expect, test } from 'claude-code/testing'

import { EMPTY, reduce } from '../hooks/activity'
import type { Activity, ActivityEvent, AgentId, ToolUseId } from '../hooks/activity'
import { NO_OPEN, board, buttonKeys, frameText, press } from '../hooks/board'
import type { BoardInput, Frame, Key, Open } from '../hooks/board'
import { cols } from '../hooks/cells'
import { parseTrack } from '../hooks/record'
import type { Track } from '../hooks/record'
import { ARENA, FEATURE, FEATURE_DONE, FEATURE_STEPS, NOW, NO_ROUNDS, STOPPED_TWO_ROUNDS, THREE_ROUNDS, TWO_ROUNDS, record } from './fixtures'

const parse = (name: string, text: string, mtime = NOW - 120_000): Track => parseTrack(name, text, mtime)!
const fold = (events: readonly ActivityEvent[]) => events.reduce(reduce, EMPTY)
const id = (s: string) => s as AgentId
const tu = (s: string) => s as ToolUseId

type Started = Extract<ActivityEvent, { kind: 'agent.started' }>
const start = (agentId: string, at: number, extra: Partial<Started> = {}): Started => ({
  kind: 'agent.started',
  toolUseId: tu(`tu-${agentId}`),
  agentId: id(agentId),
  at,
  parent: 'main',
  type: 'pstack:poteto-agent',
  name: null,
  model: 'claude-opus-4-1',
  description: `${agentId} の仕事をする`,
  prompt: 'Read the poteto-mode skill',
  background: true,
  resumed: false,
  origin: 'live',
  ...extra,
})
const end = (agentId: string, at: number): ActivityEvent => ({ kind: 'agent.ended', agentId: id(agentId), at, durationMs: 30_000, reason: 'answer', answer: `${agentId} を終えた` })
const seat = (toolUseId: string, at: number, parent: 'main' | AgentId = 'main'): ActivityEvent => ({ kind: 'seat.started', toolUseId: tu(toolUseId), at, parent, mode: 'write', entry: 'opencode:prov/model-x', runner: 'opencode', model: 'prov/model-x', effort: 'high', promptFile: `/w/${toolUseId}.txt`, origin: 'live' })

const IDLE_EMPTY = EMPTY
const WORKING = fold([{ kind: 'main.turn', at: NOW - 300_000, working: true }])
const BUSY = fold([
  { kind: 'main.turn', at: NOW - 600_000, working: true },
  { kind: 'agent.requested', toolUseId: tu('tu-a1'), at: NOW - 500_000, parent: 'main', effort: 'xhigh', requestedModel: 'opus', description: 'a1 の仕事をする', prompt: 'Read the poteto-mode skill' },
  start('a1', NOW - 500_000),
  start('a2', NOW - 400_000, { type: 'Explore', model: 'claude-haiku-4-5', description: '参考になる実装を探す。とても長い説明文がここに続いて、札の幅を超える' }),
  start('a3', NOW - 300_000, { parent: id('a1'), type: 'general-purpose', model: 'claude-sonnet-4-5' }),
  seat('s1', NOW - 499_000),
  seat('s2', NOW - 498_000),
  end('a2', NOW - 200_000),
  { kind: 'commit.seen', toolUseId: tu('c1'), at: NOW - 100_000, by: id('a1'), sha: '1a2b3c4', branch: 'main', subject: '表を足す' },
  { kind: 'pr.seen', toolUseId: tu('p1'), at: NOW - 90_000, by: 'main', number: 12, url: 'https://x/pull/12', action: 'created' },
  { kind: 'skill.seen', toolUseId: tu('k1'), at: NOW - 80_000, by: 'main', skill: 'pstack:unslop', args: null },
  { kind: 'call.seen', toolUseId: tu('w1'), at: NOW - 70_000, by: id('a1'), tool: 'Write', text: 'Write hooks/board.ts', written: '/p/hooks/board.ts' },
])
const IDLE_AFTER = fold([{ kind: 'main.turn', at: NOW - 60_000, working: false }, start('a1', NOW - 500_000), end('a1', NOW - 100_000)])
const IDLE_AGENT_RUNNING = fold([{ kind: 'main.turn', at: NOW - 60_000, working: false }, start('a1', NOW - 500_000)])
const REPLAYED = fold([
  { ...start('r1', 0), at: null, origin: 'replayed' },
  { kind: 'agent.ended', agentId: id('r1'), at: null, durationMs: 12_000, reason: 'answer', answer: '前のセッションで終えた' },
  { kind: 'rebuilt', at: NOW, rows: 40, agents: 1, nestedDenied: 1 },
])

const SCENES: readonly { name: string; track: Track | undefined; others: Track[]; activity: Activity }[] = [
  { name: 'empty', track: undefined, others: [], activity: IDLE_EMPTY },
  { name: 'feature busy', track: parse('f.todo.md', FEATURE), others: [parse('old.todo.md', record('昨日の調べもの', '2026-10-26 09:00'), NOW - 86_400_000)], activity: BUSY },
  { name: 'feature done idle', track: parse('f.todo.md', FEATURE_DONE), others: [], activity: IDLE_AFTER },
  { name: 'two rounds waiting', track: parse('t.todo.md', TWO_ROUNDS), others: [parse('s.todo.md', STOPPED_TWO_ROUNDS)], activity: IDLE_EMPTY },
  { name: 'three rounds working', track: parse('t.todo.md', THREE_ROUNDS), others: [], activity: WORKING },
  { name: 'no rounds replayed', track: parse('n.todo.md', NO_ROUNDS), others: [], activity: REPLAYED },
  { name: 'arena', track: parse('a.todo.md', ARENA), others: [], activity: BUSY },
  { name: 'stopped shown', track: parse('s.todo.md', STOPPED_TWO_ROUNDS), others: [], activity: IDLE_EMPTY },
]

const input = (scene: (typeof SCENES)[number], width: number, open: Open = NO_OPEN): BoardInput => ({ track: scene.track, others: scene.others, activity: scene.activity, width, open, now: NOW, auditDir: '/proj/.audit' })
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

test('on the closed frame each task of the latest round is drawn once, ◉ marks at most one, and あなたの番 shows exactly when nobody works', () => {
  for (const scene of SCENES)
    for (const width of [40, 53, 80, 120]) {
      const lines = text(board(input(scene, width)))
      for (const task of scene.track?.rounds.at(-1)?.tasks ?? []) {
        const head = [...task.text].slice(0, 6).join('')
        expect(lines.filter(one => one.includes(head)), `${scene.name} ${task.text} at ${width}`).toHaveLength(1)
      }
      expect(lines.filter(one => /^ ◉ /.test(one)).length).toBeLessThanOrEqual(1)
      const waiting = !scene.activity.main.working && Object.values(scene.activity.agents).every(card => card.run.state === 'done')
      expect(lines.filter(one => one.includes(' ⏸ あなたの番 ')), `${scene.name} at ${width}`).toHaveLength(waiting ? 1 : 0)
    }
})

test('the task marks read ✓ ◉ ◷ ⏸ by state, ⏸ loud only on the owner\'s turn, and ✕ in a stopped record', () => {
  const three = board(input(SCENES[4]!, 80))
  expect(line(three, /押した回の/)).toBe(' ◉ 押した回のやることだけを出す')
  expect(line(three, /ほかの回の見出し/)).toBe(' ◷ ほかの回の見出しを薄くする')
  expect(line(three, /回を切り替えて/)).toBe(' ⏸ あなた 回を切り替えて判断する')
  expect(three.lines.find(one => one.key === 'task:3:2')?.runs[1]?.style).toBe('label')
  const two = board(input(SCENES[3]!, 80))
  expect(line(two, /日本語の見出し/)).toBe(' ✓ 日本語の見出しと凡例を足す')
  expect(two.lines.find(one => one.key === 'task:2:1')?.runs[1]?.style).toBe('loud')
  const stopped = board(input(SCENES[7]!, 80))
  expect(line(stopped, /詳しい表示を見て/)).toBe(' ✕ あなた 詳しい表示を見て判断する')
  expect(stopped.lines[0]?.runs.find(run => run.text.includes('作業の見える化'))?.style).toBe('cancel')
  expect(text(stopped)[0]).toContain('✕ 作業の見える化 /track の試作')
})

test('the list head names the round and its count, and ends with ✔すべて済み only when every step is ticked, then the record\'s age', () => {
  const open = line(board(input(SCENES[1]!, 80)), /^回 /) ?? ''
  expect(open).toMatch(/^回 ▪▪  第 2 回のやること 1\/2 +記録 2分前$/)
  expect(cols(open)).toBe(80)
  const done = line(board(input(SCENES[2]!, 80)), /^回 /) ?? ''
  expect(done).toMatch(/^回 ▪▪  第 2 回のやること 1\/2 +✔すべて済み  記録 2分前$/)
  expect(text(board(input(SCENES[2]!, 80)))[0]).toMatch(/^ ⏸ あなたの番 {2}細い幅のペイン/)
  const finished = parse('d.todo.md', record('今日の調べもの', '2026-10-27 09:00'))
  const frame = board({ ...input(SCENES[2]!, 80), track: finished })
  expect(text(frame)[0]).toBe(' ⏸ あなたの番  ✔ 今日の調べもの')
  expect(line(frame, /^回 /)).toMatch(/✔すべて済み  記録 2分前$/)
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

test('an empty .audit still draws the board, and the title says where it looked', () => {
  const frame = board(input(SCENES[0]!, 80))
  expect(text(frame)[0]).toBe(' ⏸ あなたの番  ◇ /proj/.audit に作業の記録 (*.todo.md) がありません')
  expect(line(frame, /^済み/)).toMatch(/^済み +│動いている +$/)
  expect(line(frame, /まだない/)).toBeUndefined()
  expect(line(frame, / main /)).toMatch(/^ main +│ なし +$/)
  expect(text(frame).at(-1)).toMatch(/^▸ ほかのタスク 0  ▸ 決めたこと 0  ▸ 記号 +\[閉じる\]$/)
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
