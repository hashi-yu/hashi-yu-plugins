export type Runner = 'opencode' | 'pi' | 'cursor'

export type Entry = { runner: Runner; id: string; label: string }

export type Fetch =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; entries: Entry[] }
  | { status: 'error'; message: string }

export type Catalog = Record<Runner, Fetch>

// Each result keeps the value Save wrote, so the module that the save reloads can tell whether it landed.
export type Save =
  | { status: 'idle' }
  | { status: 'saving'; value: string }
  | { status: 'saved'; value: string }
  | { status: 'denied'; value: string; reason: string }

export type Draft = {
  // null until a row is pressed, and again after Revert. While null, the pane shows the stored seats.
  picked: string[] | null
  // The seats listed first, in this order, until the filter changes or the pane opens again.
  pinned: string[]
  filter: string
  save: Save
}

declare module 'claude-code' {
  interface PluginState {
    'pstack-external-seats': {
      catalog: Shaped<Catalog>
      draft: Shaped<Draft>
    }
  }
}
