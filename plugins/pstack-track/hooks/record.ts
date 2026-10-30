// The domain of the .audit record: one parsed .todo.md and the readings the pane makes of it. The grammar is
// record-format.md, which a SessionStart hook teaches Claude, so parseTrack changes only when that file does.

export type StepState = 'done' | 'skipped' | 'current' | 'todo'
export type Step = { state: StepState }
export type Task = { text: string; done: boolean; ask: boolean; note: string }
export type Round = { n: number; at: number; request: string; purpose: string; tasks: Task[] }
export type Track = {
  file: string
  title: string
  request: string
  purpose: string
  decisions: string[]
  startedAt: number
  workflow: string
  steps: Step[]
  rounds: Round[]
  mtimeMs: number
  cancelled: string | null
}

const DAY_MS = 24 * 60 * 60 * 1000

export const cursorOf = (track: Track) => track.steps.findIndex(step => step.state === 'current')
export const tasksOf = (track: Track) => track.rounds.flatMap(round => round.tasks)
export const openOf = (tasks: Task[]) => tasks.filter(task => !task.done)
export const waitingOf = (tasks: Task[]) => tasks.filter(task => task.ask && !task.done)
export const isActive = (track: Track) =>
  track.cancelled === null && (cursorOf(track) >= 0 || openOf(tasksOf(track)).length > 0)

export function focusOf(all: Track[]): Track | undefined {
  return all.filter(isActive).sort((a, b) => b.mtimeMs - a.mtimeMs)[0]
}

export function parseTrack(file: string, text: string, mtimeMs: number): Track | undefined {
  const lines = text.split('\n')
  const heading = lines.find(line => line.startsWith('# '))
  if (heading === undefined) return undefined
  const workflow = /\(([A-Za-z -]+) (?:playbook|skill)/.exec(heading)?.[1] ?? '?'
  const title = heading.slice(2).replace(/\s*\([^()]*(?:playbook|skill)[^()]*\)\s*$/, '')
  const bodyAt = lines.findIndex(line => line.startsWith('## '))
  const header = bodyAt < 0 ? lines : lines.slice(0, bodyAt)
  const field = (name: string) => header.find(line => line.startsWith(`${name}:`))?.slice(name.length + 1).trim()
  const startField = field('開始') ?? ''
  const started = Date.parse(startField.replace(' ', 'T'))
  const day = startField.split(' ')[0] ?? ''
  const steps: { checked: boolean; skipped: boolean }[] = []
  const rounds: Round[] = []
  let inTasks = false
  let lastTask: Task | undefined
  let lastClock = started
  const roundNow = () => {
    if (rounds.length === 0) rounds.push({ n: 1, at: Number.isNaN(started) ? mtimeMs : started, request: '', purpose: '', tasks: [] })
    return rounds[rounds.length - 1]!
  }
  for (const line of lines) {
    if (line.startsWith('## ')) {
      inTasks = true
      continue
    }
    const opened = /^### 第 ?(\d+) ?回\s*(\d{1,2}:\d{2})?/.exec(line)
    if (inTasks && opened !== null) {
      const clock = opened[2] ? Date.parse(`${day}T${opened[2].padStart(5, '0')}`) : Number.NaN
      // A round heading has only a time, read on the start's date, so one earlier than the time before it opened after midnight.
      const at = clock < lastClock ? clock + DAY_MS : clock
      if (!Number.isNaN(at)) lastClock = at
      rounds.push({ n: Number(opened[1]), at: Number.isNaN(at) ? mtimeMs : at, request: '', purpose: '', tasks: [] })
      lastTask = undefined
      continue
    }
    const item = /^- \[( |x)\] (.*)$/.exec(line)
    if (item !== null) {
      const checked = item[1] === 'x'
      const body = (item[2] ?? '').replace(/[`*]/g, '')
      lastTask = undefined
      if (!inTasks && /^\d+\. /.test(body)) steps.push({ checked, skipped: false })
      if (inTasks) {
        const ask = /^(operator|あなた)\s*:\s*(.*)$/i.exec(body)
        lastTask = { text: ask !== null ? (ask[2] ?? '') : body, done: checked, ask: ask !== null, note: '' }
        roundNow().tasks.push(lastTask)
      }
      continue
    }
    const roundField = /^(依頼|目的):\s*(.*)$/.exec(line)
    if (inTasks && roundField !== null && rounds.length > 0) {
      const round = rounds[rounds.length - 1]!
      if (roundField[1] === '依頼') round.request = roundField[2] ?? ''
      else round.purpose = roundField[2] ?? ''
      continue
    }
    const note = /^ {2}(\S.*)$/.exec(line)?.[1]
    if (note !== undefined && lastTask !== undefined) {
      lastTask.note = lastTask.note === '' ? note : `${lastTask.note} / ${note}`
      continue
    }
    const last = steps[steps.length - 1]
    if (!inTasks && last !== undefined && /^ {2}skip:/.test(line)) last.skipped = true
  }
  const firstOpen = steps.findIndex(step => !step.checked)
  const parsed: Step[] = steps.map((step, i) => ({
    state: step.checked ? (step.skipped ? 'skipped' : 'done') : i === firstOpen ? 'current' : 'todo',
  }))
  if (rounds.length === 0) roundNow()
  return {
    file,
    title,
    request: field('依頼') ?? '',
    purpose: field('目的') ?? '',
    decisions: (field('決めたこと') ?? '')
      .split('·')
      .map(one => one.trim())
      .filter(one => one !== ''),
    startedAt: Number.isNaN(started) ? mtimeMs : started,
    workflow,
    steps: parsed,
    rounds,
    mtimeMs,
    cancelled: field('中止') ?? null,
  }
}
