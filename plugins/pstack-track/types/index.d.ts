import type { Activity } from '../hooks/activity'
import type { Track } from '../hooks/record'

export type StageMark = { key: string; since: number; exact: boolean }
export type Pick = { file: string; round: 'latest' | number; open: { round: number; task: number } | null }
export type Spacing = 'blank' | 'dotted' | 'none'
export type Worker = { description: string; status: string }

declare module 'claude-code' {
  interface PluginState {
    'pstack-track': {
      tracks: Shaped<Track[]>
      /** Everything the observers saw. Written only through activity.ts's reduce(). */
      activity: Shaped<Activity>
      stages: Shaped<Record<string, StageMark>>
      pick: Shaped<Pick>
      spacing: Shaped<Spacing>
      earlier: Shaped<boolean>
      workers: Shaped<Worker[]>
      now: number
      auditDir: string
    }
  }
}
