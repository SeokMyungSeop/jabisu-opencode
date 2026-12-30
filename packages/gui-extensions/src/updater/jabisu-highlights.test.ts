import { describe, expect, test } from "bun:test"
import { highlightsOf, highlightsSince, JABISU_HIGHLIGHTS } from "./jabisu-highlights"

const item = (title: string) => ({ title, description: title })
const LIST = [
  { version: "1.6.0", items: [item("a"), item("b")] },
  { version: "1.5.10", items: [item("c")] },
  { version: "1.5.9", items: [item("d")] },
]

describe("자비수 highlights after an update", () => {
  test("shows the releases after the one last seen, up to the running one", () => {
    expect(highlightsSince("1.5.8", "1.5.10", LIST).map((x) => x.title)).toEqual(["c", "d"])
    expect(highlightsSince("1.5.9", "1.6.0", LIST).map((x) => x.title)).toEqual(["a", "b", "c"])
  })

  test("compares versions by number, so 1.5.10 comes after 1.5.9", () => {
    expect(highlightsSince("1.5.9", "1.5.10", LIST).map((x) => x.title)).toEqual(["c"])
  })

  test("shows nothing for the same version, a downgrade, or a version it cannot read", () => {
    expect(highlightsSince("1.5.10", "1.5.10", LIST)).toEqual([])
    expect(highlightsSince("1.6.0", "1.5.9", LIST)).toEqual([])
    expect(highlightsSince("local", "1.6.0", LIST)).toEqual([])
  })

  test("reads again the pages of the running release, or of the newest one before it", () => {
    expect(highlightsOf("1.6.0-2", LIST).map((x) => x.title)).toEqual(["a", "b"])
    expect(highlightsOf("1.5.11", LIST).map((x) => x.title)).toEqual(["c"])
    expect(highlightsOf("1.5.8", LIST)).toEqual([])
    expect(highlightsOf("local", LIST)).toEqual([])
  })

  test("keeps at most five pages", () => {
    const many = [{ version: "2.0.0", items: ["1", "2", "3", "4", "5", "6", "7"].map(item) }]

    expect(highlightsSince("1.0.0", "2.0.0", many)).toHaveLength(5)
  })

  test("every shipped release has a title and a description on each page", () => {
    for (const release of JABISU_HIGHLIGHTS)
      for (const page of release.items) expect(page.title && page.description).toBeTruthy()
  })

  test("shipped releases go newest first, so a jump over several shows the newest pages", () => {
    const shipped = JABISU_HIGHLIGHTS.map((release) => release.version)

    for (const [index, version] of shipped.entries())
      if (index > 0) expect(highlightsSince(version, shipped[index - 1]!)).not.toEqual([])
  })

  test("1.6.1 shows its own pages first after 1.6.0, and only them", () => {
    expect(highlightsSince("1.6.0", "1.6.1").map((item) => item.title)[0]).toBe("보고서에 넣을 그림을 정확하게")
    expect(highlightsSince("1.6.0", "1.6.1")).toHaveLength(4)
  })

  test("1.6.2 shows its own pages after 1.6.1, and only them", () => {
    expect(highlightsSince("1.6.1", "1.6.2").map((item) => item.title)).toEqual([
      "어디서나 자비수를 불러요",
      "막아 둔 주소와 파일 지우기를 더 꼼꼼히 살펴요",
      "한글 파일 이름이 깨지지 않아요",
      "아이콘과 로고가 바뀌었어요",
      "OpenCode 무료 모델은 뺐어요",
    ])
  })

  test("1.6.9 tells people coming from 1.6.1 what 1.6.2 changed too", () => {
    const pages = highlightsSince("1.6.1", "1.6.9")
    expect(pages.map((item) => item.title)).toEqual([
      "어디서든 자비수에게 맡겨요",
      "개인정보를 가려서 보내요",
      "말로 시켜 포스터와 삽화를 만들어요",
      "업무마다 한 장, 업무 카드",
      "로고가 바뀌고, 무료 모델은 1월까지예요",
    ])
    expect(pages.at(-1)?.description).toContain("2027년 1월 31일까지만")
    expect(highlightsOf("1.6.9-1")).toEqual(pages)
  })

  test("1.7.0 tells of schedules first, and keeps saying until when the free model is there", () => {
    const pages = highlightsSince("1.6.9", "1.7.0")
    expect(pages).toHaveLength(5)
    expect(pages[0]?.title).toBe("정한 시간에 알아서 일해요")
    expect(pages[0]?.description).toContain("요금이 들고")
    expect(pages.at(-1)?.description).toContain("2027년 1월 31일까지만")
    expect(highlightsOf("1.7.0-1")).toEqual(pages)
  })

  test("1.7.1 tells of choosing a schedule's AI first, and keeps saying until when the free model is there", () => {
    const pages = highlightsSince("1.7.0", "1.7.1")
    expect(pages.map((item) => item.title)).toEqual([
      "예약마다 일할 AI를 골라요",
      "엑셀과 PDF를 더 정확히 읽어요",
      "무료 모델은 1월까지예요",
    ])
    expect(pages.at(-1)?.description).toContain("2027년 1월 31일까지만")
    expect(highlightsOf("1.7.1-1")).toEqual(pages)
  })

  test("a test build such as 1.6.0-1 shows the pages of 1.6.0, also over the earlier test build 1.5.11-1", () => {
    expect(highlightsSince("1.5.10", "1.6.0-1")[0]?.title).toBe("자비수 계정으로 로그인")
    expect(highlightsSince("1.5.11-1", "1.6.0-1")).toHaveLength(5)
  })
})
