import { describe, expect, test } from "bun:test"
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

const paper = (text: string): DocumentCompare.Source => ({ text, converted: true, loose: false })
const pdf = (text: string): DocumentCompare.Source => ({ text, converted: true, loose: true })
const plain = (line: DocumentCompare.Change["before"]) => line.map((segment) => segment.text).join("")
const marked = (line: DocumentCompare.Change["before"]) =>
  line.filter((segment) => segment.underline).map((segment) => segment.text)
const bare = (text: string) => text.replace(/\s/g, "")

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
    const result = DocumentCompare.compare(paper(PLAN), paper(after))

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
    const result = DocumentCompare.compare(paper(before), paper(after))

    expect(result.changes).toEqual([])
    expect(result.spacing).toBe(3)
  })

  test("tells a paragraph that moved from one taken out and another put in", () => {
    const lines = [
      "1. 접수는 누리집에서 받는다.",
      "2. 안전 요원을 스물네 명 둔다.",
      "3. 구급차를 두 대 둔다.",
      "4. 기념품을 나눠 준다.",
    ]
    const result = DocumentCompare.compare(
      paper(lines.join("\n")),
      paper([lines[3], lines[0], lines[1], lines[2]].join("\n")),
    )

    expect(result.changes.map((change) => change.kind)).toEqual(["moved"])
    expect(plain(result.changes[0]!.after)).toBe("4. 기념품을 나눠 준다.")
  })

  test("reads tables with merged cells, which come as HTML, row by row", () => {
    const table = (count: string) =>
      `<table><tr><th rowspan="2">구분</th><th colspan="2">인원 &amp; 비율</th></tr><tr><td>목표</td><td>실적<br>(명)</td></tr><tr><td>걷기</td><td>1,200</td><td>${count}</td></tr></table>`
    const result = DocumentCompare.compare(paper(table("1,340")), paper(table("1,430")))

    expect(result.before).toBe(3)
    expect(result.changes.map((change) => plain(change.after))).toEqual(["걷기 | 1,200 | 1,430"])
    expect(DocumentCompare.blocks(paper(table("1"))).map((block) => block.text)).toEqual([
      "구분 | 인원 & 비율",
      "목표 | 실적 (명)",
      "걷기 | 1,200 | 1",
    ])
  })

  test("ignores where a PDF breaks its lines, even inside a word, and names the page of a change", () => {
    const before =
      "## Page 1\n시민 걷기대회는 해마다 가을에 여는 행\n사이다. 올해는 참가 인원을 늘린다.\n\n## Page 2\n예산은 18,500천원이며 군비로 마련한다."
    const after =
      "## Page 1\n시민 걷기대회는 해마다 가을에 여는\n행사이다. 올해는 참가 인원을 늘린\n다.\n\n## Page 2\n(no text on this page; it may be a scanned image)\n\n## Page 3\n예산은 19,800천원이며 군비로 마련한다."
    const result = DocumentCompare.compare(pdf(before), pdf(after))

    expect(result.unit).toBe("word")
    expect(result.changes).toHaveLength(1)
    expect(result.changes[0]).toMatchObject({ kind: "changed", page: 3, numbers: true })
    expect(marked(result.changes[0]!.after)).toEqual(["19,800천원이며"])
  })

  test("does not list items that only moved down a number, but says how many, and never takes a date for a number", () => {
    const items = ["신청서를 낸다.", "서류를 확인한다.", "현장을 살핀다.", "결과를 알린다.", "보조금을 준다."]
    const list = (all: readonly string[]) => all.map((text, index) => `${index + 1}. ${text}`).join("\n")
    const added = DocumentCompare.compare(paper(list(items)), paper(list(["자격을 따져 본다.", ...items])))

    expect(added.changes.map((change) => [change.kind, plain(change.after)])).toEqual([
      ["added", "1. 자격을 따져 본다."],
    ])
    expect(added.renumbered.map((change) => plain(change.after))).toEqual(
      items.map((text, index) => `${index + 2}. ${text}`),
    )

    // One or two are worth a line each.
    const few = DocumentCompare.compare(paper("가. 신청서를 낸다."), paper("나. 신청서를 낸다."))
    expect([few.changes.length, few.renumbered.length]).toEqual([1, 0])

    const days = (month: number) => [5, 12, 19, 26].map((day) => `${month}. ${day}.(월) 업무 회의`).join("\n")
    const dates = DocumentCompare.compare(paper(days(1)), paper(days(4)))
    expect([dates.changes.length, dates.renumbered.length]).toEqual([4, 0])
  })

  test("leaves out the page numbers of a PDF, which move with every page put in, and counts them", () => {
    const page = (number: number, text: string) => `## Page ${number}\n${text}\n- ${number} -`
    const texts = ["첫째 쪽의 글이다.", "둘째 쪽의 글이다.", "예산은 300"]
    const make = (all: readonly string[]) => pdf(all.map((text, index) => page(index + 1, text)).join("\n\n"))
    const result = DocumentCompare.compare(make(texts), make([texts[0]!, "새로 끼운 쪽이다.", ...texts.slice(1)]))

    expect(result.changes.map((change) => [change.kind, marked(change.after), change.page])).toEqual([
      ["added", ["새로 끼운 쪽이다."], 2],
    ])
    expect(result.folios).toBe(7)
    // A number that is all a page says is not its page number.
    expect(DocumentCompare.compare(pdf("## Page 1\n1,200"), pdf("## Page 1\n1200")).folios).toBe(0)
    expect(DocumentCompare.compare(pdf("## Page 1\n1200"), pdf("## Page 1\n1500")).changes).toHaveLength(1)
  })

  test("pairs the rows of a long table in which every row changed", () => {
    const table = (rate: number) =>
      Array.from(
        { length: 1_500 },
        (_, index) => `| 사업 ${index * 7} | 담당 ${index % 40}팀 | ${1_000 + index * rate}천원 |`,
      ).join("\n")
    const result = DocumentCompare.compare(paper(table(3)), paper(table(4)))

    expect(result.changes.filter((change) => change.kind !== "changed")).toEqual([])
    expect(result.changes).toHaveLength(1_499)
    expect(marked(result.changes.at(-1)!.after)).toEqual(["6,996천원".replace(",", "")])
  })

  test("leaves the text of a plain file as it is written", () => {
    const text = (rate: string) => ({
      text: `# 제목\n| 표처럼 생긴 줄 |\n비율 ${rate}`,
      converted: false,
      loose: false,
    })

    expect(DocumentCompare.blocks(text("1")).map((block) => block.text)).toEqual([
      "# 제목",
      "| 표처럼 생긴 줄 |",
      "비율 1",
    ])
    expect(DocumentCompare.compare(text("1"), text("2")).changes).toHaveLength(1)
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
      next(5) === 0
        ? `| ${sentence()} | ${next(999)}천원 | |`
        : next(6) === 0
          ? `${1 + next(9)}. ${sentence()}`
          : sentence()

    for (let round = 0; round < 300; round++) {
      const before = Array.from({ length: 1 + next(40) }, line)
      const after = before.flatMap((text) => {
        const kind = next(12)
        if (kind === 0) return []
        if (kind === 1) return [text, line()]
        if (kind === 2) return [text.replace(/\d+/, String(next(9999)))]
        if (kind === 3) return [text.replace(words[next(words.length)]!, words[next(words.length)]!)]
        if (kind === 4) return [text.replace(" ", "  ")]
        return [text]
      })
      if (next(4) === 0 && after.length > 3) after.push(after.splice(next(after.length), 1)[0]!)

      for (const make of [paper, pdf]) {
        const [left, right] = [make(before.join("\n")), make(after.join("\n"))]
        const [one, other] = [DocumentCompare.blocks(left), DocumentCompare.blocks(right)]
        const result = DocumentCompare.compare(left, right)

        if (result.unit === "word") {
          const count = (blocks: typeof one) =>
            blocks.flatMap((block) => block.text.split(" ").filter((word) => word !== "|")).length
          expect([result.before, result.after]).toEqual([count(one), count(other)])
          if (one.map((block) => block.key).join("") !== other.map((block) => block.key).join(""))
            expect(result.changes.length).toBeGreaterThan(0)
          continue
        }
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
          return keys.toSorted().join("\n")
        }
        expect(bare(rest(one, "before"))).toBe(bare(rest(other, "after")))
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
      const result = DocumentCompare.compare(make(before), make(after))
      return { result, took: performance.now() - started }
    }
    const edited = timed(
      text,
      text.replaceAll("자료 100부", "자료 900부").replace("\n4000.", "\n덧붙인 줄\n4000."),
      paper,
    )

    expect(edited.result.changes.length).toBeGreaterThan(10)
    expect(edited.took).toBeLessThan(1_000)
    for (const make of [paper, pdf]) {
      const other = timed(text, long(29), make)
      expect(other.result.changes.length).toBeGreaterThan(0)
      expect(other.took).toBeLessThan(4_000)
    }
  })
})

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
      save: (file, bytes) => Effect.sync(() => (saved.push({ file, bytes }), `작업실/${file}`)),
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
    expect(content).toContain("띄어쓰기·줄바꿈·따옴표 모양만 다른 곳 1곳은 목록에 넣지 않았다")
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

  test("says so when nothing changed", async () => {
    const { content } = await run({ "가.txt": "같은 글", "나.txt": "같은 글" })

    expect(content).toContain("글자가 달라진 곳은 없다.")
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
    expect((await run({ "전.txt": "같음", "후.txt": "같음" }, { file: "표.hwpx" })).saved).toEqual([])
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
    expect(old.match(/한글 파일의 메모와 숨은 설명은 견주지 않았다/g)).toHaveLength(1)
    expect(old).not.toContain("엑셀 파일")
    expect(mixed).toContain("수식과 메모는 견주지 않았다")
    expect(mixed).toContain("한글 파일의 메모")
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
      "내용은 같고 번호만 밀린 항목 3개는 목록에 넣지 않았다(처음 것: 1. 신청서를 낸다.… → 2. 신청서를 낸다.…)",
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
