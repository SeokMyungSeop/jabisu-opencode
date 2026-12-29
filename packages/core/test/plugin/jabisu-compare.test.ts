import { describe, expect, test } from "bun:test"
import { DocumentBlocks } from "@opencode/core/plugin/jabisu/compare/blocks"
import { DocumentCompare } from "@opencode/core/plugin/jabisu/compare/documents"
import { CompareTool } from "@opencode/core/plugin/jabisu/compare/tool"
import { AmendmentHwpx } from "@opencode/core/plugin/jabisu/law/amendment-hwpx"
import { Tool } from "@opencode/core/tool"
import { ReadDocument } from "@opencode/core/tool/read-document"
import { ToolFailure } from "@opencode/ai"
import { Agent } from "@opencode/schema/agent"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Effect, Exit } from "effect"
import path from "path"

const paper = (text: string): DocumentBlocks.Source => ({ text, converted: true, loose: false, sheet: false })
const typed = (text: string): DocumentBlocks.Source => ({ text, converted: false, loose: false, sheet: false })
const pdf = (text: string): DocumentBlocks.Source => ({ text, converted: true, loose: true, sheet: false })
const csv = (text: string): DocumentBlocks.Source => ({ text, converted: false, loose: false, sheet: true })
const compare = (make: typeof paper, before: string, after: string) =>
  DocumentCompare.compare(make(before), make(after))
const plain = (line: DocumentCompare.Change["before"]) => line.map((segment) => segment.text).join("")
const marked = (line: DocumentCompare.Change["before"]) =>
  line.filter((segment) => segment.underline).map((segment) => segment.text)
const show = (line: DocumentCompare.Change["before"]) =>
  line.map((segment) => (segment.underline ? `⟦${segment.text}⟧` : segment.text)).join("")
/** Both sides of every change with the changed words marked. */
const sides = (result: DocumentCompare.Result) =>
  result.changes.map((change) => [show(change.before), show(change.after)])

const PLAN = `# 2025년 시민 걷기대회 추진계획

Ⅰ. 추진 배경
 ○ 걷기 실천율이 41.2%에서 43.5%로 높아짐

Ⅱ. 행사 개요
 ○ 일시: 2025. 10. 18.(토) 09:00
 ○ 대상: 시민 1,200명
 ○ 장소: 가람호수공원 중앙광장

Ⅲ. 소요 예산

| 항목 | 금액 | 비고 |
| --- | --- | --- |
| 무대·음향 | 6,200천원 | 하루 임차 |
| 기념품 | 7,200천원 | 1,200개 |

Ⅳ. 행정 사항
 1. 체육진흥과는 행사를 총괄한다.
 2. 보건소는 건강 상담을 맡는다.`

describe("comparing two versions of a document", () => {
  test("finds every kind of change and says where each is", () => {
    const after = PLAN.replace("시민 1,200명", "시민 1,500명")
      .replace("7,200천원 | 1,200개", "9,000천원 | 1,500개")
      .replace(
        " 2. 보건소는 건강 상담을 맡는다.",
        " 2. 교통과는 주차 안내를 맡는다.\n 3. 비가 오면 실내 체육관에서 연다.",
      )
      .replace(" ○ 장소: 가람호수공원 중앙광장\n", "")
    const result = compare(paper, PLAN, after)

    expect(result.changes.map((change) => [change.kind, change.place, change.numbers])).toEqual([
      ["changed", "Ⅱ. 행사 개요", true],
      ["removed", "Ⅱ. 행사 개요", false],
      ["changed", "Ⅲ. 소요 예산", true],
      ["changed", "Ⅳ. 행정 사항", false],
      ["added", "Ⅳ. 행정 사항", false],
    ])
    expect(marked(result.changes[0]!.before)).toEqual(["1,200명"])
    expect(marked(result.changes[0]!.after)).toEqual(["1,500명"])
    expect(plain(result.changes[2]!.after)).toBe("기념품 | 9,000천원 | 1,500개")
    expect(plain(result.changes[1]!.before)).toContain("가람호수공원")
    expect(result.changes[1]!.after).toEqual([])
  })

  test("does not call spacing, line breaks, quotes or middle dots a change, but counts where they differ", () => {
    const before =
      "가. 「접수처」 앞에서 “안내”를 맡는다.\n나. 무대·음향을 빌린다.\n다. 비용은 나중에 정한다. 계약은 따로 한다."
    const after =
      '가. 「접수처」  앞에서 "안내"를 맡는다.\n나. 무대ㆍ음향을 빌린다.\n다. 비용은 나중에 정한다.\n계약은 따로 한다.'
    const result = compare(paper, before, after)

    expect(result.changes).toEqual([])
    expect(result.spacing).toBe(3)
  })

  test("lists a number, a mark or a merged cell that stands elsewhere, though every letter is the same", () => {
    const moved = (make: typeof paper, before: string, after: string) => {
      const result = compare(make, before, after)
      expect(result.changes.map((change) => change.gap)).toEqual([true])
      return sides(result)[0]
    }

    expect(moved(paper, "| 총무과 | 1 | 15 |", "| 총무과 | 11 | 5 |")).toEqual([
      "총무과 | ⟦1⟧ | ⟦15⟧",
      "총무과 | ⟦11⟧ | ⟦5⟧",
    ])
    expect(moved(paper, "| 김민수 | ○ |  |", "| 김민수 |  | ○ |")).toEqual([
      "김민수 | ⟦○⟧ | ⟦(빈칸)⟧",
      "김민수 | ⟦(빈칸)⟧ | ⟦○⟧",
    ])
    // Tabs are the cells of an old Word table, also an empty one at the start of a row.
    expect(moved(typed, "총무과\t1\t15", "총무과\t11\t5")).toEqual(["총무과 | ⟦1⟧ | ⟦15⟧", "총무과 | ⟦11⟧ | ⟦5⟧"])
    expect(moved(typed, "이름\t찬성\t반대\n\t○\t", "이름\t찬성\t반대\n\t\t○")).toEqual([
      "  | ⟦○⟧ | ⟦(빈칸)⟧",
      "  | ⟦(빈칸)⟧ | ⟦○⟧",
    ])
    expect(moved(csv, "총무과,1,15", "총무과,11,5")).toEqual(["총무과 | ⟦1⟧ | ⟦15⟧", "총무과 | ⟦11⟧ | ⟦5⟧"])
    // Columns lined up by hand, in a text file and in one cell.
    expect(moved(typed, "총무과 1 15", "총무과 11 5")).toEqual(["총무과 ⟦1 15⟧", "총무과 ⟦11 5⟧"])
    expect(moved(typed, "김민수  ○", "김민수           ○")[1]).toBe("⟦김민수 ··········· ○⟧")
    expect(moved(paper, "| 심사 | 1 15 |", "| 심사 | 11 5 |")).toEqual(["심사 | ⟦1 15⟧", "심사 | ⟦11 5⟧"])
    expect(moved(pdf, "## Page 1\n총무과 1 15 끝", "## Page 1\n총무과 11 5 끝")).toEqual([
      "총무과 ⟦1 15⟧ 끝",
      "총무과 ⟦11 5⟧ 끝",
    ])

    // How far a merged cell reaches is how long something lasts, or whose work it is.
    const months = [1, 2, 3, 4, 5].map((month) => `<th>${month}월</th>`).join("")
    const plan = (recruit: number) =>
      `<table><tr><th>업무</th>${months}</tr><tr><td>일정</td><td colspan="${recruit}">참가자 모집</td><td colspan="${5 - recruit}">서류 심사</td></tr></table>`
    expect(sides(compare(paper, plan(3), plan(2)))).toEqual([
      [
        "일정 | 참가자 모집 ⟦⟨1월~3월⟩⟧ | 서류 심사 ⟦⟨4월~5월⟩⟧",
        "일정 | 참가자 모집 ⟦⟨1월~2월⟩⟧ | 서류 심사 ⟦⟨3월~5월⟩⟧",
      ],
    ])
    const team = (rows: number) =>
      `<table><tr><td>담당</td><td>할 일</td></tr><tr><td rowspan="${rows}">총무과</td><td>예산 편성</td></tr><tr><td>물품 구매</td></tr><tr>${rows < 3 ? "<td></td>" : ""}<td>시설 점검</td></tr></table>`
    const work = compare(paper, team(3), team(2))
    expect(sides(work)).toEqual([["⟦〃 총무과⟧ | 시설 점검", "⟦(빈칸)⟧ | 시설 점검"]])
    expect(work.changes[0]!.head).toBe("담당 | 할 일")
    // The label of a merged cell is one change, not one for each row it covers.
    expect(sides(compare(paper, team(3), team(3).replace("총무과", "기획과")))).toEqual([
      ["⟦총무과⟧ | 예산 편성", "⟦기획과⟧ | 예산 편성"],
    ])

    // Tabs that only indent, spaced out headings and a wider gap after a bullet say nothing.
    for (const [before, after] of [
      ["\t본문이다.", "본문이다."],
      ["공 고", "공   고"],
      ["○ 대상", "○  대상"],
      ["길이 3 m", "길이 3m"],
    ])
      expect(compare(typed, before!, after!)).toMatchObject({ changes: [], spacing: 1 })
  })

  test("marks only the words that changed", () => {
    const pairs = [
      ["을은 자료를 제3자에게 제공할 수 없다.", "을은 자료를 제3자에게 제공할 수 있다."],
      ["계약 금액은 18,500,000원으로 하고 나눠서 준다.", "계약 금액은 19,800,000원으로 하고 나눠서 준다."],
      ["동의: ☑ 동의함 ☐ 동의하지 않음", "동의: ☐ 동의함 ☑ 동의하지 않음"],
      ["을은 결과를 지체 없이 알린다.", "을은 결과를 갑에게 지체 없이 알린다."],
    ]

    expect(pairs.map(([before, after]) => sides(compare(paper, before!, after!))[0])).toEqual([
      ["을은 자료를 제3자에게 제공할 수 ⟦없다⟧.", "을은 자료를 제3자에게 제공할 수 ⟦있다⟧."],
      ["계약 금액은 ⟦18,500,000원⟧으로 하고 나눠서 준다.", "계약 금액은 ⟦19,800,000원⟧으로 하고 나눠서 준다."],
      ["동의: ⟦☑⟧ 동의함 ⟦☐⟧ 동의하지 않음", "동의: ⟦☐⟧ 동의함 ⟦☑⟧ 동의하지 않음"],
      ["을은 결과를 지체 없이 알린다.", "을은 결과를 ⟦갑에게⟧ 지체 없이 알린다."],
    ])
  })

  test("flags amounts written in words, signs and circled numbers as numbers", () => {
    const numbers = (before: string, after: string) => compare(paper, before, after).changes[0]!.numbers

    expect(numbers("계약 금액은 일금 오백만원으로 한다.", "계약 금액은 일금 육백만원으로 한다.")).toBe(true)
    expect(numbers("지난해보다 △5% 바뀌었다.", "지난해보다 ▲5% 바뀌었다.")).toBe(true)
    expect(numbers("참가비는 ①안으로 정한다.", "참가비는 ②안으로 정한다.")).toBe(true)
    expect(numbers("담당은 이영희 주무관이다.", "담당은 김민수 주무관이다.")).toBe(false)
  })

  test("tells a paragraph that moved from one taken out and another put in", () => {
    const lines = [
      "1. 접수는 누리집에서 받는다.",
      "2. 안전 요원을 스물네 명 둔다.",
      "3. 구급차를 두 대 둔다.",
      "4. 기념품을 나눠 준다.",
    ]
    const result = compare(paper, lines.join("\n"), [lines[3], lines[0], lines[1], lines[2]].join("\n"))

    expect(result.changes.map((change) => change.kind)).toEqual(["moved"])
    expect(plain(result.changes[0]!.after)).toBe("4. 기념품을 나눠 준다.")
  })

  test("says whose duty a sentence was when it moved under another heading", () => {
    const [duty, none] = ["○ 보증금 5,000만원을 낸다", "○ 해당 없음"]
    const result = compare(
      paper,
      `□ 갑의 의무\n${duty}\n○ 자료를 준다\n□ 을의 의무\n○ 비밀을 지킨다`,
      `□ 갑의 의무\n○ 자료를 준다\n□ 을의 의무\n○ 비밀을 지킨다\n${duty}`,
    )

    expect(result.changes).toHaveLength(1)
    expect(result.changes[0]).toMatchObject({ kind: "moved", place: "□ 을의 의무", from: { place: "□ 갑의 의무" } })

    // Words as common as these are not the same ones moved.
    const common = compare(paper, `□ 가\n${none}\n□ 나\n○ 있다`, `□ 가\n□ 나\n○ 있다\n${none}`)
    expect(common.changes.map((change) => change.kind)).toEqual(["removed", "added"])
  })

  test("finds a slide that moved with all its lines, and names the parts outside a document's body", () => {
    const slides = ["배경\n걷기 실천율이 낮다.", "목표\n1,200명", "예산\n18,500천원"]
    const deck = (all: readonly string[]) => all.map((text, index) => `## Slide ${index + 1}: ${text}`).join("\n\n")
    const result = compare(paper, deck(slides), deck([slides[0]!, slides[2]!, slides[1]!]))

    expect(result.changes.map((change) => [change.kind, change.from?.page, change.page])).toEqual([
      ["moved", 2, 3],
      ["moved", 2, 3],
    ])
    expect(compare(paper, deck(slides), deck(slides.slice(1))).changes.map((change) => change.kind)).toEqual([
      "removed",
      "removed",
    ])

    const letter = (header: string, note: string) =>
      `본문[^1]이다.\n\n### Footnotes\n[^1]: ${note}\n\n### Header\n${header}`
    const parts = compare(paper, letter("대외비 2025", "국비 50%"), letter("대외비 2026", "국비 70%"))
    expect(parts.changes.map((change) => change.place)).toEqual(["각주", "머리말"])
    // A note put in before another moves its number, which is no change to the text around it.
    expect(compare(paper, "가[^1] 나", "가[^2] 나")).toMatchObject({ changes: [], same: 1 })
  })

  test("does not take a sentence about an article for the heading of what follows", () => {
    const law = (end: string) =>
      `제3조(지원) 시장은 지원할 수 있다.\n제3조에 따른 지원은 예산으로 한다.\n제3조 제1항의 지원은 한 번만 한다.\n끝은 ${end}이다.`

    expect(compare(paper, law("3월"), law("4월")).changes[0]!.place).toBe("제3조(지원) 시장은 지원할 수 있다.")
  })

  test("reads tables with merged cells, which come as HTML, row by row", () => {
    const table = (count: string) =>
      `<table><tr><th rowspan="2">구분</th><th colspan="2">인원 &amp; 비율</th></tr><tr><td>목표</td><td>실적<br>(명)</td></tr><tr><td>걷기</td><td>1,200</td><td>${count}</td></tr></table>`
    const result = compare(paper, table("1,340"), table("1,430"))

    expect(result.before).toBe(3)
    expect(result.changes.map((change) => plain(change.after))).toEqual(["걷기 | 1,200 | 1,430"])
    expect(DocumentBlocks.read(paper(table("1"))).blocks.map((block) => block.text)).toEqual([
      "구분 | 인원 & 비율 ⟨가로2칸⟩",
      "〃 구분 | 목표 | 실적 (명)",
      "걷기 | 1,200 | 1",
    ])
    // A break inside a cell is no change, and an empty row is counted.
    expect(compare(paper, "| 가 | 모집<br>공고 |", "| 가 | 모집 공고 |").changes).toEqual([])
    expect(compare(paper, "| 가 | 나 |", "| 가 | 나 |\n|  |  |")).toMatchObject({
      changes: [],
      blank: { before: 0, after: 1 },
    })
  })

  test("reads a sheet cell by cell, with commas and line breaks inside a cell", () => {
    const before = '사업,내용,금액\n걷기,"물, 모자\n그리고 ""깃발""",500\n무대,,300\n,,'
    const result = compare(csv, before, before.replace("500", "700").replace("무대,,300", "무대,임차,300"))

    expect(sides(result)).toEqual([
      ['걷기 | 물, 모자 그리고 "깃발" | ⟦500⟧', '걷기 | 물, 모자 그리고 "깃발" | ⟦700⟧'],
      ["무대 | ⟦(빈칸)⟧ | 300", "무대 | ⟦임차⟧ | 300"],
    ])
    expect(result.blank).toEqual({ before: 1, after: 1 })

    const book = (name: string, note: string) => ({
      ...paper(`## Sheet: ${name}\n가,1\n\n## Sheet: 메모 있는 시트\n나,2\n### Comments\n- B1: ${note}`),
      sheet: true,
    })
    const renamed = DocumentCompare.compare(book("예산", "확정 전"), book("결산", "확정"))
    expect(renamed.changes.map((change) => [change.place, plain(change.after)])).toEqual([
      ["시트 「결산」", "시트 이름: 결산"],
      ["메모", "- B1: 확정"],
    ])
  })

  test("ignores where a PDF breaks its lines, even inside a word, and names the page of a change", () => {
    const before =
      "## Page 1\n시민 걷기대회는 해마다 가을에 여는 행\n사이다. 올해는 참가 인원을 늘린다.\n\n## Page 2\n예산은 18,500천원이며 군비로 마련한다."
    const after =
      "## Page 1\n시민 걷기대회는 해마다 가을에 여는\n행사이다. 올해는 참가 인원을 늘린\n다.\n\n## Page 2\n(no text on this page; it may be a scanned image)\n\n## Page 3\n예산은 19,800천원이며 군비로 마련한다."
    const result = compare(pdf, before, after)

    expect(result.unit).toBe("word")
    expect(result.changes).toHaveLength(1)
    expect(result.changes[0]).toMatchObject({ kind: "changed", page: 3, numbers: true })
    expect(marked(result.changes[0]!.after)).toEqual(["19,800천원이며"])
  })

  test("compares a Hangul document with its PDF, which has no cells to be merged", () => {
    const made =
      '<table><tr><th>담당</th><th>1월</th><th>2월</th></tr><tr><td rowspan="2">총무과</td><td colspan="2">모집 100명</td></tr><tr><td>심사</td><td></td></tr></table>'
    const printed = (count: number) => pdf(`## Page 1\n담당 1월 2월\n총무과 모집 ${count}명\n심사`)

    expect(DocumentCompare.compare(paper(made), printed(100)).changes).toEqual([])
    expect(sides(DocumentCompare.compare(paper(made), printed(200)))).toEqual([
      ["담당 1월 2월 총무과 모집 ⟦100명⟧ 심사", "담당 1월 2월 총무과 모집 ⟦200명⟧ 심사"],
    ])
  })

  test("is not held up by a broken table that says a cell is a billion wide", () => {
    const table = (text: string) => `<table><tr><td colspan="1000000000" rowspan="1000000000">${text}</td></tr></table>`
    const started = performance.now()

    expect(compare(paper, table("가"), table("나")).changes).toHaveLength(1)
    expect(performance.now() - started).toBeLessThan(500)
  })

  test("tells the changes in a PDF apart, and shows where words were put in or taken out", () => {
    const page = (text: string) => `## Page 1\n${text}`
    const table = (values: readonly string[]) => page(`인건비 ${values[0]} 재료비\n${values[1]} 여비 ${values[2]}`)
    const amounts = compare(pdf, table(["700", "500", "60"]), table(["900", "300", "80"]))
    expect(amounts.changes.map((change) => [marked(change.before), marked(change.after)])).toEqual([
      [["700"], ["900"]],
      [["500"], ["300"]],
      [["60"], ["80"]],
    ])
    const line = compare(pdf, page("목표 1,200 340 28 명"), page("목표 1,300 340 31 명"))
    expect(line.changes.map((change) => marked(change.after))).toEqual([["1,300"], ["31"]])

    // The line also breaks inside 계약을 on the one side, which is no part of the change.
    const words = compare(
      pdf,
      page("을이 어기면 서면으로 알린 뒤 계약을 해지할 수 있다. 끝."),
      page("을이 어기면 계\n약을 해지할 수 있다. 끝."),
    )
    expect(words.changes.map((change) => change.kind)).toEqual(["removed"])
    expect(sides(words)).toEqual([
      ["을이 어기면 ⟦서면으로 알린 뒤⟧ 계약을 해지할 수 있다. 끝.", "을이 어기면 ⟦∨⟧ 계 약을 해지할 수 있다. 끝."],
    ])
  })

  test("does not list items that only moved down a number, but says how many, and never takes a date for a number", () => {
    const items = ["신청서를 낸다.", "서류를 확인한다.", "현장을 살핀다.", "결과를 알린다.", "보조금을 준다."]
    const list = (all: readonly string[]) => all.map((text, index) => `${index + 1}. ${text}`).join("\n")
    const added = compare(paper, list(items), list(["자격을 따져 본다.", ...items]))

    expect(added.changes.map((change) => [change.kind, plain(change.after)])).toEqual([
      ["added", "1. 자격을 따져 본다."],
    ])
    expect(added.renumbered.map((change) => plain(change.after))).toEqual(
      items.map((text, index) => `${index + 2}. ${text}`),
    )

    // One or two are worth a line each.
    const few = compare(paper, "가. 신청서를 낸다.", "나. 신청서를 낸다.")
    expect([few.changes.length, few.renumbered.length]).toEqual([1, 0])

    const rows = (names: readonly string[]) =>
      names.map((name, index) => `| ${index + 1} | ${name} | 1,000 |`).join("\n")
    const inserted = compare(
      paper,
      rows(["가온", "나래", "다솜", "라온"]),
      rows(["새로", "가온", "나래", "다솜", "라온"]),
    )
    expect([sides(inserted), inserted.renumbered.length]).toEqual([[["", "⟦1 | 새로 | 1,000⟧"]], 4])

    // Numbers that do not count up from one are what the line says: days, amounts, a list with one taken out.
    for (const [before, after] of [
      [
        [5, 12, 19, 26].map((day) => `1. ${day}.(월) 업무 회의`),
        [5, 12, 19, 26].map((day) => `4. ${day}.(월) 업무 회의`),
      ],
      [
        ["10.(금) 개회식", "11.(토) 본행사", "12.(일) 폐회식"],
        ["17.(금) 개회식", "18.(토) 본행사", "19.(일) 폐회식"],
      ],
      [
        ["| 10.(금) | 개회 |", "| 11.(토) | 행사 |", "| 12.(일) | 폐회 |"],
        ["| 17.(금) | 개회 |", "| 18.(토) | 행사 |", "| 19.(일) | 폐회 |"],
      ],
      [
        ["10. 개회식", "11. 본행사", "12. 폐회식"],
        ["17. 개회식", "18. 본행사", "19. 폐회식"],
      ],
      [
        ["| 20 | 의자 |", "| 21 | 책상 |", "| 22 | 천막 |"],
        ["| 30 | 의자 |", "| 31 | 책상 |", "| 32 | 천막 |"],
      ],
    ]) {
      const result = compare(paper, before!.join("\n"), after!.join("\n"))
      expect([result.changes.length, result.renumbered.length]).toEqual([before!.length, 0])
      expect(result.changes.every((change) => change.numbers)).toBe(true)
    }
    // How many of each: only the first says that these are not a list's numbers.
    const wanted = (first: number) =>
      ["의자", "책상", "천막", "현수막", "물"].map((name, index) => `| ${index + first} | ${name} |`).join("\n")
    expect(compare(paper, wanted(1), wanted(2))).toMatchObject({ changes: { length: 5 }, renumbered: [] })
    // An item whose number and spacing both changed is not only renumbered.
    const counts = (first: number, value: string) =>
      Array.from({ length: 4 }, (_, index) => `| ${index + first} | 부서${index} | ${value} |`).join("\n")
    const both = compare(paper, counts(1, "1 15"), `| 1 | 새 부서 | 0 |\n${counts(2, "11 5")}`)
    expect([both.changes.length, both.renumbered.length]).toEqual([5, 0])
  })

  test("leaves out the page numbers of a PDF, which move with every page put in, and counts them", () => {
    const page = (number: number, text: string) => `## Page ${number}\n${text}\n- ${number} -`
    const texts = ["첫째 쪽의 글이다.", "둘째 쪽의 글이다.", "예산은 300"]
    const make = (all: readonly string[]) => all.map((text, index) => page(index + 1, text)).join("\n\n")
    const result = compare(pdf, make(texts), make([texts[0]!, "새로 끼운 쪽이다.", ...texts.slice(1)]))

    expect(result.changes.map((change) => [change.kind, marked(change.after), change.page])).toEqual([
      ["added", ["새로 끼운 쪽이다."], 2],
    ])
    expect(result.folios).toBe(7)
    // A number that is all a page says is not its page number.
    expect(compare(pdf, "## Page 1\n1200", "## Page 1\n1500").changes).toHaveLength(1)
    // Nor is a year on the cover or a total at the foot.
    const report = (year: number, total: number) =>
      `## Page 1\n${year}\n걷기대회 추진계획\n\n## Page 2\n총무과 120\n세무과 80\n${total}`
    expect(compare(pdf, report(2025, 200), report(2026, 300))).toMatchObject({
      changes: [{ page: 1 }, { page: 2 }],
      folios: 0,
    })
  })

  test("pairs the rows of a long table in which every row changed", () => {
    const table = (rate: number) =>
      Array.from(
        { length: 1_500 },
        (_, index) => `| 사업 ${index * 7} | 담당 ${index % 40}팀 | ${1_000 + index * rate}천원 |`,
      ).join("\n")
    const result = compare(paper, table(3), table(4))

    expect(result.changes.filter((change) => change.kind !== "changed")).toEqual([])
    expect(result.changes).toHaveLength(1_499)
    expect(marked(result.changes.at(-1)!.after)).toEqual(["6,996천원".replace(",", "")])
  })

  test("leaves the text of a plain file as it is written", () => {
    const text = (rate: string) => `# 제목\n| 표처럼 생긴 줄 |\n비율 ${rate}`

    expect(DocumentBlocks.read(typed(text("1"))).blocks.map((block) => block.text)).toEqual([
      "# 제목",
      "| 표처럼 생긴 줄 |",
      "비율 1",
    ])
    expect(compare(typed, text("1"), text("2")).changes).toHaveLength(1)
  })

  // The promise the tool makes: whatever was edited, both documents can be put together again from what is reported.
  test("leaves nothing out, whatever was edited", () => {
    let seed = 20261229
    const next = (limit: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return Math.floor((seed / 2147483648) * limit)
    }
    const words =
      "사업 예산 담당 부서 결과 보고 계획 시민 참여 점검 기한 자료 제출 승인 변경 정산 교육 안전 시설 운영".split(" ")
    const sentence = () =>
      `${Array.from({ length: 4 + next(9) }, () => words[next(words.length)]).join(" ")} ${next(9999)}`
    const line = () =>
      [
        () => `| ${sentence()} | ${next(999)}천원 | |`,
        () => `| ${1 + next(9)} | ${words[next(words.length)]} | ${next(99)} |`,
        () => `${1 + next(9)}. ${sentence()}`,
        () => `□ ${words[next(words.length)]}`,
        sentence,
        sentence,
        sentence,
      ][next(7)]!()
    const bare = (text: string) => text.replace(/\(빈칸\)|[\s·]/g, "")

    for (let round = 0; round < 400; round++) {
      const before = Array.from({ length: 1 + next(40) }, line)
      const after = before.flatMap((text) => {
        const kind = next(14)
        if (kind === 0) return []
        if (kind === 1) return [text, line()]
        if (kind === 2) return [text.replace(/\d+/, String(next(9999)))]
        if (kind === 3) return [text.replace(words[next(words.length)]!, words[next(words.length)]!)]
        if (kind === 4) return [text.replace(" ", "  ")]
        if (kind === 5) return [text.replace(/^(\D*)(\d+)/, (_, ahead, number) => `${ahead}${Number(number) + 1}`)]
        return [text]
      })
      if (next(4) === 0 && after.length > 3) after.push(after.splice(next(after.length), 1)[0]!)

      for (const make of [paper, pdf]) {
        const [left, right] = [make(before.join("\n")), make(after.join("\n"))]
        const [one, other] = [DocumentBlocks.read(left).blocks, DocumentBlocks.read(right).blocks]
        const result = DocumentCompare.compare(left, right)
        const count = (kind: string) => result.changes.filter((change) => change.kind === kind).length

        if (result.unit === "word") {
          const words = (blocks: typeof one) =>
            blocks.flatMap((block) => block.text.split(/\s+/).filter((word) => word && word !== "|")).length
          expect([result.before, result.after]).toEqual([words(one), words(other)])
          if (one.map((block) => bare(block.text)).join("") !== other.map((block) => bare(block.text)).join(""))
            expect(result.changes.length).toBeGreaterThan(0)
          continue
        }
        const both = result.same + result.renumbered.length + count("changed") + count("moved")
        expect(both + count("removed")).toBe(one.length)
        expect(both + count("added")).toBe(other.length)
        // Taking each reported side out of its document leaves the same paragraphs on both.
        const rest = (blocks: typeof one, side: "before" | "after") => {
          const keys = blocks.map((block) => bare(block.text))
          for (const change of [...result.changes, ...result.renumbered]) {
            const text = bare(plain(change[side]))
            if (!text) continue
            const at = keys.indexOf(text)
            expect(at).toBeGreaterThanOrEqual(0)
            keys.splice(at, 1)
          }
          return keys.toSorted()
        }
        expect(rest(one, "before")).toEqual(rest(other, "after"))
      }
    }
  })

  test("answers in time on a long document, and on two that have little in common", () => {
    const long = (seed: number) =>
      Array.from(
        { length: 20_000 },
        (_, index) =>
          `${index + 1}. 부서 ${(index * seed) % 977}은 자료 ${(index * 7 + seed) % 389}부를 ${(index * seed) % 30}일 안에 낸다.`,
      ).join("\n")
    const text = long(13)
    const timed = (before: string, after: string, make: typeof paper) => {
      const started = performance.now()
      const result = compare(make, before, after)
      return { result, took: performance.now() - started }
    }
    const edited = timed(
      text,
      text.replaceAll("자료 100부", "자료 900부").replace("\n4000.", "\n덧붙인 줄\n4000."),
      paper,
    )

    expect(edited.result.changes.length).toBeGreaterThan(10)
    expect(edited.took).toBeLessThan(1_000)
    // One paragraph as long as a book, as a transcript may be, still has its one word marked.
    const spoken = Array.from({ length: 60_000 }, (_, index) => `말${(index * 13) % 997}`).join(" ")
    const speech = timed(spoken, spoken.replace("말500", "다른말"), paper)
    expect(marked(speech.result.changes[0]!.after)).toEqual(["다른말"])
    expect(speech.took).toBeLessThan(1_500)
    for (const make of [paper, pdf]) {
      const other = timed(text, long(29), make)
      expect(other.result.changes.length).toBeGreaterThan(0)
      expect(other.took).toBeLessThan(4_000)
    }
  })

  test("refuses what is too long at once instead of leaving some of it out", () => {
    const rows = Array.from({ length: DocumentBlocks.MAX_BLOCKS + 1 }, (_, index) => `${index},이름`).join("\n")

    for (const make of [csv, typed]) expect(() => compare(make, rows, rows)).toThrow(DocumentBlocks.TooLong)
  })
})

/** A PDF of two pages: one with a line of text, and one with nothing. */
function paperless(text: string) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 6 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>",
  ]
  let file = "%PDF-1.4\n"
  const offsets = objects.map((object, index) => {
    const offset = file.length
    file += `${index + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const start = file.length
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`

  return new TextEncoder().encode(file)
}

describe("doc_compare", () => {
  const context = {
    sessionID: Session.ID.make("ses_compare"),
    agent: Agent.ID.make("build"),
    messageID: SessionMessage.ID.make("msg_compare"),
    id: Tool.CallID.make("call_compare"),
  }

  const run = async (
    files: Readonly<Record<string, string | Uint8Array | ToolFailure>>,
    input: Partial<typeof CompareTool.Input.Type> = {},
    size?: number,
    // The name a table goes under when the one asked for is taken.
    name = (file: string) => file,
  ) => {
    const saved: { file: string; bytes: Uint8Array }[] = []
    const tool = CompareTool.tool({
      open: (file) => {
        const content = files[file]
        if (content === undefined || content instanceof ToolFailure)
          return Effect.fail(content ?? new ToolFailure({ message: `no ${file}` }))
        const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content
        return Effect.succeed({ size: size ?? bytes.length, bytes: Effect.succeed(bytes) })
      },
      save: (file, bytes) => Effect.sync(() => (saved.push({ file, bytes }), `작업실/${name(file)}`)),
    })
    const [before, after] = Object.keys(files)
    const exit = await Effect.runPromiseExit(
      tool.execute({ before: before!, after: after ?? before!, ...input }, context),
    )

    return { exit, saved, content: Exit.isSuccess(exit) ? exit.value.content : String(exit.cause) }
  }

  test("lists what changed with its words marked, and says what it did not compare", async () => {
    const { content, exit } = await run({
      "2025 계획.txt": "Ⅱ. 행사 개요\n ○ 대상: 시민 1,200명\n ○ 장소: 가람호수공원  광장\n ○ 준비물: 물과 모자",
      "2026 계획.txt":
        "Ⅱ. 행사 개요\n ○ 대상: 시민 1,500명\n ○ 장소: 가람호수공원 광장\n ○ 비가 오면 실내 체육관에서 연다",
    })

    expect(content).toContain("달라진 곳 3곳: 고침 1(숫자가 바뀐 곳 1), 더함 1, 뺌 1, 자리 옮김 0.")
    expect(content).toContain(
      "1. [고침·숫자] Ⅱ. 행사 개요\n   전: ○ 대상: 시민 ⟦1,200명⟧\n   후: ○ 대상: 시민 ⟦1,500명⟧",
    )
    expect(content).toContain("[뺌] Ⅱ. 행사 개요\n   전: ○ 준비물: 물과 모자")
    expect(content).toContain("[더함] Ⅱ. 행사 개요\n   후: ○ 비가 오면 실내 체육관에서 연다")
    expect(content).toContain(
      "다르지만 목록에 넣지 않은 것(사용자에게도 알린다):\n- 띄어쓰기·줄바꿈·따옴표 모양만 다른 곳 1곳",
    )
    expect(content).toContain("그림과 도장")
    expect(Exit.isSuccess(exit) && exit.value.output).toEqual({
      changed: 1,
      added: 1,
      removed: 1,
      moved: 0,
      numbers: 1,
      same: 2,
    })
  })

  test("tells the same file from two files that only say the same", async () => {
    const same = await run({ "가.txt": "같은 글", "나.txt": "같은 글" }, { file: "표.hwpx" })

    expect(same.content).toContain("그림과 모양까지 똑같은 파일이다")
    expect(same.content).not.toContain("견주지 않은 것")
    expect(same.saved).toEqual([])

    const { content } = await run({ "가.txt": "같은 글", "나.txt": "같은 글\n" })
    expect(content).toContain("똑같은 파일은 아니다")
    expect(content).toContain("「같은 문서」라고 잘라 말하지 말고")
    expect(content).toContain("견주지 않은 것")
    expect(content).not.toContain("숫자·날짜·금액이 바뀐 곳을 먼저")
  })

  test("stops a long list where it says it did, and goes on from there without a gap", async () => {
    const lines = (word: string) =>
      Array.from(
        { length: 400 },
        (_, index) => `${index + 1}번 항목은 ${word} 담당 부서가 ${"자료를 모아 ".repeat(8)}정리한다`,
      ).join("\n")
    const files = { "전.txt": lines("처음"), "후.txt": lines("새로") }
    const seen: number[] = []
    let from = 1

    for (let call = 0; call < 20; call++) {
      const { content } = await run(files, { from })
      expect(content.length).toBeLessThan(CompareTool.MAX_LENGTH + 2_000)
      seen.push(...[...content.matchAll(/^(\d+)\. \[고침\]/gm)].map((match) => Number(match[1])))
      const next = /from: (\d+)/.exec(content)?.[1]
      if (!next) break
      expect(content).toContain("다 보기 전에는 「모두」라고 말하지 않는다")
      from = Number(next)
    }
    expect(seen).toEqual(Array.from({ length: 400 }, (_, index) => index + 1))
    expect((await run(files, { from: 401 })).content).toContain("There are only 400 changes")
    expect((await run(files, { from: 0 })).content).toContain("whole number")
  })

  test("saves every change as a Hangul table, not only the ones listed", async () => {
    const lines = (word: string) =>
      Array.from(
        { length: 300 },
        (_, index) => `${index + 1}번 항목은 ${word} 담당 부서가 ${"자료를 모아 ".repeat(10)}정리한다`,
      ).join("\n")
    const { saved, content } = await run(
      { "전.txt": `Ⅰ. 개요\n${lines("처음")}`, "후.txt": `Ⅰ. 개요\n${lines("새로")}` },
      { file: "변경 대비표.hwpx" },
    )

    expect(content).toContain("한글 파일로 저장했다: 작업실/변경 대비표.hwpx")
    const text = await ReadDocument.text("hwpx", saved[0]!.bytes)
    expect(text).toContain("바뀌기 전")
    expect(text).toContain("바뀐 뒤")
    expect(text).toContain("300번 항목은 새로")
    expect(text).toContain("[Ⅰ. 개요]")
    expect((await run({ "전.txt": "가", "후.txt": "나" }, { file: "표.docx" })).content).toContain("must end in .hwpx")

    const none = await run({ "전.txt": "같음", "후.txt": "같 음" }, { file: "표.hwpx" })
    expect(none.saved).toEqual([])
    expect(none.content).toContain("달라진 내용이 없어 파일은 만들지 않았다")
  })

  test("writes each side of the table in its own column, under where it was, with the changed words underlined", async () => {
    const list = (first: number) =>
      ["신청서를 낸다.", "서류를 확인한다.", "현장을 살핀다."].map((text, index) => `${first + index}. ${text}`)
    const { saved } = await run(
      {
        "전.txt": ["□ 갑의 의무", "보증금 500만원을 낸다", "□ 을의 의무", "기한은 5월로 한다", ...list(1)].join("\n"),
        "후.txt": [
          "□ 갑의 의무",
          "□ 을의 의무",
          "기한은 6월로 한다",
          "1. 자격을 따져 본다.",
          ...list(2),
          "보증금 500만원을 낸다",
        ].join("\n"),
      },
      { file: "변경 대비표.hwpx" },
    )
    const text = await ReadDocument.text("hwpx", saved[0]!.bytes)
    const rows = text.split("\n").filter((line) => line.startsWith("|"))
    const cells = rows.map((row) => row.split("|").map((cell) => cell.trim()))

    expect(cells[0]!.slice(1, 3)).toEqual(["바뀌기 전", "바뀐 뒤"])
    expect(cells.slice(2).map((row) => row.slice(1, 3))).toEqual([
      ["[□ 을의 의무]<br>기한은 5월로 한다", "[□ 을의 의무]<br>기한은 6월로 한다"],
      ["[□ 을의 의무]<br><신 설>", "[□ 을의 의무]<br>1. 자격을 따져 본다."],
      ["[□ 갑의 의무]<br>보증금 500만원을 낸다", "[□ 을의 의무]<br>보증금 500만원을 낸다<br>(자리를 옮김)"],
      [
        "(번호만 밀린 항목 3개)<br>처음 것: 「1. 신청서를 낸다.」",
        "내용이 같아 하나하나 적지 않음<br>처음 것: 「2. 신청서를 낸다.」",
      ],
    ])
    // Only the words that changed are in the underlined style.
    const section = new TextDecoder().decode(saved[0]!.bytes)
    const under = [...section.matchAll(/charPrIDRef="1"><hp:t>([^<]*)</g)].map((match) => match[1])
    expect(under).toEqual(["5월", "6월"])
  })

  test("says when the table had to go under another name, so that no file is written over", async () => {
    const { content } = await run(
      { "전.txt": "금액 100", "후.txt": "금액 200" },
      { file: "변경 대비표.hwpx" },
      undefined,
      () => "변경 대비표 (2).hwpx",
    )

    expect(content).toContain("한글 파일로 저장했다: 작업실/변경 대비표 (2).hwpx")
    expect(content).toContain("덮어쓰지 않고 새 이름으로 저장했다")
    const plain = await run({ "전.txt": "금액 100", "후.txt": "금액 200" }, { file: "변경 대비표.hwpx" })
    expect(plain.content).not.toContain("새 이름으로")
  })

  test("says what the reader of a Word, Hangul or Excel file passes over", async () => {
    const row = (text: string) => [{ before: [[{ text, underline: false }]], after: [[{ text, underline: false }]] }]
    const hangul = (text: string) => AmendmentHwpx.document(["문서"], [row(text)])
    const { utils, write } = await import("xlsx")
    const sheet = (value: number) => {
      const book = utils.book_new()
      utils.book_append_sheet(book, utils.aoa_to_sheet([["사업비", value]]), "예산")
      return new Uint8Array(write(book, { type: "array", bookType: "xlsx" }))
    }
    const old = (await run({ "작년.hwpx": hangul("목표 100명"), "올해.hwpx": hangul("목표 200명") })).content
    const mixed = (await run({ "작년.xlsx": sheet(100), "올해.hwpx": hangul("사업비 200") })).content

    expect(old).toContain("⟦200명⟧")
    expect(old.match(/한글 파일의 메모, 숨은 설명, 글맵시, 링크 주소는 읽지 못했다/g)).toHaveLength(1)
    expect(old).not.toContain("엑셀 파일")
    expect(mixed).toContain("수식, 차트, 합친 칸, 숨김 표시는 견주지 않았다")
    expect(mixed).toContain("한글 파일의 메모")

    const word = (text: string) =>
      AmendmentHwpx.zip([
        {
          name: "word/document.xml",
          data: new TextEncoder().encode(
            `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
          ),
        },
      ])
    const letters = (await run({ "작년.docx": word("금액 100"), "올해.docx": word("금액 200") })).content
    expect(letters).toContain("변경 내용 추적은 모두 받아들인 것으로 보았다")
  })

  test("says which pages of a PDF are pictures, and that a mark may stand in another column of its tables", async () => {
    const { content } = await run({ "전.pdf": paperless("Budget 100"), "후.pdf": paperless("Budget 200") })

    expect(content).toContain("전: Budget ⟦100⟧")
    expect(content).toContain("「전.pdf」의 2쪽은 글자가 없는 쪽(스캔한 그림일 수 있음)이라 견주지 못했다.")
    expect(content).toContain("표의 다른 칸으로 옮겨진 것은 나오지 않을 수 있")
  })

  test("tells two files of the same name apart, and says how many items only changed their number", async () => {
    const list = (all: readonly string[]) => all.map((text, index) => `${index + 1}. ${text}`).join("\n")
    const items = ["신청서를 낸다.", "서류를 확인한다.", "현장을 살핀다."]
    const { content } = await run({
      "C:/업무/2025/계획.txt": list(items),
      "C:/업무/2026/계획.txt": list(["자격을 따져 본다.", ...items]),
    })

    expect(content).toContain(`「${path.join("2025", "계획.txt")}」`)
    expect(content).toContain(`「${path.join("2026", "계획.txt")}」`)
    expect(content).toContain(
      "- 내용은 같고 앞의 번호만 밀린 항목 3개(처음 것: 「1. 신청서를 낸다.」 → 「2. 신청서를 낸다.」)",
    )
  })

  test("reads text files older Korean programs and Excel save, in code page 949 and in UTF-16", async () => {
    // 「예산 100」 in code page 949, and 「예산 200」 as Notepad's 유니코드.
    const old = new Uint8Array([0xbf, 0xb9, 0xbb, 0xea, 0x20, 0x31, 0x30, 0x30])
    const wide = new Uint8Array([
      0xff,
      0xfe,
      ...new Uint8Array(new Uint16Array([..."예산 200"].map((letter) => letter.charCodeAt(0))).buffer),
    ])
    const { content } = await run({ "작년.csv": old, "올해.txt": wide })

    expect(content).toContain("전: 예산 ⟦100⟧\n   후: 예산 ⟦200⟧")

    // 「예산(」 with a letter cut in two behind it, as a program that counts bytes leaves it, then 「,승인」 or 「,보류」.
    const cut = (end: readonly number[]) => new Uint8Array([0xbf, 0xb9, 0xbb, 0xea, 0x28, 0xb1, 0x2c, ...end])
    const broken = await run({ "전.csv": cut([0xbd, 0xc2, 0xc0, 0xce]), "후.csv": cut([0xba, 0xb8, 0xb7, 0xf9]) })
    expect(broken.content).toContain("| ⟦승인⟧")
    expect(broken.content).toContain("| ⟦보류⟧")
  })

  test("goes on in the list of the first call, and refuses what is too long without comparing part of it", async () => {
    const rows = (count: number) => Array.from({ length: count }, (_, index) => `${index},이름`).join("\n")
    const { content } = await run({ "전.csv": rows(70_000), "후.csv": rows(70_001) })

    expect(content).toContain("문서가 너무 길어")
    expect(content).toContain("nothing was compared")
  })

  test("does not guess about a document it could not open or read", async () => {
    const refused = new ToolFailure({ message: "사용자가 허락하지 않았어요" })

    expect((await run({ "전.txt": "가", "후.txt": refused })).content).toContain("허락하지 않았어요")
    expect((await run({ "전.hwpx": new Uint8Array([1, 0, 2, 0, 3]), "후.txt": "나" })).content).toContain(
      "「전.hwpx」의 글을 읽지 못해",
    )
    expect((await run({ "전.txt": "가", "후.txt": "나" }, {}, 100 * 1024 * 1024)).content).toContain("64 MB보다 커서")
  })
})
