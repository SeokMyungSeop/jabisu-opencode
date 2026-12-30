import { afterAll, expect, mock, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const root = mkdtempSync(path.join(tmpdir(), "user-folder-"))

afterAll(() => rmSync(root, { recursive: true, force: true }))

// What the system answers for the documents folder; undefined is Electron's own refusal.
let answered: string | undefined

await mock.module("electron", () => ({
  app: {
    getPath: (name: string) => {
      if (name === "home") return root

      if (name !== "documents" || answered === undefined) throw new Error(`Failed to get '${name}' path`)

      return answered
    },
  },
}))

const { userFolder } = await import("./user-folder")

const documents = mkdtempSync(path.join(root, "documents-"))

test.each([
  { answer: "a folder that is there", documents, folder: documents },
  { answer: "no folder", documents: undefined, folder: root },
  { answer: "an empty name", documents: "", folder: root },
  { answer: "a folder that is not there", documents: path.join(root, "away", "documents"), folder: root },
])("gives the documents folder or the home when the system names $answer", async ({ documents, folder }) => {
  answered = documents
  expect(await userFolder("documents")).toBe(folder)
})

test("does not block the main process while it looks", async () => {
  answered = documents
  let looking = true
  const folder = userFolder("documents").finally(() => (looking = false))

  // Only a look that already ended, so one that blocked, answers before the event loop turns.
  for (let turn = 0; turn < 20; turn++) await null

  expect(looking).toBe(true)
  expect(await folder).toBe(documents)
})
