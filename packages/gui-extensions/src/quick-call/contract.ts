import { Schema } from "effect"
import { Ipc } from "../sdk"

/** The keys that call 자비수 from any program. `off` holds none. */
export const SHORTCUTS = ["Control+Alt+J", "Control+Shift+Space", "Alt+Space", "off"] as const

export const Shortcut = Schema.Literals(SHORTCUTS)

export type Shortcut = typeof Shortcut.Type

export const QuickCallState = Schema.Struct({
  shortcut: Shortcut,
  /** False while another program holds the chosen keys, so pressing them does not reach 자비수. */
  held: Schema.Boolean,
  /** Whether closing the last window leaves 자비수 running behind its taskbar icon. */
  background: Schema.Boolean,
  /** Whether 자비수 starts, without a window, when the person signs in to Windows. */
  login: Schema.Boolean,
})

export type QuickCallState = typeof QuickCallState.Type

/** Calls 자비수 from anywhere: a key any program passes on, an icon by the clock, and a start with Windows. */
export const QuickCall = Ipc.define({
  id: "quick-call",
  state: QuickCallState,
  methods: {
    setShortcut: { input: Shortcut },
    setBackground: { input: Schema.Boolean },
    setLogin: { input: Schema.Boolean },
  },
})
