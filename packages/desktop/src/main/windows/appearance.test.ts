import { afterAll, expect, mock, test } from "bun:test"
import type { BrowserWindow } from "electron"
import { EventEmitter } from "node:events"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const root = mkdtempSync(path.join(tmpdir(), "window-zoom-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const windows: BrowserWindow[] = []

await mock.module("electron", () => {
  const electron = {
    app: { isPackaged: false, getPath: () => root, getVersion: () => "0.0.0" },
    BrowserWindow: { getAllWindows: () => windows },
    nativeImage: {},
    nativeTheme: { shouldUseDarkColors: false },
  }

  return { ...electron, default: electron }
})

const { setPinchZoomEnabled, wireZoom } = await import("./appearance")

/** A window whose page already shows at the zoom Chromium kept from the last run. */
function open(zoom: number) {
  const contents = Object.assign(new EventEmitter(), {
    id: windows.length + 1,
    getZoomFactor: () => zoom,
    setZoomFactor: (factor: number) => void (zoom = factor),
  })
  const win = { webContents: contents, setTitleBarOverlay: () => {} } as unknown as BrowserWindow
  windows.push(win)
  wireZoom(win)

  return {
    zoom: () => Number(zoom.toFixed(2)),
    wheel: (direction: "in" | "out") => contents.emit("zoom-changed", { preventDefault: () => {} }, direction),
  }
}

test("a window starts at the zoom kept from the last run", () => {
  expect(open(0.8).zoom()).toBe(0.8)
})

test.each([
  { pinch: false, direction: "in", zoom: 0.8 },
  { pinch: false, direction: "out", zoom: 0.8 },
  { pinch: true, direction: "in", zoom: 1 },
  { pinch: true, direction: "out", zoom: 0.6 },
] as const)("Ctrl+wheel $direction with pinch zoom $pinch leaves 0.8 at $zoom", ({ pinch, direction, zoom }) => {
  setPinchZoomEnabled(pinch)
  const win = open(0.8)
  win.wheel(direction)
  expect(win.zoom()).toBe(zoom)
})
