import { expect, test } from "bun:test"
import { dict } from "@/runtime/i18n/ko"
import { thinkingLabel } from "./thinking"

const korean: Record<string, string> = dict
const language = { t: (key: string) => korean[key] ?? key }

test("reads a model's thinking levels in Korean, and keeps a name the person gave one", () => {
  const levels = ["default", "none", "thinking", "minimal", "low", "medium", "high", "xhigh", "max"]
  const shown = levels.map((id) => thinkingLabel(id, language))

  expect(shown[0]).toBe("생각: 기본")
  expect(shown.every((label) => /^생각: [가-힣 ]+$/.test(label))).toBe(true)
  expect(new Set(shown).size).toBe(levels.length)
  expect(thinkingLabel("우리팀", language)).toBe("우리팀")
  expect(thinkingLabel("toString", language)).toBe("toString")
})
