// The scenes the pure board tests draw: a record (or none) beside an activity, as a session would have them. No
// engine import, so a script can draw them too (the terminal golden is written that way).

import { EMPTY, reduce } from '../hooks/activity'
import type { ActivityEvent } from '../hooks/activity'
import { NO_OPEN } from '../hooks/board'
import type { BoardInput } from '../hooks/board'
import { parseTrack } from '../hooks/record'
import type { Activity, AgentId, Open, ToolUseId, Track } from '../types'
import { ARENA, FEATURE, FEATURE_DONE, NOW, NO_ROUNDS, STOPPED_TWO_ROUNDS, THEIRS, THREE_ROUNDS, TWO_ROUNDS, record } from './fixtures'

export const parse = (name: string, text: string, mtime = NOW - 120_000): Track => parseTrack(name, text, mtime)!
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
  { kind: 'call.seen', toolUseId: tu('w1'), at: NOW - 70_000, by: id('a1'), tool: 'Write', text: 'Write hooks/board.ts' },
  { kind: 'write.seen', by: id('a1'), path: '/p/hooks/board.ts' },
])
const IDLE_AFTER = fold([{ kind: 'main.turn', at: NOW - 60_000, working: false }, start('a1', NOW - 500_000), end('a1', NOW - 100_000)])
const REPLAYED = fold([
  { ...start('r1', 0), at: null, origin: 'replayed' },
  { kind: 'agent.ended', agentId: id('r1'), at: null, durationMs: 12_000, reason: 'answer', answer: '前のセッションで終えた' },
  { kind: 'rebuilt', at: NOW, rows: 40, agents: 1, nestedDenied: 1 },
])

export type Scene = { name: string; track: Track | undefined; others: Track[]; elsewhere?: Track[]; activity: Activity }

const THEIRS_TRACK = parse('theirs.todo.md', THEIRS, NOW - 12 * 60_000)

export const SCENES: readonly Scene[] = [
  { name: 'empty', track: undefined, others: [], activity: IDLE_EMPTY },
  { name: 'feature busy', track: parse('f.todo.md', FEATURE), others: [parse('old.todo.md', record('昨日の調べもの', '2026-10-26 09:00'), NOW - 86_400_000)], activity: BUSY },
  { name: 'feature done idle', track: parse('f.todo.md', FEATURE_DONE), others: [], activity: IDLE_AFTER },
  { name: 'two rounds waiting', track: parse('t.todo.md', TWO_ROUNDS), others: [parse('s.todo.md', STOPPED_TWO_ROUNDS)], activity: IDLE_EMPTY },
  { name: 'three rounds working', track: parse('t.todo.md', THREE_ROUNDS), others: [], activity: WORKING },
  { name: 'no rounds replayed', track: parse('n.todo.md', NO_ROUNDS), others: [], activity: REPLAYED },
  { name: 'arena', track: parse('a.todo.md', ARENA), others: [], activity: BUSY },
  { name: 'another session', track: parse('f.todo.md', FEATURE), others: [THEIRS_TRACK], elsewhere: [THEIRS_TRACK], activity: WORKING },
  { name: 'nothing in progress', track: undefined, others: [parse('d.todo.md', record('済んだ調べもの', '2026-10-27 09:00'), NOW - 60_000), parse('s.todo.md', STOPPED_TWO_ROUNDS)], activity: IDLE_EMPTY },
]

export const input = (scene: Scene, width: number, open: Open = NO_OPEN): BoardInput => ({ track: scene.track, others: scene.others, elsewhere: scene.elsewhere ?? [], activity: scene.activity, width, open, now: NOW, auditDir: '/proj/.audit' })
