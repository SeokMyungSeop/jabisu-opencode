import { afterAll, expect, mock, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import type { Capture } from "./contract"

const home = mkdtempSync(path.join(tmpdir(), "support-capture-"))

afterAll(() => rmSync(home, { recursive: true, force: true }))

await mock.module("electron", () => ({
  app: {
    getPath: (name: string) => {
      if (name !== "home") throw new Error(`Failed to get '${name}' path`)

      return home
    },
  },
  clipboard: { write: async () => {} },
  ClipboardItem: class {},
}))

const setup = (await import("./main")).default

type Captures = { window(input: void, caller: { window: number }): Promise<string | null> }

test("keeps a capture in the home while the pictures folder cannot be reached", async () => {
  const provided: Captures[] = []
  const window = { webContents: { capturePage: async () => ({ toPNG: () => Buffer.from("png") }) } }
  // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- SAFETY: a capture uses only these of the context.
  await setup({
    provide: (_token: typeof Capture, captures: Captures) => void provided.push(captures),
    windows: { get: () => window },
  } as unknown as Parameters<typeof setup>[0])

  const file = await provided[0]!.window(undefined, { window: 1 })

  expect(path.dirname(file!)).toBe(path.join(home, "자비수 오류 캡처"))
  expect(existsSync(file!)).toBe(true)
})
