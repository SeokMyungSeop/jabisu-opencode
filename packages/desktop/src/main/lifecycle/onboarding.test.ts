import { NodeFileSystem, NodePath } from "@effect/platform-node"
import { afterAll, expect, mock, test } from "bun:test"
import { Effect, Layer } from "effect"
import { mkdtempSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const root = mkdtempSync(path.join(tmpdir(), "onboarding-"))

afterAll(() => rmSync(root, { recursive: true, force: true }))

await mock.module("electron", () => {
  const electron = {
    app: {
      isPackaged: true,
      getVersion: () => "0.0.0",
      getPath: (name: string) => {
        if (name === "documents") throw new Error("Failed to get 'documents' path")

        return root
      },
    },
    crashReporter: {},
    netLog: {},
    shell: {},
  }

  return { ...electron, default: electron }
})

const { finishFirstLaunchOnboarding, isFirstLaunchOnboardingPending } = await import("./onboarding")

const layer = Layer.merge(NodeFileSystem.layer, NodePath.layer)

test("the first launch finishes with a project in the home while the documents folder cannot be reached", async () => {
  const run = <A, E>(effect: Effect.Effect<A, E, Layer.Success<typeof layer>>) =>
    Effect.runPromise(effect.pipe(Effect.provide(layer)))

  const project = await run(finishFirstLaunchOnboarding(true))

  expect(path.dirname(project!)).toBe(root)
  expect(statSync(project!).isDirectory()).toBe(true)
  expect(await run(isFirstLaunchOnboardingPending())).toBe(false)
})
