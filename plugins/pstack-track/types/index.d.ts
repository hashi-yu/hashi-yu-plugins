import type { Activity } from '../hooks/activity'
import type { Open } from '../hooks/board'
import type { Track } from '../hooks/record'

declare module 'claude-code' {
  interface PluginState {
    'pstack-track': {
      /** Parsed .audit records, rewritten whole every tick by refresh(). */
      tracks: Shaped<Track[]>
      /** Everything the observers saw. Written only through activity.ts's reduce(). */
      activity: Shaped<Activity>
      /** The open detail: at most one frame key, plus the keys opened inside its block. Written only through board.ts's press(). */
      open: Shaped<Open>
      now: number
      auditDir: string
    }
  }
}
