import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { afterAll, expect, mock, test } from "bun:test"
import { Effect, Layer } from "effect"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const root = mkdtempSync(path.join(tmpdir(), "desktop-logging-"))

const shown: string[] = []

const steps: string[] = []

// The export collects the server's logs from here, never from the real data folder.
const data = process.env.XDG_DATA_HOME

process.env.XDG_DATA_HOME = path.join(root, "data")

afterAll(() => {
  if (data === undefined) delete process.env.XDG_DATA_HOME
  else process.env.XDG_DATA_HOME = data

  rmSync(root, { recursive: true, force: true })
})

await mock.module("electron", () => {
  const netLog = {
    currentlyLogging: true,
    stopLogging: async () => {
      netLog.currentlyLogging = false
      steps.push("stop the net log")
    },
    startLogging: async () => {
      netLog.currentlyLogging = true
      steps.push("start the net log")
    },
  }

  const electron = {
    app: {
      isPackaged: true,
      getName: () => "test",
      getVersion: () => "0.0.0",
      getPath: (name: string) => {
        if (name === "downloads") {
          steps.push("look for the folder")
          throw new Error("Failed to get 'downloads' path")
        }

        return name === "home" ? root : path.join(root, name)
      },
    },
    netLog,
    shell: { showItemInFolder: (file: string) => void shown.push(file) },
    crashReporter: {},
  }

  return { ...electron, default: electron }
})

await mock.module("electron-log/main.js", () => ({
  default: { initialize: () => {}, scope: () => ({}), transports: { file: {}, console: {} } },
}))

const { DesktopLogging } = await import("./logging")

test("the debug logs are exported to the home while the downloads folder cannot be reached", async () => {
  const output = await Effect.runPromise(
    DesktopLogging.Service.use((logging) => logging.exportDebug).pipe(
      Effect.provide(DesktopLogging.layer.pipe(Layer.provide([NodeFileSystem.layer, NodePath.layer]))),
      Effect.scoped,
    ),
  )

  expect(path.dirname(output)).toBe(root)
  expect(existsSync(output)).toBe(true)
  expect(shown).toEqual([output])
  // The folder can take a while to answer, and the net log would miss that while.
  expect(steps).toEqual(["look for the folder", "stop the net log", "start the net log"])
})
