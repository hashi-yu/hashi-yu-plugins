import { expect, test } from 'claude-code/testing'
import type { SessionMessage, ToolCallResult } from 'claude-code'

import { CAP, EMPTY, bashResult, callSeen, chipOf, modelAlias, reduce, replay, seatArgv, seatsBeside, started, writeResult } from '../hooks/activity'
import type { ActivityEvent } from '../hooks/activity'
import type { Activity, ActorId, AgentId, ToolUseId } from '../types'

const NOW = new Date(2026, 9, 30, 15, 0).getTime()
const A1 = 'a1' as AgentId
const TU1 = 'tu1' as ToolUseId
const TU2 = 'tu2' as ToolUseId

const fold = (events: readonly ActivityEvent[], from: Activity = EMPTY) => events.reduce(reduce, from)

const request: ActivityEvent = { kind: 'agent.requested', toolUseId: TU1, at: NOW, parent: 'main', effort: 'xhigh', requestedModel: 'opus', description: '表を埋める', prompt: 'Read the skill' }
const start: ActivityEvent = { kind: 'agent.started', toolUseId: TU1, agentId: A1, at: NOW + 1000, parent: 'main', type: 'pstack:poteto-agent', name: null, model: 'claude-opus-4-1', description: '表を埋める', prompt: 'Read the skill', background: true, resumed: false, origin: 'live' }
const end: ActivityEvent = { kind: 'agent.ended', agentId: A1, at: NOW + 60_000, durationMs: 59_000, reason: 'answer', answer: '埋めた' }
/** A second run of A1: its request, its resumed start and its end. */
const request2: ActivityEvent = { ...request, toolUseId: TU2, at: NOW + 119_000, effort: 'high', description: '表を直す', prompt: 'Fix the table' }
const resumed: ActivityEvent = { ...start, toolUseId: TU2, at: NOW + 120_000, model: 'claude-sonnet-4-5', description: '表を直す', prompt: 'Fix the table', resumed: true }
const end2: ActivityEvent = { ...end, at: NOW + 180_000, answer: '直した' }

function permutations<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [[...items]]
  return items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map(rest => [item, ...rest]))
}

test('request, start and end give one card whatever order they arrive in, with no pending entry left', () => {
  const expected = fold([request, start, end])
  const card = expected.agents[A1]
  expect(card?.run).toEqual({ state: 'done', endedAt: NOW + 60_000, durationMs: 59_000, reason: 'answer', report: '埋めた', reportChars: 3 })
  expect([card?.effort, card?.startedAt, card?.type, card?.brief]).toEqual(['xhigh', NOW + 1000, 'pstack:poteto-agent', 'Read the skill'])
  expect(expected.pending).toEqual({})
  for (const order of permutations([request, start, end])) expect(fold(order)).toEqual(expected)
})

test('a start with no request makes a card whose effort is unknown, and the same event twice changes nothing', () => {
  const once = fold([start])
  expect(once.agents[A1]?.effort).toBeNull()
  expect(once.agents[A1]?.run).toEqual({ state: 'running' })
  expect(fold([start], once)).toEqual(once)
  expect(fold([start, end, end])).toEqual(fold([start, end]))
})

test('a resumed start reopens a done card and its next end closes it, while a plain late start does not reopen', () => {
  const resumed: ActivityEvent = { ...start, at: NOW + 120_000, resumed: true }
  const again: ActivityEvent = { ...end, at: NOW + 180_000, answer: '直した' }
  const reopened = fold([start, end, resumed])
  expect(reopened.agents[A1]?.run).toEqual({ state: 'running' })
  expect(reopened.agents[A1]?.startedAt).toBe(NOW + 120_000)
  const closed = fold([again], reopened)
  expect(closed.agents[A1]?.run).toMatchObject({ state: 'done', report: '直した' })
  expect(fold([end, start]).agents[A1]?.run.state).toBe('done')
})

test('an agent\'s write and call recorded before its start still reach its card, in any order and through a stub its end made first', () => {
  const call: ActivityEvent = { kind: 'call.seen', toolUseId: 'w1' as ToolUseId, at: NOW + 2000, by: A1, tool: 'Write', text: 'Write /w/a.ts' }
  const write: ActivityEvent = { kind: 'write.seen', by: A1, path: '/w/a.ts' }
  const inOrder = fold([start, call, write])
  expect(inOrder.agents[A1]).toMatchObject({ written: ['/w/a.ts'], lastCall: { at: NOW + 2000, text: 'Write /w/a.ts' } })
  for (const order of permutations([start, call, write])) expect(fold(order), order.map(ev => ev.kind).join(' ')).toEqual(inOrder)
  expect(fold([write, call, end, start]).agents[A1]).toMatchObject({ written: ['/w/a.ts'], lastCall: { at: NOW + 2000, text: 'Write /w/a.ts' }, run: { state: 'done' } })
})

test('the earlier run\'s end recorded after the resumed start leaves the resumed run going, as in order, and that run\'s own end closes it', () => {
  const inOrder = fold([start, end, resumed])
  expect(inOrder.agents[A1]?.run).toEqual({ state: 'running' })
  expect(fold([start, resumed, end])).toEqual(inOrder)
  expect(fold([start, resumed, end, end2]).agents[A1]?.run).toMatchObject({ state: 'done', report: '直した' })
})

test('writes and calls by agents that never get a card (a workflow agent, a teammate, a refused launch) draw no card, and only the latest few are kept', () => {
  const ids = Array.from({ length: 30 }, (_, i) => `w${i}` as AgentId)
  const after = fold(ids.flatMap((id): ActivityEvent[] => [{ kind: 'write.seen', by: id, path: `/w/${id}.ts` }, { kind: 'call.seen', toolUseId: `c-${id}` as ToolUseId, at: NOW, by: id, tool: 'Write', text: `Write /w/${id}.ts` }]))
  expect(after.agents).toEqual({})
  expect(fold([{ ...start, agentId: ids[29]! }], after).agents[ids[29]!]?.written).toEqual(['/w/w29.ts'])
  expect(fold([{ ...start, agentId: ids[0]! }], after).agents[ids[0]!]?.written).toEqual([])
})

test('a live start of a launch the rebuild already replayed as done makes it run, in either order, and its live end still closes it', () => {
  const replayedStart: ActivityEvent = { ...start, at: null, origin: 'replayed' }
  const replayedEnd: ActivityEvent = { ...end, at: null, durationMs: null, reason: 'unknown', answer: '' }
  const rebuiltFirst = fold([replayedStart, replayedEnd, start])
  expect(rebuiltFirst.agents[A1]).toMatchObject({ run: { state: 'running' }, startedAt: NOW + 1000, origin: 'live' })
  expect(fold([start, replayedStart, replayedEnd]).agents[A1]?.run).toEqual({ state: 'running' })
  expect(fold([end], rebuiltFirst).agents[A1]?.run).toMatchObject({ state: 'done', report: '埋めた' })
  // A live end stored before that live start is this run's, so the card stays done.
  expect(fold([replayedStart, replayedEnd, end, start]).agents[A1]?.run).toMatchObject({ state: 'done', report: '埋めた' })
})

test('a resumed run takes its own call\'s toolUseId, description, brief, model and effort and ends with its own report, wherever its request lands', () => {
  const first = fold([request, start, end])
  const orders = [[request2, resumed, end2], [resumed, request2, end2], [resumed, end2, request2]]
  const again = fold(orders[0]!, first)
  expect(again.agents[A1]).toMatchObject({ toolUseId: TU2, description: '表を直す', brief: 'Fix the table', model: 'claude-sonnet-4-5', effort: 'high', type: 'pstack:poteto-agent', startedAt: NOW + 120_000, run: { state: 'done', report: '直した' } })
  expect(again.pending).toEqual({})
  for (const order of orders) expect(fold(order, first)).toEqual(again)
  // A resume that brings no words of its own keeps the ones of the run before it.
  const bare: ActivityEvent = { ...start, toolUseId: TU2, at: NOW + 120_000, description: '', prompt: '', resumed: true }
  expect(fold([bare], first).agents[A1]).toMatchObject({ toolUseId: TU2, description: '表を埋める', brief: 'Read the skill', model: 'claude-opus-4-1', effort: 'xhigh', run: { state: 'running' } })
})

test('a resumed run whose end is stored before its start stays done with that end\'s report, and every order of its request, start and end lands on one card', () => {
  const first = fold([request, start, end])
  const endFirst = fold([end2, resumed], first).agents[A1]
  expect(endFirst?.run).toMatchObject({ state: 'done', endedAt: NOW + 180_000, report: '直した' })
  expect(endFirst?.startedAt).toBe(NOW + 120_000)
  expect(fold([request2, resumed], first).agents[A1]?.run).toEqual({ state: 'running' })
  const inOrder = fold([request2, resumed, end2], first)
  for (const order of permutations([request2, resumed, end2])) expect(fold(order, first)).toEqual(inOrder)
})

test('a resume whose call names no effort reads as the default, wherever its request lands, while a resume with no request keeps the last effort', () => {
  const first = fold([request, start, end])
  expect(first.agents[A1]?.effort).toBe('xhigh')
  const noEffort: ActivityEvent = { ...request2, effort: null }
  for (const order of permutations([noEffort, resumed, end2])) expect(fold(order, first).agents[A1]?.effort, order.map(ev => ev.kind).join(' ')).toBeNull()
  expect(fold([resumed, end2], first).agents[A1]?.effort).toBe('xhigh')
})

test('a write counts once its result says the file changed, and live and replayed the same calls give the same files', () => {
  type Call = { input: Parameters<typeof callSeen>[0]; result: ToolCallResult }
  const ok = (extra: Record<string, unknown> = {}): ToolCallResult => ({ result: { filePath: '', ...extra }, text: '' })
  const calls: Call[] = [
    { input: { tool: 'Write', tool_use_id: 'w1', agentId: 'a1', file_path: '/p/a.ts', content: 'x' }, result: ok() },
    { input: { tool: 'Edit', tool_use_id: 'w2', agentId: 'a1', file_path: '/p/failed.ts', old_string: 'a', new_string: 'b' }, result: { isError: true, result: 'String to replace not found', text: 'String to replace not found' } },
    { input: { tool: 'Write', tool_use_id: 'w3', agentId: 'a1', file_path: '/p/denied.ts', content: 'x' }, result: { deny: 'not allowed' } },
    { input: { tool: 'Edit', tool_use_id: 'w4', agentId: 'a1', file_path: '/p/held.ts', old_string: 'a', new_string: 'b' }, result: ok({ staged: true }) },
    { input: { tool: 'NotebookEdit', tool_use_id: 'w5', agentId: 'a1', notebook_path: '/p/broken.ipynb', new_source: 'x' }, result: ok({ error: 'Cell not found' }) },
    { input: { tool: 'NotebookEdit', tool_use_id: 'w6', agentId: 'a1', notebook_path: '/p/n.ipynb', new_source: 'x' }, result: ok() },
  ]
  const live = fold(calls.flatMap(call => [...callSeen(call.input, NOW), ...writeResult(call.input, call.result)]), fold([start]))
  expect(live.agents[A1]?.written).toEqual(['/p/a.ts', '/p/n.ipynb'])
  expect(live.agents[A1]?.lastCall?.text).toBe('NotebookEdit /p/n.ipynb')
  // The same calls as a transcript stores them: a refused one as an error, as the model read it.
  const used = calls.map(({ input: { tool, tool_use_id, agentId: _agent, ...rest }, result }) =>
    result.deny !== undefined ? { tool_use_id, tool, input: rest, result: result.deny, isError: true as const } : { tool_use_id, tool, input: rest, result: result.result, ...(result.isError ? { isError: true as const } : {}) },
  )
  const rows: SessionMessage[] = [{ role: 'assistant', text: '', toolUses: [{ tool_use_id: 'tu1', tool: 'Agent', input: { description: '表を埋める', prompt: 'p', subagent_type: 'pstack:poteto-agent' }, agentId: 'a1', result: { status: 'completed', agentId: 'a1', content: [] } }] }]
  const replayed = fold(replay(rows, { a1: [{ role: 'assistant', text: '', toolUses: used }] }, NOW))
  expect(replayed.agents[A1]?.written).toEqual(live.agents[A1]?.written)
})

test('a write to an .audit record keeps its path as this session\'s, from main or from an agent with no card yet, however many files follow', () => {
  const writes = (paths: string[], by: ActorId = 'main'): ActivityEvent[] => paths.map(path => ({ kind: 'write.seen', by, path }))
  const after = fold([
    ...writes(['/proj/.audit/mine.todo.md', '/proj/src/a.ts', '/proj/.audit/notes.md']),
    ...writes(['/proj/.audit/agent.todo.md'], A1),
    ...writes(Array.from({ length: CAP.written + 1 }, (_, i) => `/proj/src/f${i}.ts`)),
    ...writes(['/proj/.audit/mine.todo.md']),
  ])
  expect(after.records).toEqual(['/proj/.audit/mine.todo.md', '/proj/.audit/agent.todo.md'])
  const rows: SessionMessage[] = [{ role: 'assistant', text: '', toolUses: [{ tool_use_id: 'w1', tool: 'Write', input: { file_path: '/proj/.audit/mine.todo.md', content: 'x' }, result: { filePath: '/proj/.audit/mine.todo.md' } }] }]
  expect(fold(replay(rows, {}, NOW)).records).toEqual(['/proj/.audit/mine.todo.md'])
})

test('a rebuild counts a write only when a stored result shows it, and marks a replayed agent whose writes it could not confirm, never a live one', () => {
  const agent = (id: string): SessionMessage['toolUses'][number] => ({ tool_use_id: `t-${id}`, tool: 'Agent', input: { description: id, prompt: 'p', subagent_type: 'Explore' }, agentId: id, result: { status: 'completed', agentId: id, content: [] } })
  const rows: SessionMessage[] = [
    {
      role: 'assistant',
      text: '',
      toolUses: [
        agent('a1'), agent('a2'), agent('a3'), agent('a4'),
        { tool_use_id: 'w1', tool: 'Write', input: { file_path: '/p/main.md', content: 'x' }, result: { type: 'create', filePath: '/p/main.md' } },
        { tool_use_id: 'w2', tool: 'Edit', input: { file_path: '/p/in-flight.ts', old_string: 'a', new_string: 'b' } },
      ],
    },
  ]
  // a1 wrote with no stored result, a2 was read and wrote nothing, a3 was refused, a4 was never read.
  const nested = { a1: [{ role: 'assistant' as const, text: '', toolUses: [{ tool_use_id: 'w3', tool: 'Write', input: { file_path: '/p/child.ts', content: 'x' } }] }], a2: [], a3: 'denied' as const }
  const activity = fold(replay(rows, nested, NOW))
  expect(activity.main.written).toEqual(['/p/main.md'])
  expect(['a1', 'a2', 'a3', 'a4'].map(id => [id, activity.agents[id as AgentId]?.written, activity.agents[id as AgentId]?.unseenWrites])).toEqual([['a1', [], true], ['a2', [], false], ['a3', [], true], ['a4', [], true]])
  const live = fold([start])
  expect(fold([{ kind: 'writes.unseen', by: A1 }], live)).toEqual(live)
})

test('a replayed transcript brings back the files main and an agent wrote, once each and with no time, and leaves their calls alone', () => {
  const write = (id: string, tool: string, input: Record<string, unknown>, isError?: true) => ({ tool_use_id: id, tool, input, result: {}, ...(isError ? { isError } : {}) })
  const rows: SessionMessage[] = [
    {
      role: 'assistant',
      text: '',
      toolUses: [
        { tool_use_id: 'tu1', tool: 'Agent', input: { description: '表を埋める', prompt: 'p', subagent_type: 'pstack:poteto-agent' }, agentId: 'a1', result: { status: 'completed', agentId: 'a1', content: [] } },
        write('w1', 'Write', { file_path: '/p/plan.md', content: 'x' }),
        write('w2', 'Edit', { file_path: '/p/refused.ts', old_string: 'a', new_string: 'b' }, true),
      ],
    },
  ]
  const child: SessionMessage[] = [
    { role: 'assistant', text: '', toolUses: [write('w3', 'Edit', { file_path: '/p/board.ts', old_string: 'a', new_string: 'b' }), write('w4', 'NotebookEdit', { notebook_path: '/p/n.ipynb', new_source: 'x' }), write('w5', 'Write', { file_path: '/p/board.ts', content: 'y' })] },
  ]
  const activity = fold(replay(rows, { a1: child }, NOW))
  expect(activity.main.written).toEqual(['/p/plan.md'])
  expect(activity.agents[A1]?.written).toEqual(['/p/board.ts', '/p/n.ipynb'])
  expect([activity.main.lastCall, activity.main.calls, activity.agents[A1]?.lastCall]).toEqual([null, [], null])
  const later: ActivityEvent[] = [{ kind: 'call.seen', toolUseId: TU2, at: NOW + 5000, by: A1, tool: 'Write', text: 'Write /p/new.ts' }, { kind: 'write.seen', by: A1, path: '/p/new.ts' }]
  expect(fold(later, activity).agents[A1]).toMatchObject({ lastCall: { at: NOW + 5000, text: 'Write /p/new.ts' }, written: ['/p/board.ts', '/p/n.ipynb', '/p/new.ts'] })
})

test('an agent\'s replayed rows land after the rows that started it, whatever order the nested map lists them in', () => {
  const launch = (id: string, agentId: string): SessionMessage => ({ role: 'assistant', text: '', toolUses: [{ tool_use_id: id, tool: 'Agent', input: { description: agentId, prompt: 'p', subagent_type: 'Explore' }, agentId, result: { status: 'completed', agentId, content: [] } }] })
  const wrote: SessionMessage = { role: 'assistant', text: '', toolUses: [{ tool_use_id: 'w1', tool: 'Write', input: { file_path: '/p/deep.ts', content: 'x' }, result: {} }] }
  // An integer-like key is listed first, so the grandchild '7' comes before its parent 'b9' here.
  const nested = { b9: [launch('t2', '7')], '7': [wrote] }
  expect(Object.keys(nested)).toEqual(['7', 'b9'])
  const activity = fold(replay([launch('t1', 'b9')], nested, NOW))
  expect(activity.agents['7' as AgentId]).toMatchObject({ parent: 'b9', written: ['/p/deep.ts'] })
  expect(activity.rebuilt).toMatchObject({ agents: 2, nestedDenied: 0 })
})

test('a live resume whose call names no effort keeps the default when the rebuild replays an earlier call of the agent, in any order', () => {
  const liveRequest: ActivityEvent = { ...request2, effort: null }
  const past: ActivityEvent[] = [{ ...request, at: null }, { ...start, at: null, origin: 'replayed' }, { ...end, at: null, durationMs: null }]
  for (const order of [[liveRequest, resumed, ...past], [...past, liveRequest, resumed], [resumed, ...past, liveRequest]])
    expect(fold(order).agents[A1]?.effort, order.map(ev => `${ev.kind}${'at' in ev && ev.at === null ? ' (replayed)' : ''}`).join(', ')).toBeNull()
  // The replay still fills the effort of a live card whose own call's request never arrived.
  expect(fold([start, ...past]).agents[A1]?.effort).toBe('xhigh')
})

test('a replayed transcript where one agent ran twice shows the second run\'s call and report, and no report when the second run left none', () => {
  const agent = (id: string, agentId: string, input: Record<string, unknown>, result: Record<string, unknown>) => ({ tool_use_id: id, tool: 'Agent', input: { subagent_type: 'pstack:poteto-agent', ...input }, agentId, result: { agentId, agentType: 'pstack:poteto-agent', ...result } })
  const answered = (text: string, model: string) => ({ status: 'completed', resolvedModel: model, content: [{ type: 'text', text }], totalDurationMs: 1000 })
  const rows: SessionMessage[] = [
    {
      role: 'assistant',
      text: '',
      toolUses: [
        agent('tu1', 'a1', { description: '表を埋める', prompt: 'p1', effort: 'high' }, answered('埋めた', 'claude-opus-4-1')),
        agent('tu2', 'a2', { description: '裏で調べる', prompt: 'q1' }, answered('調べた', 'claude-haiku-4-5')),
        agent('tu3', 'a1', { description: '表を直す', prompt: 'p2', effort: 'xhigh' }, answered('直した', 'claude-sonnet-4-5')),
        agent('tu4', 'a2', { description: 'もう一度調べる', prompt: 'q2' }, { status: 'async_launched' }),
      ],
    },
  ]
  const activity = fold(replay(rows, {}, NOW))
  expect(activity.agents[A1]).toMatchObject({ toolUseId: 'tu3', description: '表を直す', brief: 'p2', model: 'claude-sonnet-4-5', effort: 'xhigh', origin: 'replayed', run: { state: 'done', reason: 'answer', report: '直した' } })
  expect(activity.agents['a2' as AgentId]).toMatchObject({ toolUseId: 'tu4', description: 'もう一度調べる', brief: 'q2', run: { state: 'done', reason: 'unknown', report: '' } })
  expect(activity.pending).toEqual({})
})

test('a live card keeps its call and its end when the transcript replays another run of it after', () => {
  const live = fold([request, start, end])
  const replayedResume: ActivityEvent = { ...start, toolUseId: TU2, at: null, description: '別の説明', prompt: '別の指示', model: 'claude-haiku-4-5', resumed: true, origin: 'replayed' }
  const replayedEnd: ActivityEvent = { ...end, at: null, durationMs: null, answer: '別の報告' }
  expect(fold([replayedResume, replayedEnd], live)).toEqual(live)
  // A replayed card closed by a live end keeps that end too.
  const replayedStart: ActivityEvent = { ...start, at: null, origin: 'replayed' }
  const closedLive = fold([replayedStart, end])
  expect(fold([replayedEnd], closedLive)).toEqual(closedLive)
})

test('a replayed card fills what the transcript holds but never overwrites what a live event set', () => {
  const replayedStart: ActivityEvent = { ...start, at: null, origin: 'replayed', model: 'claude-opus-4-1' }
  const replayedEnd: ActivityEvent = { ...end, at: null, durationMs: null, reason: 'unknown', answer: '' }
  const liveFirst = fold([start, replayedStart, replayedEnd])
  expect(liveFirst.agents[A1]?.run).toEqual({ state: 'running' })
  expect(liveFirst.agents[A1]?.startedAt).toBe(NOW + 1000)
  expect(liveFirst.agents[A1]?.origin).toBe('live')
  const replayFirst = fold([replayedStart, replayedEnd, start, end])
  expect(replayFirst.agents[A1]?.run).toMatchObject({ state: 'done', endedAt: NOW + 60_000, report: '埋めた' })
  const replayAlone = fold([replayedStart, replayedEnd])
  expect(replayAlone.agents[A1]).toMatchObject({ origin: 'replayed', startedAt: null, run: { state: 'done', endedAt: null, reason: 'unknown' } })
})

test('a live launch of a seat the rebuild already replayed as done makes it run, in either order', () => {
  const live: ActivityEvent = { kind: 'seat.started', toolUseId: TU1, at: NOW, parent: 'main', mode: 'write', entry: 'pi:x/y', runner: 'pi', model: 'x/y', effort: 'high', promptFile: '/w/p1.txt', origin: 'live' }
  const replayed: ActivityEvent = { ...live, at: null, origin: 'replayed' }
  expect(fold([replayed, live]).seats[TU1]).toMatchObject({ run: { state: 'running' }, startedAt: NOW, origin: 'live' })
  expect(fold([live, replayed]).seats[TU1]).toMatchObject({ run: { state: 'running' }, startedAt: NOW, origin: 'live' })
})

test('a Stop snapshot closes the seat it no longer lists, keeps the one it lists, and ignores a seat started after it', () => {
  const seat = (id: ToolUseId, at: number, file: string): ActivityEvent => ({ kind: 'seat.started', toolUseId: id, at, parent: 'main', mode: 'write', entry: 'pi:x/y', runner: 'pi', model: 'x/y', effort: 'high', promptFile: file, origin: 'live' })
  const before = fold([
    seat(TU1, NOW, '/w/p1.txt'),
    { kind: 'seat.task', toolUseId: TU1, backgroundTaskId: 'bg-1' },
    seat(TU2, NOW, '/w/p2.txt'),
    { kind: 'seat.task', toolUseId: TU2, backgroundTaskId: 'bg-2' },
    { kind: 'seats.snapshot', at: NOW + 30_000, live: [{ id: 'bg-2', command: 'python3 seat_runner.py write pi:x/y /w /w/p2.txt high' }] },
  ])
  expect(before.seats[TU1]?.run).toEqual({ state: 'done', endedAt: NOW + 30_000, how: 'snapshot' })
  expect(before.seats[TU2]?.run).toEqual({ state: 'running' })
  const late = fold([seat(TU1, NOW + 60_000, '/w/p1.txt'), { kind: 'seats.snapshot', at: NOW + 30_000, live: [] }])
  expect(late.seats[TU1]?.run).toEqual({ state: 'running' })
})

test('commits, PRs and skills are kept once per tool call and capped at the newest', () => {
  const commit = (i: number): ActivityEvent => ({ kind: 'commit.seen', toolUseId: `c${i}` as ToolUseId, at: NOW + i, by: 'main', sha: `sha${i}`, branch: 'main', subject: `件名 ${i}` })
  const many = fold(Array.from({ length: CAP.changes * 2 }, (_, i) => commit(i)))
  expect(many.changes).toHaveLength(CAP.changes)
  expect(many.changes.at(-1)).toMatchObject({ sha: `sha${CAP.changes * 2 - 1}` })
  expect(fold([commit(1), commit(1)]).changes).toHaveLength(1)
  const skill: ActivityEvent = { kind: 'skill.seen', toolUseId: TU1, at: NOW, by: 'main', skill: 'pstack:unslop', args: null }
  expect(fold([skill, skill]).skills).toHaveLength(1)
})

test('a main turn flips working, and a call by an agent the board does not know makes no card', () => {
  const on = fold([{ kind: 'main.turn', at: NOW, working: true }])
  expect(on.main).toMatchObject({ working: true, since: NOW })
  const ghost: ActivityEvent = { kind: 'call.seen', toolUseId: TU1, at: NOW, by: 'nobody' as AgentId, tool: 'Bash', text: 'Bash ls' }
  expect(fold([ghost], on)).toMatchObject({ agents: {}, main: on.main })
  const mine: ActivityEvent = { kind: 'call.seen', toolUseId: TU1, at: NOW, by: 'main', tool: 'Write', text: 'Write a.ts' }
  expect(fold([mine, mine], on).main).toMatchObject({ lastCall: { at: NOW, text: 'Write a.ts' }, calls: [{ toolUseId: TU1, at: NOW, tool: 'Write', text: 'Write a.ts' }], written: [] })
})

test('agent.spawn answers for a workflow agent, a teammate or a deny make no card', () => {
  const base = { tool_use_id: 'tu1', prompt: 'p', description: 'd', subagentType: 'general-purpose', provider: { plugin: 'engine', tier: 'core' as const }, parentModel: 'claude-opus-4-1', background: false, fork: false }
  const ok = { model: 'claude-opus-4-1', agentId: 'a1' }
  expect(started(base, ok, NOW)).toHaveLength(1)
  expect(started({ ...base, workflow: { runId: 'wf_1', agentIndex: 1 } }, ok, NOW)).toEqual([])
  expect(started({ ...base, isTeammate: true }, ok, NOW)).toEqual([])
  expect(started(base, { deny: 'no' }, NOW)).toEqual([])
  expect(started({ ...base, resume: { agentId: 'a1' } }, ok, NOW)[0]).toMatchObject({ resumed: true })
})

test('a Bash result yields a commit from gitOperation with the subject read off stdout, and nothing from an error', () => {
  const call = { command: 'git commit -m "表を足す"', tool_use_id: 'tu1', agentId: undefined }
  const ok: ToolCallResult = { result: { stdout: '[main 1a2b3c4d] 表を足す\n 1 file changed', stderr: '', interrupted: false, gitOperation: { commit: { sha: '1a2b3c4d5e6f', kind: 'committed', branch: 'main' }, pr: { number: 12, action: 'created', url: 'https://x/pull/12' } } }, text: '' }
  expect(bashResult(call, ok, NOW)).toEqual([
    { kind: 'commit.seen', toolUseId: 'tu1', at: NOW, by: 'main', sha: '1a2b3c4', branch: 'main', subject: '表を足す' },
    { kind: 'pr.seen', toolUseId: 'tu1', at: NOW, by: 'main', number: 12, url: 'https://x/pull/12', action: 'created' },
  ])
  expect(bashResult(call, { isError: true, result: undefined, text: 'fatal' }, NOW)).toEqual([])
  expect(bashResult(call, { result: { stdout: '[main 1a2b3c4] 表を足す', stderr: '', interrupted: false }, text: '' }, NOW)).toEqual([])
})

test('a seat launch is read off the Bash command and its task id off the result', () => {
  const command = 'python3 /p/seat_runner.py readonly opencode:prov/model /w /w/p1.txt medium'
  const seen = callSeen({ tool: 'Bash', tool_use_id: 'tu1', command, agentId: 'a1' }, NOW)
  expect(seen.find(ev => ev.kind === 'seat.started')).toMatchObject({ parent: 'a1', mode: 'readonly', runner: 'opencode', model: 'prov/model', promptFile: '/w/p1.txt', effort: 'medium' })
  const task = bashResult({ command, tool_use_id: 'tu1', agentId: 'a1' }, { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg-9' }, text: '' }, NOW)
  expect(task).toEqual([{ kind: 'seat.task', toolUseId: 'tu1', backgroundTaskId: 'bg-9' }])
})

test('a seat launch is read off the command\'s shell words: a quoted runner, workdir or prompt file, double quotes, effort session, a pipe after it, a cd before it; a launch short of the five runner words is none', () => {
  const seat = { mode: 'readonly', entry: 'pi:x/y', runner: 'pi', model: 'x/y', workdir: '/w', promptFile: '/w/p.txt', effort: 'high' }
  const cases: [string, typeof seat][] = [
    ["python3 '/path/seat_runner.py' readonly pi:x/y /w /w/p.txt high", seat],
    ["python3 /p/seat_runner.py readonly pi:x/y '/my project' '/my project/p.txt' high", { ...seat, workdir: '/my project', promptFile: '/my project/p.txt' }],
    ['python3 "/p q/seat_runner.py" readonly "pi:x/y" "/a \\"b\\"" "/w/\\$p.txt" "high"', { ...seat, workdir: '/a "b"', promptFile: '/w/$p.txt' }],
    ['SEAT_TIMEOUT=600 /p/seat_runner.py readonly pi:x/y /my\\ dir /w/p.txt high', { ...seat, workdir: '/my dir' }],
    ['/p/seat_runner.py readonly opencode:prov/m /w /w/p.txt session', { ...seat, entry: 'opencode:prov/m', runner: 'opencode', model: 'prov/m', effort: 'session' }],
    ['python3 /p/seat_runner.py readonly pi:x/y /w /w/p.txt high 2>&1 | tee x', seat],
    ["cd '/a b' && python3 /p/seat_runner.py readonly pi:x/y /w /w/p.txt high", seat],
  ]
  for (const [command, argv] of cases) expect(seatArgv(command), command).toEqual(argv)
  const notSeats = [
    'echo "python3 /p/seat_runner.py readonly pi:x/y /w /w/p.txt high"',
    "echo 'run seat_runner.py readonly pi:x/y /w /w/p.txt high' > notes.txt",
    'python3 /p/seat_runner.py --help',
    'python3 /p/seat_runner.py readonly gpt:x /w /w/p.txt high',
    'python3 /p/seat_runner.py readonly pi:x/y /w',
    '/p/seat_runner.py readonly pi:x/y /w /w/p.txt',
    'python3 /p/seat_runner.py readonly pi:x/y /w /w/p.txt 2>&1 | tee x',
    'python3 /p/seat_runner.py readonly pi:x/y /w /w/p.txt > /tmp/out.txt',
    'cat /p/not_seat_runner.py',
  ]
  for (const command of notSeats) expect(seatArgv(command), command).toBeUndefined()
})

test('a launch and its task id come from one reading of the command: a quoted launch is a seat with its task id, and an echo of one is neither', () => {
  const ok: ToolCallResult = { result: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: 'bg-9' }, text: '' }
  const quoted = "cd '/my project' && python3 '/p/seat_runner.py' write cursor:auto '/my project' '/my project/.seat/p 1.txt' session 2>&1 | tee out.log"
  expect(callSeen({ tool: 'Bash', tool_use_id: 'tu1', command: quoted }, NOW).find(ev => ev.kind === 'seat.started')).toEqual({ kind: 'seat.started', toolUseId: 'tu1', at: NOW, parent: 'main', mode: 'write', entry: 'cursor:auto', runner: 'cursor', model: 'auto', promptFile: '/my project/.seat/p 1.txt', effort: 'session', origin: 'live' })
  expect(bashResult({ command: quoted, tool_use_id: 'tu1', agentId: undefined }, ok, NOW)).toEqual([{ kind: 'seat.task', toolUseId: 'tu1', backgroundTaskId: 'bg-9' }])
  const echo = 'echo "python3 /p/seat_runner.py write pi:x/y /w /w/p.txt high"'
  expect(callSeen({ tool: 'Bash', tool_use_id: 'tu2', command: echo }, NOW).filter(ev => ev.kind === 'seat.started')).toEqual([])
  expect(bashResult({ command: echo, tool_use_id: 'tu2', agentId: undefined }, ok, NOW)).toEqual([])
})

test('a seat hangs beside the agent its launcher started with it, else beside the launcher', () => {
  const seat = (id: ToolUseId, at: number, parent: 'main' | AgentId): ActivityEvent => ({ kind: 'seat.started', toolUseId: id, at, parent, mode: 'write', entry: 'pi:x/y', runner: 'pi', model: 'x/y', effort: 'high', promptFile: `/w/${id}.txt`, origin: 'live' })
  const activity = fold([start, seat(TU1, NOW + 2000, 'main'), seat(TU2, NOW + 600_000, 'main')])
  const beside = seatsBeside(activity)
  expect(beside.get(A1)?.map(one => one.toolUseId)).toEqual([TU1])
  expect(beside.get('main')?.map(one => one.toolUseId)).toEqual([TU2])
})

test('a transcript replays into done cards with no times, with commits and skills, and counts what it could not read', () => {
  const rows: SessionMessage[] = [
    {
      role: 'assistant',
      text: '',
      toolUses: [
        { tool_use_id: 'tu1', tool: 'Agent', input: { description: '表を埋める', prompt: 'p', subagent_type: 'pstack:poteto-agent', model: 'opus', effort: 'xhigh' }, agentId: 'a1', durationMs: 12_000, result: { status: 'completed', agentId: 'a1', agentType: 'pstack:poteto-agent', resolvedModel: 'claude-opus-4-1', content: [{ type: 'text', text: '埋めた' }], totalDurationMs: 12_000 } },
        { tool_use_id: 'tu2', tool: 'Agent', input: { description: '裏で調べる', prompt: 'p', subagent_type: 'Explore' }, agentId: 'a2', result: { status: 'async_launched', agentId: 'a2', description: '裏で調べる', prompt: 'p', outputFile: '/o' } },
        { tool_use_id: 'tu3', tool: 'Bash', input: { command: 'git commit -m "x"' }, result: { stdout: '[main abc1234] 表を足す', stderr: '', interrupted: false, gitOperation: { commit: { sha: 'abc1234', kind: 'committed' } } } },
        { tool_use_id: 'tu4', tool: 'Skill', input: { skill: 'pstack:unslop' } },
      ],
    },
  ]
  const activity = fold(replay(rows, { a1: [], a2: 'denied' }, NOW))
  expect(activity.agents['a1' as AgentId]).toMatchObject({ type: 'pstack:poteto-agent', model: 'claude-opus-4-1', effort: 'xhigh', startedAt: null, origin: 'replayed', run: { state: 'done', endedAt: null, durationMs: 12_000, reason: 'answer', report: '埋めた' } })
  expect(activity.agents['a2' as AgentId]).toMatchObject({ type: 'Explore', background: true, run: { state: 'done', reason: 'unknown' } })
  expect(activity.changes).toEqual([{ kind: 'commit', toolUseId: 'tu3', by: 'main', at: null, sha: 'abc1234', branch: null, subject: '表を足す' }])
  expect(activity.skills).toMatchObject([{ skill: 'pstack:unslop', by: 'main' }])
  expect(activity.rebuilt).toEqual({ at: NOW, rows: 1, agents: 2, nestedDenied: 1 })
  expect(activity.pending).toEqual({})
})

test('the chip and the model alias say only what the events said', () => {
  expect(chipOf({ type: 'pstack:poteto-agent', name: null })).toBe('poteto')
  expect(chipOf({ type: 'pstack:poteto-agent', name: 'scout' })).toBe('scout')
  expect(chipOf({ type: 'my-plugin:reviewer-agent', name: null })).toBe('my-plugi')
  expect(chipOf({ type: '?', name: null })).toBe('?')
  expect([modelAlias('claude-opus-4-1-20250805'), modelAlias('claude-fable-5-1'), modelAlias('vendor/some-model-x'), modelAlias('')]).toEqual(['opus', 'fable', 'some-mod', '?'])
})
