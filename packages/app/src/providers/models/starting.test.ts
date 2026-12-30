import { readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { expect, test } from "bun:test"
import { RECOMMENDED, startingModel } from "./starting"

const provider = (id: string, ...models: string[]) => ({
  id,
  models: Object.fromEntries(models.map((model) => [model, { id: model }])),
})
const openai = provider("openai", "gpt-6.3-astra", "gpt-6.1-terra")
const openrouter = provider("openrouter", "anthropic/claude-opus-5.6", RECOMMENDED)

test("a new conversation starts with the recommended model whichever provider was connected first", () => {
  expect(startingModel([openai, openrouter], () => true)).toEqual({ providerID: "openrouter", modelID: RECOMMENDED })
  expect(startingModel([openrouter, openai], () => true)).toEqual({ providerID: "openrouter", modelID: RECOMMENDED })
})

test("without it the first usable model of the first provider that has one is taken", () => {
  expect(startingModel([provider("empty"), openai], () => true)).toEqual({
    providerID: "openai",
    modelID: "gpt-6.3-astra",
  })
  expect(
    startingModel([openai, openrouter], (model) => model.modelID !== RECOMMENDED && model.providerID !== "openai"),
  ).toEqual({
    providerID: "openrouter",
    modelID: "anthropic/claude-opus-5.6",
  })
  expect(startingModel([], () => true)).toBeUndefined()
})

// The box one writes in had a choice of its own, and went on starting with the first provider's model.
test("whatever picks a first model goes by this, and the list always has the recommended one", () => {
  const read = (file: string) => readFileSync(join(import.meta.dir, "../..", file), "utf8")
  for (const file of ["composer/selection.ts", "providers/models/selection.tsx"])
    expect(read(file)).toContain("startingModel(providers.connected(), ")
  expect(read("providers/models/models.tsx")).toContain("model.modelID === RECOMMENDED")
  const own = readdirSync(join(import.meta.dir, "../.."), { recursive: true, encoding: "utf8" }).filter(
    (file) => /(?<!test)\.tsx?$/.test(file) && /Object\.values\([\w.]*models\)\[0\]/.test(read(file)),
  )
  expect(own).toEqual([])
  // It reads the whole source, which took more than the 5 seconds a test has while other packages ran theirs.
}, 30_000)

test("the engine recommends the same one", () => {
  expect(readFileSync(join(import.meta.dir, "../../../../core/src/model.ts"), "utf8")).toContain(
    `const RECOMMENDED = "${RECOMMENDED}"`,
  )
})
