import { expect, test } from 'claude-code/testing'

import { focusOf, isActive, parseTrack, taskStates } from '../hooks/record'
import { FEATURE, NOW, NO_ROUNDS, STOPPED_TWO_ROUNDS, THEIRS, THREE_ROUNDS, TWO_ROUNDS, playbook, record } from './fixtures'

const AUDIT = '/proj/.audit'

test('the parser keeps each step with its text and note, and a skip: note marks the step skipped', () => {
  const track = parseTrack('t.todo.md', TWO_ROUNDS, NOW)!
  expect(track.steps[0]).toEqual({ state: 'done', text: '1. Scope the decision the prototype exists to make.', note: 'decision: which figure shows what the session is doing.' })
  expect(track.steps[1]).toEqual({ state: 'skipped', text: '2. Gather references when the design space is open.', note: 'skip: the operator set the direction.' })
  expect(track.steps.map(step => step.state)).toEqual(['done', 'skipped', 'done', 'done', 'current', 'todo'])
  expect(track.steps[4]?.note).toBe('')
})

test('a round that opens past midnight is read on the next day, so it starts after the round before it', () => {
  const overnight = TWO_ROUNDS.replace('開始: 2026-10-27 12:02', '開始: 2026-10-26 23:00')
    .replace('### 第 1 回 12:02', '### 第 1 回 23:00')
    .replace('### 第 2 回 12:12', '### 第 2 回 0:00')
  const track = parseTrack('t.todo.md', overnight, NOW)!
  expect(track.rounds.map(round => round.at)).toEqual([new Date(2026, 9, 26, 23, 0).getTime(), new Date(2026, 9, 27, 0, 0).getTime()])
})

test('the heading names the workflow before playbook or skill whatever follows, and the title drops the parenthesis', () => {
  const goesOn = parseTrack('d.todo.md', playbook(record('ディレクトリを整理する', '2026-10-27 11:00'), 'Investigation playbook, then a scripted move'), NOW)!
  expect([goesOn.workflow, goesOn.title]).toEqual(['Investigation', 'ディレクトリを整理する'])
  const skill = parseTrack('k.todo.md', playbook(record('pstack 一式を入れる', '2026-10-27 10:00'), 'Authoring or modifying a skill playbook'), NOW)!
  expect(skill.workflow).toBe('Authoring or modifying a skill')
  const bare = parseTrack('n.todo.md', '# 名前だけ\n開始: 2026-10-27 10:00\n', NOW)!
  expect([bare.workflow, bare.title, bare.steps.length, bare.rounds.length]).toEqual(['?', '名前だけ', 0, 1])
  expect(parseTrack('x.todo.md', 'no heading here', NOW)).toBeUndefined()
})

test('the heading\'s last parenthesis names the workflow without the word playbook or skill and in any case, and an English name the table lacks still leaves the title', () => {
  const read = (paren: string) => {
    const track = parseTrack('t.todo.md', playbook(record('見出しを読む', '2026-10-27 10:00'), paren), NOW)!
    return [track.workflow, track.title]
  }
  const parens = ['Feature playbook', 'Feature', 'feature', 'Bug fix', 'bug fix Playbook', 'Arena skill', 'Arena', 'Authoring or modifying a skill', 'Foo', '試作']
  expect(parens.map(read)).toEqual([
    ['Feature', '見出しを読む'],
    ['Feature', '見出しを読む'],
    ['Feature', '見出しを読む'],
    ['Bug fix', '見出しを読む'],
    ['Bug fix', '見出しを読む'],
    ['Arena', '見出しを読む'],
    ['Arena', '見出しを読む'],
    ['Authoring or modifying a skill', '見出しを読む'],
    ['Foo', '見出しを読む'],
    ['?', '見出しを読む (試作)'],
  ])
})

test('the header fields, the Operator tasks, the notes and the 中止 line read as record-format.md writes them', () => {
  const track = parseTrack('t.todo.md', TWO_ROUNDS, NOW)!
  expect([track.request, track.purpose, track.decisions, track.cancelled]).toEqual([
    'pstack の動きを図で見せる mod を試作する',
    'いま何のタスクのどの段階かを、ひと目で分かるようにする',
    ['文章でなく図で示す', '全部日本語'],
    null,
  ])
  expect(track.rounds[0]?.tasks[1]).toEqual({ text: '本番のセッションで /track を開いて判断する', done: true, ask: true, note: 'あなた: 見ても何が何だか分からない' })
  expect(track.rounds[1]).toMatchObject({ n: 2, request: '表示と説明を増やして分かりやすくする', purpose: '記号と略語の意味を、図の中で読めるようにする' })
  expect(parseTrack('s.todo.md', STOPPED_TWO_ROUNDS, NOW)?.cancelled).toBe('README の手順に切り替えた (readme-setup)')
})

test('task states read the first open task of the latest round as now, Operator tasks as ask, and a stopped record\'s open tasks as cancelled', () => {
  expect(taskStates(parseTrack('t.todo.md', THREE_ROUNDS, NOW)!)).toEqual(['now', 'plan', 'ask'])
  expect(taskStates(parseTrack('t.todo.md', TWO_ROUNDS, NOW)!)).toEqual(['done', 'ask'])
  expect(taskStates(parseTrack('n.todo.md', NO_ROUNDS, NOW)!)).toEqual(['done', 'now'])
  expect(taskStates(parseTrack('s.todo.md', STOPPED_TWO_ROUNDS, NOW)!)).toEqual(['done', 'cancelled'])
})

test('the board draws the newest active record, and none when no record is active, however recently a finished or stopped one changed', () => {
  const active = parseTrack('a.todo.md', FEATURE, NOW - 10_000)!
  const stopped = parseTrack('s.todo.md', STOPPED_TWO_ROUNDS, NOW)!
  const finished = parseTrack('d.todo.md', record('済んだ調べもの', '2026-10-27 09:00'), NOW - 5_000)!
  expect([isActive(active), isActive(stopped), isActive(finished)]).toEqual([true, false, false])
  expect(focusOf([stopped, finished, active], [], AUDIT).shown).toBe(active)
  expect(focusOf([finished, stopped], [], AUDIT).shown).toBeUndefined()
  expect(focusOf([{ ...finished, mtimeMs: NOW + 1_000 }, stopped], [], AUDIT).shown).toBeUndefined()
  expect(focusOf([], [], AUDIT).shown).toBeUndefined()
})

test('the board draws the newest active record this session wrote, none once those are all done, and the newest active one of all when this session wrote none; the active records it did not write are elsewhere', () => {
  const mine = parseTrack('mine.todo.md', FEATURE, NOW - 60_000)!
  const theirs = parseTrack('theirs.todo.md', THEIRS, NOW)!
  const older = parseTrack('older.todo.md', THREE_ROUNDS, NOW - 120_000)!
  const done = parseTrack('done.todo.md', record('済んだ調べもの', '2026-10-27 09:00'), NOW + 1_000)!
  const wrote = (...names: string[]) => names.map(name => `${AUDIT}/${name}`)
  expect(focusOf([theirs, mine, older], wrote('mine.todo.md'), AUDIT)).toEqual({ shown: mine, elsewhere: [theirs, older] })
  expect(focusOf([theirs, done, older, mine], wrote('done.todo.md', 'mine.todo.md'), AUDIT)).toEqual({ shown: mine, elsewhere: [theirs, older] })
  expect(focusOf([theirs, done, older], wrote('done.todo.md'), AUDIT)).toEqual({ shown: undefined, elsewhere: [theirs, older] })
  expect(focusOf([older, theirs, done], [], AUDIT)).toEqual({ shown: theirs, elsewhere: [older] })
  expect(focusOf([older, theirs], wrote('gone.todo.md'), AUDIT)).toEqual({ shown: theirs, elsewhere: [older] })
})

test('a record of the same name that this session wrote in another folder, such as a worktree\'s, is not this project\'s record', () => {
  const mine = parseTrack('mine.todo.md', FEATURE, NOW - 60_000)!
  const theirs = parseTrack('theirs.todo.md', THEIRS, NOW)!
  expect(focusOf([theirs, mine], ['/wt/.audit/theirs.todo.md', `${AUDIT}/mine.todo.md`], AUDIT)).toEqual({ shown: mine, elsewhere: [theirs] })
  expect(focusOf([theirs, mine], ['/wt/.audit/theirs.todo.md'], AUDIT)).toEqual({ shown: theirs, elsewhere: [mine] })
})
