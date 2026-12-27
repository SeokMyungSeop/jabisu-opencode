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
  /** Whether Explorer's menu offers 「자비수에게 맡기기」 for files and folders. */
  menu: Schema.Boolean,
})

export type QuickCallState = typeof QuickCallState.Type

/** A file or folder the person handed to 자비수 in Explorer. */
export const HandedOver = Schema.Struct({ path: Schema.String, name: Schema.String, folder: Schema.Boolean })

export type HandedOver = typeof HandedOver.Type

/**
 * Calls 자비수 from anywhere: a key any program passes on, an icon by the clock, a start with Windows, and an entry in
 * Explorer's menu.
 */
export const QuickCall = Ipc.define({
  id: "quick-call",
  state: QuickCallState,
  methods: {
    setShortcut: { input: Shortcut },
    setBackground: { input: Schema.Boolean },
    setLogin: { input: Schema.Boolean },
    setMenu: { input: Schema.Boolean },
    /** What was handed over since the last call. Only the first window to ask gets it. */
    take: { output: Schema.Array(HandedOver) },
  },
  events: {
    /** Something waits to be taken. */
    given: Schema.Null,
  },
})
