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
  playbook: string
  steps: Step[]
  rounds: Round[]
  mtimeMs: number
  cancelled: string | null
}
export type StageMark = { key: string; since: number; exact: boolean }
export type Pick = { file: string; round: 'latest' | number; open: { round: number; task: number } | null }
export type Spacing = 'blank' | 'dotted' | 'none'
export type Worker = { description: string; status: string }
export type Turn = { working: boolean; since: number }

declare module 'claude-code' {
  interface PluginState {
    'pstack-track': {
      tracks: Shaped<Track[]>
      stages: Shaped<Record<string, StageMark>>
      pick: Shaped<Pick>
      spacing: Shaped<Spacing>
      earlier: Shaped<boolean>
      workers: Shaped<Worker[]>
      turn: Shaped<Turn>
      now: number
      auditDir: string
    }
  }
}
