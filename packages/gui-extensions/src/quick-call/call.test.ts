import { describe, expect, test } from "bun:test"
import { bringBack, called, putAway, staysBehind, type Shown } from "./call"

const window = (state: { visible?: boolean; minimized?: boolean; focused?: boolean }): Shown => ({
  isVisible: () => state.visible ?? true,
  isMinimized: () => state.minimized ?? false,
  isFocused: () => state.focused ?? false,
})

describe("자비수 바로 부르기", () => {
  test("brings a hidden, minimized or covered window forward", () => {
    expect(called(window({ visible: false }), true)).toBe("show")
    expect(called(window({ minimized: true, focused: true }), true)).toBe("show")
    expect(called(window({ focused: false }), true)).toBe("show")
  })

  test("puts the window away when the person is already in it", () => {
    expect(called(window({ focused: true }), true)).toBe("hide")
    // Without 「뒤에서 기다리기」 the window stays on the taskbar, where it can be found.
    expect(called(window({ focused: true }), false)).toBe("minimize")
  })

  test("hides only the last window, only when asked, and never while the app ends", () => {
    expect(staysBehind({ background: true, ending: false, windows: 1 })).toBe(true)
    expect(staysBehind({ background: true, ending: false, windows: 2 })).toBe(false)
    expect(staysBehind({ background: false, ending: false, windows: 1 })).toBe(false)
    expect(staysBehind({ background: true, ending: true, windows: 1 })).toBe(false)
  })
})

test("gives the keys back before it hides the window", () => {
  const did: string[] = []
  putAway({ blur: () => did.push("blur"), hide: () => did.push("hide") })
  expect(did).toEqual(["blur", "hide"])
})

test("brings every hidden window back, and the called one to the front", () => {
  const did: string[] = []

  const shown = (name: string, state: Parameters<typeof window>[0]) => ({
    ...window(state),
    restore: () => did.push(`${name} restore`),
    show: () => did.push(`${name} show`),
    showInactive: () => did.push(`${name} showInactive`),
    focus: () => did.push(`${name} focus`),
  })

  const first = shown("first", { visible: false })
  bringBack(first, [first, shown("second", { visible: false }), shown("open", {})])
  expect(did).toEqual(["second showInactive", "first show", "first focus"])

  did.length = 0
  const small = shown("small", { minimized: true })
  bringBack(small, [small])
  expect(did).toEqual(["small restore", "small show", "small focus"])
})
