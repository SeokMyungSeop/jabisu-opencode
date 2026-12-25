/** Starts the app without showing its window. The Windows sign-in entry passes it; `early.ts` reads it. */
export const BACKGROUND_ARGUMENT = "--background"

/** The parts of a window the decisions below read. */
export type Shown = {
  isVisible(): boolean
  isMinimized(): boolean
  isFocused(): boolean
}

/** What the call key does: puts the window away when the person is already in it, and brings it forward otherwise. */
export function called(window: Shown, background: boolean): "show" | "hide" | "minimize" {
  if (!window.isVisible() || window.isMinimized() || !window.isFocused()) return "show"

  // A hidden window leaves only the icon to come back by, so it is minimized unless the person keeps 자비수 behind it.
  return background ? "hide" : "minimize"
}

/** Whether closing a window should hide it instead: only the last one, and never while the app is ending. */
export function staysBehind(input: { background: boolean; ending: boolean; windows: number }) {
  return input.background && !input.ending && input.windows <= 1
}
