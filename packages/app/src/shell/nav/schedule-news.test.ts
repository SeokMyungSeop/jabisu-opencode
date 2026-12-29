import { expect, test } from "bun:test"
import { dict as en } from "@/runtime/i18n/en"
import { dict as ko } from "@/runtime/i18n/ko"
import { noticeOf } from "./schedule-news"

test("says what a schedule did, or what it reminds of, in Korean and English", () => {
  const news = { kind: "work", name: "받은 문서 정리", text: "정리해 줘", note: "명령 실행: del a.txt" } as const
  const outcomes = ["waiting", "done", "partly", "failed", "stopped"] as const
  const titles = outcomes.map((outcome) => noticeOf({ ...news, outcome }).title)
  expect(new Set(titles).size).toBe(outcomes.length)
  expect(noticeOf({ ...news, outcome: "waiting" }).body).toBe(news.note)
  // A reminder says its own words.
  const reminds = { ...news, kind: "remind", outcome: "reminded", text: "결과보고 내기" } as const
  const remind = noticeOf({ ...reminds, note: undefined })
  expect(remind).toEqual({ title: "jabisu.schedule.remind", body: "결과보고 내기" })
  // One shown after its time says when it was for.
  expect(noticeOf({ ...reminds, note: "어제 알릴 것이었어요." }).body).toBe("결과보고 내기\n(어제 알릴 것이었어요.)")

  for (const title of [...titles, remind.title])
    // The name is last: a long one is cut off, and took with it that the schedule waits for an answer.
    for (const dict of [ko, en] as Record<string, string>[]) expect(dict[title]).toMatch(/^[^{]+: \{\{name\}\}$/)
})
