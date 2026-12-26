import { expect, test } from "bun:test"
import { sessionLabel } from "./title"

test("names a conversation without a name in the app's language", () => {
  const stamped = "New session - 2026-12-26T01:02:03.000Z"

  expect(sessionLabel({ title: undefined }, "새 대화창")).toBe("새 대화창")
  expect(sessionLabel({ title: stamped }, "새 대화창")).toBe("새 대화창")
  expect(sessionLabel({ title: "보고서 초안" }, "새 대화창")).toBe("보고서 초안")
  expect(sessionLabel({ title: stamped })).toBe("New session")
})
