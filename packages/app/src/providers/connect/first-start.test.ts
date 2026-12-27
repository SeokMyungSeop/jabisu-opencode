import { expect, test } from "bun:test"
import { asksHowToStart, waysToStart } from "./first-start"

test("asks how to start only when 자비수 has nothing connected", () => {
  expect(asksHowToStart({ jabisu: true, connected: false })).toBe(true)
  // Connected but no model picked, or still loading: the person picks a model instead.
  expect(asksHowToStart({ jabisu: true, connected: true })).toBe(false)
  expect(asksHowToStart({ jabisu: true, connected: undefined })).toBe(false)
  // OpenCode keeps its own words.
  expect(asksHowToStart({ jabisu: false, connected: false })).toBe(false)
})

test("offers the free console through January 2027 in Korea, and not after", () => {
  const ways = (at: string) => waysToStart(Date.parse(at)).map((item) => item.way)
  expect(ways("2027-01-31T23:59:59+09:00")).toEqual(["account", "free", "key"])
  expect(ways("2027-02-01T00:00:00+09:00")).toEqual(["account", "key"])
})
