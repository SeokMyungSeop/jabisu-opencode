/** Starts the app without showing its window. The Windows sign-in entry passes it; `early.ts` reads it. */
export const BACKGROUND_ARGUMENT = "--background"

/** What Explorer's 「자비수에게 맡기기」 starts the app with, followed by the file or folder the person clicked. */
export const HAND_OVER_ARGUMENT = "--hand-over="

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

/**
 * Hides a window and gives the keys back to the program the person came from. Windows keeps a window that was hidden
 * while in use as the one that gets the keys, so without the blur what they type next goes nowhere.
 */
export function putAway(window: { blur(): void; hide(): void }) {
  window.blur()
  window.hide()
}

/**
 * Brings a window to the front, with every other hidden window behind it. Nothing else shows a hidden one again: a start
 * with Windows hides them all, and the call key can put them away one after another.
 */
export function bringBack<
  Window extends Shown & { restore(): void; show(): void; showInactive(): void; focus(): void },
>(window: Window, all: readonly Window[]) {
  all.filter((other) => other !== window && !other.isVisible()).forEach((other) => other.showInactive())

  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}

/** Whether closing a window should hide it instead: only the last one, and never while the app is ending. */
export function staysBehind(input: { background: boolean; ending: boolean; windows: number }) {
  return input.background && !input.ending && input.windows <= 1
}
