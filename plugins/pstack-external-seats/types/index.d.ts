export type Runner = 'opencode' | 'pi' | 'cursor'

export type Entry = { runner: Runner; id: string; label: string }

export type Fetch =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; entries: Entry[]; ms: number }
  | { status: 'error'; message: string }

export type Catalog = Record<Runner, Fetch>

export type Save =
  | { status: 'idle' }
  | { status: 'saving'; value: string }
  | { status: 'saved'; value: string }
  | { status: 'denied'; value: string; reason: string }

declare module 'claude-code' {
  interface PluginState {
    'pstack-external-seats': {
      catalog: Shaped<Catalog>
      picked: string[]
      filter: string
      save: Shaped<Save>
    }
  }
}
