import { readFileSync } from "node:fs"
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
  expect(startingModel([provider("empty"), openai], () => true)).toEqual({ providerID: "openai", modelID: "gpt-6.3-astra" })
  expect(startingModel([openai, openrouter], (model) => model.modelID !== RECOMMENDED && model.providerID !== "openai")).toEqual({
    providerID: "openrouter",
    modelID: "anthropic/claude-opus-5.6",
  })
  expect(startingModel([], () => true)).toBeUndefined()
})

test("the engine recommends the same one", () => {
  expect(readFileSync(join(import.meta.dir, "../../../../core/src/model.ts"), "utf8")).toContain(`const RECOMMENDED = "${RECOMMENDED}"`)
})
