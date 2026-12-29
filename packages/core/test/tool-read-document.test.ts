import { describe, expect, test } from "bun:test"
import path from "path"
import { constants, crc32, deflateRawSync, type ZlibOptions } from "zlib"
import { Environment } from "@opencode/core/environment/index"
import { AbsolutePath } from "@opencode/core/schema"
import { ReadToolFileSystem } from "@opencode/core/tool/read-filesystem"
import { ReadDocument } from "@opencode/core/tool/read-document"
import { DocumentText } from "@opencode/util/document-text"
import { CrossSpawnSpawner } from "@opencode/util/cross-spawn-spawner"
import { LayerNodePlatform } from "@opencode/util/effect/app-node-platform"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { Effect, FileSystem } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { CFB, utils, write } from "xlsx"
import { testEffect } from "./lib/effect"

const it = testEffect(LayerNode.compile(LayerNode.group([CrossSpawnSpawner.node, LayerNodePlatform.filesystem])))

// Writes the document and reads it through the read tool's filesystem reader.
const readDocument = (
  name: string,
  bytes: Uint8Array,
  options?: ReadToolFileSystem.ReadOptions,
  page: ReadToolFileSystem.PageInput = {},
) =>
  Effect.gen(function* () {
    const files = yield* FileSystem.FileSystem
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const directory = yield* files.makeTempDirectoryScoped()
    const file = path.join(directory, name)
    yield* files.writeFile(file, bytes)
    return yield* ReadToolFileSystem.read(
      Environment.makeFiles(Environment.makeLocalDriver(spawner)),
      AbsolutePath.make(file),
      name,
      page,
      options,
    )
  })

describe("ReadTool documents", () => {
  it.live("reads a Word document's headings, lists and tables", () =>
    Effect.gen(function* () {
      const result = yield* readDocument(
        "report.docx",
        zip({
          "word/styles.xml": xml(
            `<w:styles ${W}><w:style w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>
              <w:style w:styleId="ListBullet2"><w:name w:val="List Bullet 2"/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr></w:style></w:styles>`,
          ),
          "word/document.xml": xml(
            `<w:document ${W}><w:body>
              <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>업무 보고</w:t></w:r></w:p>
              <w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>
                <w:r><w:t xml:space="preserve">탭 </w:t></w:r><w:r><w:tab/><w:t>구분</w:t></w:r>
                <w:del><w:r><w:delText>지운 글</w:delText></w:r></w:del>
                <w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r>
                <w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r></w:p>
              <w:p><w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>목록</w:t></w:r></w:p>
              <w:p><w:pPr><w:pStyle w:val="ListBullet2"/></w:pPr><w:r><w:t>스타일 목록</w:t></w:r></w:p>
              <w:p><w:pPr><w:pStyle w:val="ListBullet2"/><w:numPr><w:numId w:val="0"/></w:numPr></w:pPr><w:r><w:t>번호 끔</w:t></w:r></w:p>
              <w:tbl>
                <w:tr><w:tc><w:p><w:r><w:t>항목</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>담당</w:t></w:r></w:p></w:tc></w:tr>
                <w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>첫 줄</w:t></w:r></w:p><w:p><w:r><w:t>a|b</w:t></w:r></w:p></w:tc></w:tr>
                <w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>예산</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>총무과</w:t></w:r></w:p></w:tc></w:tr>
                <w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p/></w:tc><w:tc><w:p><w:r><w:t>세무과</w:t></w:r></w:p></w:tc></w:tr>
                <w:tr><w:trPr><w:del w:id="9"/></w:trPr><w:tc><w:p><w:del><w:r><w:delText>지운 줄</w:delText></w:r></w:del></w:p></w:tc><w:tc><w:p/></w:tc></w:tr>
              </w:tbl>
              <w:sectPr/>
            </w:body></w:document>`,
          ),
        }),
      )

      expect(result).toMatchObject({
        type: "text-page",
        document: "Word document",
        content: [
          "# 업무 보고",
          "탭 \t구분1",
          "  - 목록",
          "  - 스타일 목록",
          "번호 끔",
          "| 항목 | 담당 |",
          "| --- | --- |",
          "| 첫 줄<br>a\\|b |  |",
          "| 예산 | 총무과 |",
          "| 〃 | 세무과 |",
        ].join("\n"),
        truncated: false,
      })
    }),
  )

  it.live(
    "reads what a Word document says outside its plain text: ticked boxes, formulas, notes, headers and charts",
    () =>
      Effect.gen(function* () {
        const run = (text: string, font = "") =>
          `<w:r>${font && `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`
        const symbol = (font: string, code: string) => `<w:r><w:sym w:font="${font}" w:char="${code}"/></w:r>`
        const box = (state: string) =>
          `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:checkBox>${state}</w:checkBox></w:ffData></w:fldChar></w:r>`
        const math = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`
        const paragraph = (content: string) => `<w:p>${content}</w:p>`
        const part = (name: string, content: string) => xml(`<w:${name} ${W}>${content}</w:${name}>`)
        const result = yield* readDocument(
          "동의서.docx",
          zip({
            "word/document.xml": part(
              "document",
              `<w:body>${[
                `${run("동의함 ")}${symbol("Wingdings", "F0FE")}${run(" 동의하지 않음 ")}${symbol("Wingdings", "00A8")}`,
                `${run("þ", "Wingdings")}${run(" 확인 ")}${run("£", "Wingdings 2")}${symbol("Webdings", "F061")}`,
                // Word leaves Hangul typed in a symbol font as it is, and so do digits a mark is not known for.
                `${run("þ 신청에 동의함", "Wingdings")}${run(" ≥ 100", "Symbol")}`,
                `${box(`<w:default w:val="1"/><w:checked w:val="0"/>`)}${run(" 차량 ")}${box("<w:checked/>")}${run(" 숙박")}`,
                `<w:moveFrom><w:r><w:t>옮긴 글</w:t></w:r></w:moveFrom>${run("남은 글")}`,
                `<w:moveTo><w:r><w:t>옮긴 글</w:t></w:r></w:moveTo>`,
                `<m:oMath><m:f><m:num>${math("금액+이자")}</m:num><m:den>${math("30")}</m:den></m:f>${math("×")}<m:sSup><m:e>${math("a")}</m:e><m:sup>${math("2")}</m:sup></m:sSup></m:oMath>`,
                `<m:oMath><m:sSup><m:e><m:d><m:e>${math("a+b")}</m:e></m:d></m:e><m:sup>${math("2")}</m:sup></m:sSup>${math("=")}<m:rad><m:deg/><m:e>${math("V")}</m:e></m:rad>${math("+")}<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${math("i=1")}</m:sub><m:sup>${math("n")}</m:sup><m:e>${math("x")}</m:e></m:nary></m:oMath>`,
                `${run("보조율")}<w:r><w:footnoteReference w:id="2"/></w:r>${run("과 기한")}<w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r>`,
              ]
                .map(paragraph)
                .join("")}</w:body>`,
            ),
            "word/footnotes.xml": part(
              "footnotes",
              `<w:footnote w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>
              <w:footnote w:id="1">${paragraph(run("연말까지"))}</w:footnote><w:footnote w:id="2">${paragraph(run("국비 50%"))}</w:footnote>`,
            ),
            "word/endnotes.xml": part("endnotes", `<w:endnote w:id="1">${paragraph(run("지침 참고"))}</w:endnote>`),
            "word/comments.xml": part(
              "comments",
              `<w:comment w:id="0" w:author="김민수">${paragraph(run("금액 다시 볼 것"))}${paragraph(run("급함"))}</w:comment>`,
            ),
            "word/header1.xml": part("hdr", paragraph(run("2026. 3. 2."))),
            "word/header2.xml": part("hdr", paragraph(run("2026. 3. 2."))),
            "word/footer1.xml": part("ftr", paragraph(run("- 3 -"))),
            "word/diagrams/data1.xml": SMART_ART,
            "word/charts/chart1.xml": CHART,
            "word/_rels/document.xml.rels": relations([
              ["footnotes", "footnotes.xml"],
              ["endnotes", "endnotes.xml"],
              ["comments", "comments.xml"],
              ["header", "header1.xml"],
              ["header", "header2.xml"],
              ["footer", "footer1.xml"],
              ["diagramData", "diagrams/data1.xml"],
              ["chart", "charts/chart1.xml"],
            ]),
          }),
        )

        expect(result).toMatchObject({
          content: [
            "동의함 ☑ 동의하지 않음 ☐",
            "☑ 확인 ☐(기호)",
            "☑ 신청에 동의함 ≥ 100",
            "☐ 차량 ☑ 숙박",
            "남은 글",
            "옮긴 글",
            "(금액+이자)/30×a^2",
            "(a+b)^2=√(V)+∑[i=1~n](x)",
            "보조율[^1]과 기한[^2][^e1]",
            "",
            "### 각주",
            "[^1]: 국비 50%",
            "[^2]: 연말까지",
            "",
            "### 미주",
            "[^e1]: 지침 참고",
            "",
            "### 메모",
            "- 김민수: 금액 다시 볼 것 급함",
            "",
            "### 머리말",
            "2026. 3. 2.",
            "",
            "### 스마트아트",
            "신청",
            "심사",
            "",
            ...CHARTED,
          ].join("\n"),
        })
      }),
  )

  it.live("reads the numbers of a slide's charts and the words of its SmartArt", () =>
    Effect.gen(function* () {
      const result = yield* readDocument(
        "deck.pptx",
        zip({
          "ppt/presentation.xml": xml(
            `<p:presentation ${P}><p:sldIdLst><p:sldId r:id="rId1"/></p:sldIdLst></p:presentation>`,
          ),
          "ppt/_rels/presentation.xml.rels": rels({ rId1: "slides/slide1.xml" }),
          "ppt/slides/slide1.xml": xml(
            `<p:sld ${P}><p:cSld><p:spTree>${shape("title", "집행 현황")}</p:spTree></p:cSld></p:sld>`,
          ),
          "ppt/slides/_rels/slide1.xml.rels": relations([
            ["chart", "../charts/chart1.xml"],
            ["diagramData", "../diagrams/data1.xml"],
            ["comments", "../comments/comment1.xml"],
          ]),
          "ppt/charts/chart1.xml": CHART,
          "ppt/diagrams/data1.xml": SMART_ART,
          "ppt/comments/comment1.xml": xml(
            `<p:cmLst ${P}><p:cm authorId="0" idx="1"><p:pos x="1" y="1"/><p:text>금액 다시 볼 것</p:text></p:cm></p:cmLst>`,
          ),
        }),
      )

      expect(result).toMatchObject({
        content: ["## Slide 1: 집행 현황", "신청", "심사", "", ...CHARTED, "", "### 메모", "- 금액 다시 볼 것"].join(
          "\n",
        ),
      })
    }),
  )

  it.live("leaves a chart's empty months empty and says its dates as dates", () =>
    Effect.gen(function* () {
      const points = (all: Record<number, string | number>) =>
        Object.entries(all)
          .map(([index, value]) => `<c:pt idx="${index}"><c:v>${value}</c:v></c:pt>`)
          .join("")
      const chart = xml(
        `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:lineChart><c:ser>
          <c:tx><c:strRef><c:strCache>${points({ 0: "민원" })}</c:strCache></c:strRef></c:tx>
          <c:cat><c:numRef><c:numCache><c:formatCode>yyyy\-mm\-dd</c:formatCode>${points({ 0: 46023, 1: "46054.0", 2: 46082, 3: 46113 })}</c:numCache></c:numRef></c:cat>
          <c:val><c:numRef><c:numCache><c:formatCode>General</c:formatCode>${points({ 0: 10, 2: 40 })}</c:numCache></c:numRef></c:val>
        </c:ser></c:lineChart></c:plotArea></c:chart></c:chartSpace>`,
      )
      const result = yield* readDocument(
        "report.docx",
        zip({
          "word/document.xml": xml(
            `<w:document ${W}><w:body><w:p><w:r><w:t>민원 추이</w:t></w:r></w:p></w:body></w:document>`,
          ),
          "word/charts/chart1.xml": chart,
          "word/_rels/document.xml.rels": relations([["chart", "charts/chart1.xml"]]),
        }),
      )

      expect(result).toMatchObject({
        content: [
          "민원 추이",
          "",
          "### 차트",
          "|  | 민원 |",
          "| --- | --- |",
          "| 2026-01-01 | 10 |",
          "| 2026-02-01 |  |",
          "| 2026-03-01 | 40 |",
          "| 2026-04-01 |  |",
        ].join("\n"),
      })
    }),
  )

  test("unzips every way a part can be packed, as zlib does", async () => {
    const words = Array.from({ length: 6000 }, (_, index) => `부서 ${index % 97} 금액 ${(index * 7919) % 100003}`)
    const text = `${words.join(", ")} ${"가".repeat(40_000)}`
    const document = xml(`<w:document ${W}><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)

    for (const options of [
      { level: 0 },
      { level: 1 },
      { level: 9 },
      { strategy: constants.Z_FIXED },
      { strategy: constants.Z_HUFFMAN_ONLY },
      { strategy: constants.Z_RLE },
    ])
      expect(await DocumentText.text("docx", zip({ "word/document.xml": document }, options))).toBe(text)
  })

  // SheetJS's inflater never ends on some of these, which would hold every conversation of the engine.
  test("reads a damaged document as far as it goes, says so, and never hangs", async () => {
    const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
    const noise = Array.from({ length: 300 }, (_, index) => paragraph(`머리 ${(index * 7919) % 10007}`)).join("")
    const file = (header: (packed: Buffer) => Buffer) =>
      zip(
        {
          "word/document.xml": xml(`<w:document ${W}><w:body>${paragraph("노선 조정 계획")}</w:body></w:document>`),
          "word/header1.xml": xml(`<w:hdr ${W}>${noise}</w:hdr>`),
          "word/_rels/document.xml.rels": relations([["header", "header1.xml"]]),
        },
        {},
        (name, packed) => (name === "word/header1.xml" ? header(packed) : packed),
      )
    const workbook = utils.book_new()
    utils.book_append_sheet(
      workbook,
      utils.aoa_to_sheet(Array.from({ length: 200 }, (_, index) => [`항목 ${index}`, (index * 7919) % 10007])),
      "예산",
    )
    const book: Uint8Array = write(workbook, { type: "buffer", bookType: "xlsx", compression: true })
    const broken = (bytes: Uint8Array, seed: number) => {
      const copy = Buffer.from(bytes)
      for (let index = 0; index < 3; index++)
        copy[(seed * 7919 + index * 104729) % copy.length] ^= 1 + ((seed + index) % 255)
      return copy
    }

    for (let seed = 1; seed <= 60; seed++) {
      const read = await DocumentText.text(
        "docx",
        file((packed) => broken(packed, seed)),
      )
      expect(read).toStartWith("노선 조정 계획")
      expect(read).toEndWith("(이 파일은 일부가 망가져 있어서 빠지거나 틀린 글이 있을 수 있어요.)")
    }
    // These three are ones on which it never ends.
    for (const seed of [1, 2, 3, 130, 197, 250])
      await DocumentText.text("sheet", broken(book, seed)).catch((error) => expect(error).toBeInstanceOf(Error))
    expect(
      await DocumentText.text(
        "docx",
        file((packed) => packed),
      ),
    ).not.toContain("망가져")
  })

  it.live("reads a presentation's slides in order with titles, tables and notes", () =>
    Effect.gen(function* () {
      const result = yield* readDocument(
        "deck.pptx",
        zip({
          "ppt/presentation.xml": xml(
            `<p:presentation ${P}><p:sldIdLst><p:sldId r:id="rId3"/><p:sldId r:id="rId2"/></p:sldIdLst></p:presentation>`,
          ),
          "ppt/_rels/presentation.xml.rels": rels({ rId2: "slides/slide1.xml", rId3: "slides/slide2.xml" }),
          "ppt/slides/slide1.xml": xml(
            `<p:sld ${P}><p:cSld><p:spTree>${shape("title", "둘째 장")}${shape(undefined, "본문")}</p:spTree></p:cSld></p:sld>`,
          ),
          "ppt/slides/slide2.xml": xml(
            `<p:sld ${P}><p:cSld><p:spTree>${shape("ctrTitle", "첫 장")}
              <p:graphicFrame><a:graphic><a:graphicData><a:tbl>
                <a:tr><a:tc gridSpan="2"><a:txBody><a:p><a:r><a:t>합친 칸</a:t></a:r></a:p></a:txBody></a:tc><a:tc hMerge="1"><a:txBody><a:p><a:r><a:t>합친 칸</a:t></a:r></a:p></a:txBody></a:tc></a:tr>
              </a:tbl></a:graphicData></a:graphic></p:graphicFrame>
            </p:spTree></p:cSld></p:sld>`,
          ),
          "ppt/slides/_rels/slide2.xml.rels": rels({ rId1: "../notesSlides/notesSlide1.xml" }, "notesSlide"),
          "ppt/notesSlides/notesSlide1.xml": xml(
            `<p:notes ${P}><p:cSld><p:spTree>${shape("sldImg", "")}${shape("body", "발표 메모")}</p:spTree></p:cSld></p:notes>`,
          ),
        }),
      )

      expect(result).toMatchObject({
        document: "PowerPoint presentation",
        content: [
          "## Slide 1: 첫 장",
          "| 합친 칸 |  |",
          "| --- | --- |",
          "### Notes",
          "발표 메모",
          "",
          "## Slide 2: 둘째 장",
          "본문",
        ].join("\n"),
      })
    }),
  )

  it.live("reads an HWPX document's sections, tables by cell address and text boxes", () =>
    Effect.gen(function* () {
      const section = (body: string) => xml(`<hs:sec ${HP}>${body}</hs:sec>`)
      const result = yield* readDocument(
        "공문.hwpx",
        zip({
          mimetype: "application/hwp+zip",
          "Contents/section1.xml": section(`<hp:p><hp:run><hp:t>둘째 구역</hp:t></hp:run></hp:p>`),
          "Contents/section0.xml": section(
            `<hp:p><hp:run><hp:secPr/><hp:t>제목<hp:tab/>본문<hp:lineBreak/>다음 줄</hp:t></hp:run></hp:p>
            <hp:p><hp:run><hp:tbl>
              <hp:tr><hp:tc><hp:subList><hp:p><hp:run><hp:t>항목</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/></hp:tc>
                <hp:tc><hp:subList><hp:p><hp:run><hp:t>담당</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="2" rowAddr="0"/></hp:tc></hp:tr>
            </hp:tbl><hp:t>표 뒤</hp:t></hp:run></hp:p>
            <hp:p><hp:run><hp:rect><hp:drawText><hp:subList><hp:p><hp:run><hp:t>글상자</hp:t></hp:run></hp:p></hp:subList></hp:drawText></hp:rect></hp:run></hp:p>
            <hp:p><hp:run><hp:tbl><hp:tr><hp:tc><hp:subList><hp:p/></hp:subList></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>`,
          ),
        }),
      )

      expect(result).toMatchObject({
        document: "HWPX document",
        content: [
          "제목 본문",
          "다음 줄",
          "",
          "표 뒤",
          "",
          "| 항목 |  | 담당 |",
          "| --- | --- | --- |",
          "",
          "글상자",
          "",
          "둘째 구역",
        ].join("\n"),
      })
    }),
  )

  it.live("reads an HWP document's paragraphs, controls and tables", () =>
    Effect.gen(function* () {
      const result = yield* readDocument("공문.hwp", hwp(1))

      expect(result).toMatchObject({
        document: "HWP document",
        content: ["보고서", "", "| 항목 | 담당 |", "| --- | --- |", "", "가\t나"].join("\n"),
      })
    }),
  )

  it.live("reads an HWP section with bytes after its end, and one cut short as far as it goes", () =>
    Effect.gen(function* () {
      const longer = yield* readDocument(
        "공문.hwp",
        hwp(1, (packed) => Buffer.concat([packed, Buffer.from([1, 2, 3])])),
      )
      const cut = yield* readDocument(
        "공문.hwp",
        hwp(1, (packed) => packed.subarray(0, packed.length - 12)),
      )

      expect(longer).toMatchObject({ content: expect.stringContaining("가\t나") })
      expect(longer).not.toMatchObject({ content: expect.stringContaining("망가져") })
      expect(cut).toMatchObject({ content: expect.stringMatching(/^보고서[^]*망가져/) })
    }),
  )

  it.live("reports a distribution HWP document instead of reading its encrypted text", () =>
    Effect.gen(function* () {
      const error = yield* readDocument("배포.hwp", hwp(0b101)).pipe(Effect.flip)

      expect(error).toBeInstanceOf(ReadToolFileSystem.DocumentError)
      expect(error.message).toBe(
        "Cannot read 배포.hwp: it is a distribution document (배포용 문서), whose text HWP encrypts",
      )
    }),
  )

  it.live("reads a Word 97-2003 document through its piece table", () =>
    Effect.gen(function* () {
      const result = yield* readDocument("old.doc", doc())

      expect(result).toMatchObject({
        document: "Word 97-2003 document",
        content: ["제목", "항목\t담당", "링크 Done"].join("\n"),
      })
    }),
  )

  it.live(
    "keeps the rows and empty cells of old Word tables, leaves out deleted text and adds what stands outside the body",
    () =>
      Effect.gen(function* () {
        // Two tables of different widths, a cell of two paragraphs and some deleted text.
        const body = [
          "이름\x07찬성\x07반대\x07\n",
          "김민수\x07\x07○\x07\n",
          "\x07\x07\x07\n",
          "이영희\x07○\x07\x07\n",
          "나. 일정\r",
          "단계\x07담당\x07\n",
          "모집\v접수\x07\x07\f",
          "심사\x07총무과\x07\n",
          "위약금은 300만원500만원이다.\r",
        ].join("")
        const result = yield* readDocument(
          "old.doc",
          oldWord({
            body,
            footnotes: "\x02 국비 50%\r",
            headers: "\x03\r대외비 2026\r대외비 2026\r- 3 -\r",
            comments: "\x05금액 확인\r",
            boxes: "2,500,000\r",
            deleted: [body.indexOf("300만원"), "300만원".length],
          }),
        )

        expect(result).toMatchObject({
          content: [
            "이름\t찬성\t반대",
            "김민수\t\t○",
            "\t\t",
            "이영희\t○\t",
            "나. 일정",
            "단계\t담당",
            "모집 / 접수\t",
            "심사\t총무과",
            "위약금은 500만원이다.",
            "",
            "### 글상자",
            "2,500,000",
            "",
            "### 각주",
            "국비 50%",
            "",
            "### 메모",
            "금액 확인",
            "",
            "### 머리말과 꼬리말",
            "대외비 2026",
          ].join("\n"),
        })
      }),
  )

  it.live("reads a PowerPoint 97-2003 presentation through its persist directory", () =>
    Effect.gen(function* () {
      const result = yield* readDocument("old.ppt", ppt())

      expect(result).toMatchObject({
        document: "PowerPoint 97-2003 presentation",
        content: ["## Slide 1: 자비수 소개", "본문 줄", "둘째 줄", "글상자", "### Notes", "발표자 메모"].join("\n"),
      })
    }),
  )

  it.live("reads workbooks in both Excel formats", () =>
    Effect.gen(function* () {
      const workbook = utils.book_new()
      utils.book_append_sheet(
        workbook,
        utils.aoa_to_sheet([
          ["항목", "금액"],
          ["인건비", 1500000],
        ]),
        "예산",
      )
      utils.book_append_sheet(workbook, utils.aoa_to_sheet([]), "빈 시트")
      const expected = ["## Sheet: 예산", "항목,금액", "인건비,1500000", "", "## Sheet: 빈 시트", "(empty)"].join("\n")

      for (const bookType of ["xlsx", "biff8"] as const) {
        const result = yield* readDocument(
          bookType === "xlsx" ? "budget.xlsx" : "budget.xls",
          write(workbook, { type: "buffer", bookType }),
        )
        expect(result).toMatchObject({ document: "spreadsheet", content: expected })
      }
    }),
  )

  it.live("reads the comments on a sheet's cells", () =>
    Effect.gen(function* () {
      const workbook = utils.book_new()
      const sheet = utils.aoa_to_sheet([
        ["항목", "금액"],
        ["인건비", 1500000],
      ])
      sheet.B2.c = [{ a: "김민수", t: "확정 전\n다시 볼 것" }]
      utils.book_append_sheet(workbook, sheet, "예산")

      expect(yield* readDocument("budget.xlsx", write(workbook, { type: "buffer", bookType: "xlsx" }))).toMatchObject({
        content: ["## Sheet: 예산", "항목,금액", "인건비,1500000", "### 메모", "- B2: 확정 전 다시 볼 것"].join("\n"),
      })
    }),
  )

  it.live("reads the threaded comments newer Excel writes", () =>
    Effect.gen(function* () {
      const workbook = utils.book_new()
      const sheet = utils.aoa_to_sheet([
        ["항목", "금액"],
        ["인건비", 1500000],
      ])
      sheet.B2.c = Object.assign([{ a: "김민수", t: "단가를 확인해 주세요", T: true }], { T: true })
      utils.book_append_sheet(workbook, sheet, "예산")

      expect(yield* readDocument("budget.xlsx", write(workbook, { type: "buffer", bookType: "xlsx" }))).toMatchObject({
        content: expect.stringContaining("- B2: 단가를 확인해 주세요"),
      })
    }),
  )

  it.live("pages a converted document like a text file", () =>
    Effect.gen(function* () {
      const paragraphs = Array.from({ length: 5 }, (_, index) => `<w:p><w:r><w:t>줄 ${index + 1}</w:t></w:r></w:p>`)
      const result = yield* readDocument(
        "long.docx",
        zip({ "word/document.xml": xml(`<w:document ${W}><w:body>${paragraphs.join("")}</w:body></w:document>`) }),
        undefined,
        { offset: 2, limit: 2 },
      )

      expect(result).toMatchObject({ content: "줄 2\n줄 3", offset: 2, truncated: true, next: 4 })
    }),
  )

  it.live("reports an encrypted Office document", () =>
    Effect.gen(function* () {
      const container = CFB.utils.cfb_new()
      CFB.utils.cfb_add(container, "/EncryptedPackage", Buffer.from("secret"))
      const error = yield* readDocument("locked.docx", CFB.write(container, { type: "buffer" })).pipe(Effect.flip)

      expect(error.message).toBe("Cannot read locked.docx: it is password-protected (encrypted)")
    }),
  )

  it.live("reads a PDF as text only when asked", () =>
    Effect.gen(function* () {
      const media = yield* readDocument("notice.pdf", PDF, { pdfAsText: Effect.succeed(false) })
      const text = yield* readDocument("notice.pdf", PDF, { pdfAsText: Effect.succeed(true) })

      expect(media).toMatchObject({ type: "file", encoding: "base64", mime: "application/pdf" })
      expect(text).toMatchObject({ type: "text-page", document: "PDF", content: "## Page 1\nHello PDF" })
    }),
  )

  it.live("leaves other ZIP files to the binary check", () =>
    Effect.gen(function* () {
      const error = yield* readDocument("bundle.zip", zip({ "a.txt": "a" })).pipe(Effect.flip)

      expect(error).toBeInstanceOf(ReadToolFileSystem.BinaryFileError)
    }),
  )
})

describe("ReadDocument text to search", () => {
  test("names the PDF pages without text, such as a scanned page with only its number", async () => {
    const page = (content: string, id: number) => [
      `${id} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents ${id + 1} 0 R /Resources << /Font << /F1 9 0 R >> >> >> endobj`,
      `${id + 1} 0 obj << /Length ${content.length} >> stream`,
      content,
      "endstream endobj",
    ]
    const pdf = Buffer.from(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >> endobj",
        ...page(PDF_TEXT, 3),
        ...page("BT /F1 10 Tf 140 10 Td (2) Tj ET", 5),
        "9 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    )
    const converted = await ReadDocument.convert("pdf", pdf)

    expect(converted.blank).toEqual([2])
    expect(converted.text).toContain("Hello PDF")
    expect(converted.text).toContain("(no text on this page; it may be a scanned image)")
  })

  test("reads what a PDF form was filled in with, even one with no other text", async () => {
    const field = (id: number, more: string) =>
      `${id} 0 obj << /Type /Annot /Subtype /Widget /Rect [10 10 90 30] /P 3 0 R ${more} >> endobj`
    const pdf = Buffer.from(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R 6 0 R 7 0 R 9 0 R 10 0 R 11 0 R] >> >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Annots [5 0 R 6 0 R 7 0 R 9 0 R 10 0 R 11 0 R] >> endobj",
        field(5, "/FT /Tx /T (amount) /V (5,000,000)"),
        field(6, "/FT /Btn /T (agree) /V /Yes /AS /Yes /AP << /N << /Yes 8 0 R /Off 8 0 R >> >>"),
        field(7, "/FT /Tx /T (empty) /V ()"),
        field(9, "/FT /Tx /Ff 8192 /T (secret) /V (not for a model)"),
        field(10, "/FT /Tx /F 2 /T (unseen) /V (not shown to anyone)"),
        field(11, "/FT /Btn /T (news) /V /Off /AS /Off /AP << /N << /Yes 8 0 R /Off 8 0 R >> >>"),
        "8 0 obj << /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Length 0 >> stream",
        "",
        "endstream endobj",
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    )

    expect((await ReadDocument.convert("pdf", pdf)).text).toEndWith(
      "## 양식에 채운 값\n- amount: 5,000,000\n- agree: ☑\n- news: ☐",
    )
  })

  test("finds no text in a document of pictures only, but keeps a short one with words", async () => {
    const word = (body: string) =>
      zip({ "word/document.xml": xml(`<w:document ${W}><w:body>${body}</w:body></w:document>`) })

    expect(ReadDocument.convert("docx", word("<w:p><w:r><w:drawing/></w:r></w:p>"))).rejects.toBeInstanceOf(
      DocumentText.Unreadable,
    )
    expect((await ReadDocument.convert("docx", word("<w:p><w:r><w:t>확인</w:t></w:r></w:p>"))).text).toBe("확인")
  })
})

const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"`
const P = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`
const HP = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`

const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`

const rels = (targets: Record<string, string>, type = "slide") =>
  xml(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Object.entries(targets)
      .map(
        ([id, target]) =>
          `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`,
      )
      .join("")}</Relationships>`,
  )

const relations = (parts: readonly (readonly [type: string, target: string])[]) =>
  xml(
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${parts
      .map(
        ([type, target], index) =>
          `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`,
      )
      .join("")}</Relationships>`,
  )

const series = (name: string, values: readonly number[]) => {
  const points = (all: readonly (string | number)[]) =>
    all.map((value, index) => `<c:pt idx="${index}"><c:v>${value}</c:v></c:pt>`).join("")
  return `<c:ser><c:tx><c:strRef><c:strCache>${points([name])}</c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache>${points(["1분기", "2분기"])}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache>${points(values)}</c:numCache></c:numRef></c:val></c:ser>`
}
const CHART = xml(
  `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>분기별 집행액</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart>${series("국비", [120, 340])}${series("시비", [60, 90])}</c:barChart></c:plotArea></c:chart></c:chartSpace>`,
)
const SMART_ART = xml(
  `<dgm:dataModel ${P}><dgm:pt><dgm:t><a:p><a:r><a:t>신청</a:t></a:r></a:p></dgm:t></dgm:pt><dgm:pt><dgm:t><a:p><a:r><a:t>심사</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:dataModel>`,
)
const CHARTED = [
  "### 차트: 분기별 집행액",
  "|  | 국비 | 시비 |",
  "| --- | --- | --- |",
  "| 1분기 | 120 | 60 |",
  "| 2분기 | 340 | 90 |",
]

const shape = (placeholder: string | undefined, text: string) =>
  `<p:sp><p:nvSpPr><p:nvPr>${placeholder ? `<p:ph type="${placeholder}"/>` : ""}</p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`

// A ZIP archive of deflated entries, as Office and Hancom write them. `damage` alters an entry after it is packed.
function zip(
  entries: Record<string, string>,
  options: ZlibOptions = {},
  damage = (_: string, packed: Buffer): Buffer => packed,
) {
  const records = Object.entries(entries).map(([name, content]) => ({
    name: Buffer.from(name),
    data: damage(name, deflateRawSync(Buffer.from(content), options)),
    size: Buffer.byteLength(content),
    check: crc32(content),
  }))
  const locals = records.map((entry) => {
    const header = Buffer.alloc(30)
    header.writeUInt32LE(0x04034b50, 0)
    header.writeUInt16LE(8, 8)
    header.writeUInt32LE(entry.data.length, 18)
    header.writeUInt32LE(entry.size, 22)
    header.writeUInt16LE(entry.name.length, 26)
    return Buffer.concat([header, entry.name, entry.data])
  })
  const offsets = locals.map((_, index) => locals.slice(0, index).reduce((total, local) => total + local.length, 0))
  const central = Buffer.concat(
    records.map((entry, index) => {
      const header = Buffer.alloc(46)
      header.writeUInt32LE(0x02014b50, 0)
      header.writeUInt16LE(8, 10)
      header.writeUInt32LE(entry.check, 16)
      header.writeUInt32LE(entry.data.length, 20)
      header.writeUInt32LE(entry.size, 24)
      header.writeUInt16LE(entry.name.length, 28)
      header.writeUInt32LE(offsets[index], 42)
      return Buffer.concat([header, entry.name])
    }),
  )
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(records.length, 8)
  end.writeUInt16LE(records.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(
    locals.reduce((total, local) => total + local.length, 0),
    16,
  )
  return Buffer.concat([...locals, central, end])
}

function compound(streams: Record<string, Buffer>) {
  const container = CFB.utils.cfb_new()
  for (const [name, content] of Object.entries(streams)) CFB.utils.cfb_add(container, name, content)
  const file: Buffer = CFB.write(container, { type: "buffer" })
  return file
}

const utf16 = (text: string) => Buffer.from(text, "utf16le")
const u16 = (...values: number[]) => Buffer.from(Uint16Array.from(values).buffer)
const u32 = (...values: number[]) => Buffer.from(Uint32Array.from(values).buffer)

// HWP 5.0 with a paragraph, a paragraph anchoring a one-row table, and a paragraph with an inline tab control.
function hwp(flags: number, damage = (packed: Buffer): Buffer => packed) {
  const record = (tag: number, level: number, body: Buffer) =>
    Buffer.concat([u32(tag | (level << 10) | (body.length << 20)), body])
  const control = (code: number) => u16(code, 0, 0, 0, 0, 0, 0, code)
  const paragraph = (level: number, text: Buffer) =>
    Buffer.concat([record(0x42, level, Buffer.alloc(22)), record(0x43, level + 1, Buffer.concat([text, u16(13)]))])
  const cell = (column: number, text: string) =>
    Buffer.concat([
      record(0x48, 2, Buffer.concat([u16(1, 0, 32, 0, column, 0, 1, 1), Buffer.alloc(16)])),
      paragraph(2, utf16(text)),
    ])
  const section = Buffer.concat([
    paragraph(0, utf16("보고서")),
    paragraph(0, control(11)),
    record(0x47, 1, Buffer.from(" lbt", "latin1")),
    record(0x4d, 2, Buffer.concat([u32(0), u16(1, 2)])),
    cell(0, "항목"),
    cell(1, "담당"),
    paragraph(0, Buffer.concat([utf16("가"), control(9), utf16("나")])),
  ])
  const header = Buffer.alloc(256)
  header.write("HWP Document File", "latin1")
  header.writeUInt32LE(0x05000300, 32)
  header.writeUInt32LE(flags, 36)
  return compound({
    "/FileHeader": header,
    "/BodyText/Section0": flags & 1 ? damage(deflateRawSync(section)) : section,
  })
}

// Word 97-2003 with a Unicode piece holding a field and a table row, and a compressed Windows-1252 piece.
function doc() {
  const unicode = utf16("제목\r항목\x07담당\x07\x07\x13 HYPERLINK x \x14링크\x15 ")
  const compressed = Buffer.from("Done\r", "latin1")
  const textStart = 0x400
  const word = Buffer.alloc(textStart + unicode.length + compressed.length)
  word.writeUInt16LE(0xa5ec, 0)
  word.writeUInt16LE(0xc1, 2)
  word.writeUInt16LE(14, 32)
  word.writeUInt16LE(22, 62)
  word.writeUInt32LE(unicode.length / 2 + compressed.length, 64 + 12)
  word.writeUInt16LE(93, 152)
  unicode.copy(word, textStart)
  compressed.copy(word, textStart + unicode.length)
  const pieces = [
    { characters: unicode.length / 2, location: textStart },
    { characters: compressed.length, location: ((textStart + unicode.length) * 2) | 0x40000000 },
  ]
  const plc = Buffer.concat([
    u32(0, pieces[0].characters, pieces[0].characters + pieces[1].characters),
    ...pieces.map((piece) => Buffer.concat([u16(0), u32(piece.location), u16(0)])),
  ])
  const clx = Buffer.concat([Buffer.from([0x02]), u32(plc.length), plc])
  word.writeUInt32LE(0, 154 + 33 * 8)
  word.writeUInt32LE(clx.length, 154 + 33 * 8 + 4)
  return compound({ "/WordDocument": word, "/0Table": clx })
}

// Word 97-2003 with the texts it keeps after the body, and some of the body deleted with its changes tracked. In the body
// "\n" stands for the end of a table row, "\f" for one whose properties are kept elsewhere, as those of a wide table are, and
// "\v" for the end of a paragraph inside a cell.
function oldWord(texts: {
  readonly body: string
  readonly footnotes: string
  readonly headers: string
  readonly comments: string
  readonly boxes: string
  readonly deleted: readonly [start: number, length: number]
}) {
  // In the order of their lengths in the header: body, footnotes, headers, macros, comments, endnotes, boxes, header boxes.
  const parts = [texts.body, texts.footnotes, texts.headers, "", texts.comments, "", texts.boxes, ""]
  const text = utf16(
    parts
      .join("")
      .replace(/[\n\f]/g, "\x07")
      .replaceAll("\v", "\r"),
  )
  const [textStart, page] = [0x400, 4]
  const word = Buffer.alloc(page * 512 + 1024)
  word.writeUInt16LE(0xa5ec, 0)
  word.writeUInt16LE(0xc1, 2)
  word.writeUInt16LE(14, 32)
  word.writeUInt16LE(22, 62)
  parts.forEach((part, index) => word.writeUInt32LE(part.length, 64 + 12 + index * 4))
  word.writeUInt16LE(93, 152)
  text.copy(word, textStart)
  // The page of character properties: three runs, of which the second is deleted.
  const from = textStart + texts.deleted[0] * 2
  const runs = u32(textStart, from, from + texts.deleted[1] * 2, textStart + text.length)
  runs.copy(word, page * 512)
  word[page * 512 + runs.length + 1] = 200
  Buffer.from([3, 0x00, 0x08, 1]).copy(word, page * 512 + 400)
  word[page * 512 + 511] = 3
  // The page of paragraph properties: whether each paragraph stands in a table, and whether it ends a row there.
  const paragraphs = [...texts.body.matchAll(/[^\r\x07\n\v\f]*([\r\x07\n\v\f])/g)].map((match) => ({
    end: match.index + match[0].length,
    kind: { "\r": 0, "\n": 2, "\f": 3 }[match[1]] ?? 1,
  }))
  const kinds = [
    Buffer.from([0]),
    Buffer.from([3, 0, 0, 0x16, 0x24, 1]),
    // The shape of the table, whose length takes two bytes, stands before the mark of a row's end.
    Buffer.from([8, 0, 0, 0x16, 0x24, 1, 0x08, 0xd6, 4, 0, 1, 2, 3, 0x17, 0x24, 1]),
    Buffer.from([5, 0, 0, 0x46, 0x66, 4, 0, 0, 0, 0]),
  ]
  const shape = Buffer.alloc(300)
  const elsewhere = Buffer.concat([
    ...[Buffer.alloc(4), u16(314), Buffer.from([0x16, 0x24, 1])],
    ...[u16(0xd608, shape.length + 1), shape, Buffer.from([0x17, 0x24, 1])],
  ])
  const last = page * 512 + 512
  u32(textStart, ...paragraphs.map((item) => textStart + item.end * 2)).copy(word, last)
  kinds.forEach((kind, index) => kind.copy(word, last + 400 + index * 32))
  paragraphs.forEach((item, index) => {
    word[last + (paragraphs.length + 1) * 4 + index * 13] = item.kind ? 200 + item.kind * 16 : 0
  })
  word[last + 511] = paragraphs.length
  const plc = Buffer.concat([u32(0, text.length / 2), u16(0), u32(textStart), u16(0)])
  const clx = Buffer.concat([Buffer.from([0x02]), u32(plc.length), plc])
  const properties = u32(textStart, textStart + text.length, page)
  const rows = u32(textStart, textStart + texts.body.length * 2, page + 1)
  word.writeUInt32LE(clx.length, 154 + 12 * 8)
  word.writeUInt32LE(properties.length, 154 + 12 * 8 + 4)
  word.writeUInt32LE(clx.length + properties.length, 154 + 13 * 8)
  word.writeUInt32LE(rows.length, 154 + 13 * 8 + 4)
  word.writeUInt32LE(0, 154 + 33 * 8)
  word.writeUInt32LE(clx.length, 154 + 33 * 8 + 4)
  return compound({ "/WordDocument": word, "/0Table": Buffer.concat([clx, properties, rows]), "/Data": elsewhere })
}

// PowerPoint 97-2003: a document whose slide list holds one titled slide, the slide's drawing with a text
// box, its notes, and the persist directory and edit that locate them.
function ppt() {
  const atom = (type: number, data: Buffer, instance = 0) =>
    Buffer.concat([u16(instance << 4), u16(type), u32(data.length), data])
  const container = (type: number, children: Buffer[], instance = 0) =>
    Buffer.concat([
      u16(0xf | (instance << 4)),
      u16(type),
      u32(children.reduce((n, child) => n + child.length, 0)),
      ...children,
    ])
  const text = (kind: number, value: string) => [atom(0x0f9f, u32(kind)), atom(0x0fa0, utf16(value))]
  const documentRecord = container(0x03e8, [
    container(
      0x0ff0,
      [atom(0x03f3, u32(2, 0, 0, 256, 0)), ...text(0, "자비수 소개"), ...text(1, "본문 줄\r둘째 줄")],
      0,
    ),
    container(0x0ff0, [atom(0x03f3, u32(3, 0, 0, 0x100, 0))], 2),
  ])
  const slide = container(0x03ee, [
    atom(0x03ef, Buffer.concat([u32(0, 0, 0, 0, 0x100), u16(0, 0)])),
    container(0xf002, [container(0xf00d, text(4, "글상자"))]),
  ])
  const notes = container(0x03f0, [container(0xf002, [atom(0x0fa0, utf16("발표자 메모")), atom(0x0fa0, utf16("*"))])])
  const directoryOffset = documentRecord.length + slide.length + notes.length
  const directory = atom(0x1772, u32(1 | (3 << 20), 0, documentRecord.length, documentRecord.length + slide.length))
  const edit = atom(0x0ff5, Buffer.concat([u32(0), u16(0), Buffer.from([0, 3]), u32(0, directoryOffset, 1, 4, 1)]))
  const stream = Buffer.concat([documentRecord, slide, notes, directory, edit])
  const user = Buffer.concat([u16(0), u16(0x0ff6), u32(20), u32(20, 0xe391c05f, directoryOffset + directory.length)])
  return compound({ "/PowerPoint Document": stream, "/Current User": user })
}

const PDF_TEXT = "BT /F1 18 Tf 20 100 Td (Hello PDF) Tj ET"
const PDF = Buffer.from(
  [
    "%PDF-1.4",
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj",
    `4 0 obj << /Length ${PDF_TEXT.length} >> stream`,
    PDF_TEXT,
    "endstream endobj",
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
    "trailer << /Root 1 0 R >>",
    "%%EOF",
  ].join("\n"),
)
