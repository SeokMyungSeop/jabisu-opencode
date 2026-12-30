import { mock } from "bun:test"

// The tests share one process, where Bun keeps the export names a module was first loaded with. This loads one that
// has every export the main entries under test import, so each test can mock the ones it needs in any order.
await mock.module("electron", () => ({
  app: {},
  clipboard: {},
  ClipboardItem: class {},
  globalShortcut: {},
  Menu: {},
  nativeImage: {},
  Tray: class {},
}))

await import("electron")
