import { expect, test } from "bun:test"
import { asksHowToStart } from "./first-start"

test("asks how to start only when 자비수 has nothing connected", () => {
  expect(asksHowToStart({ jabisu: true, connected: false })).toBe(true)
  // Connected but no model picked, or still loading: the person picks a model instead.
  expect(asksHowToStart({ jabisu: true, connected: true })).toBe(false)
  expect(asksHowToStart({ jabisu: true, connected: undefined })).toBe(false)
  // OpenCode keeps its own words.
  expect(asksHowToStart({ jabisu: false, connected: false })).toBe(false)
})
