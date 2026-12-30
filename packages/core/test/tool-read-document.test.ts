import { describe, expect, test } from "bun:test"
import path from "path"
import { constants, crc32, deflateRawSync, deflateSync, type ZlibOptions } from "zlib"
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
        const pageField = `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("3")}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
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
                .join(
                  "",
                )}<w:sectPr><w:headerReference w:type="default" r:id="rId4"/><w:headerReference w:type="first" r:id="rId5"/>
                <w:footerReference w:type="default" r:id="rId6"/><w:titlePg/></w:sectPr></w:body>`,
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
            "word/footer1.xml": part("ftr", paragraph(`${run("- ")}${pageField}${run(" -")}`)),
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

  test("reads only the headers a Word document shows, with a number typed there", async () => {
    const read = (sections: string, settings: string, texts: readonly string[]) =>
      DocumentText.text(
        "docx",
        zip({
          "word/document.xml": xml(
            `<w:document ${W}><w:body><w:p><w:r><w:t>본문</w:t></w:r></w:p><w:sectPr>${sections}</w:sectPr></w:body></w:document>`,
          ),
          "word/settings.xml": xml(`<w:settings ${W}>${settings}</w:settings>`),
          "word/_rels/document.xml.rels": relations(texts.map((_, index) => ["header", `h${index + 1}.xml`])),
          ...Object.fromEntries(
            texts.map((text, index) => [
              `word/h${index + 1}.xml`,
              xml(`<w:hdr ${W}><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:hdr>`),
            ]),
          ),
        }),
      )
    const reference = (type: string, id: number) => `<w:headerReference w:type="${type}" r:id="rId${id}"/>`
    const all = reference("default", 1) + reference("first", 2) + reference("even", 3)
    const texts = ["2026", "첫 쪽", "짝수 쪽"]

    expect(await read(all, "", texts)).toBe("본문\n\n### 머리말\n2026")
    expect(await read(`${all}<w:titlePg/>`, "", texts)).toBe("본문\n\n### 머리말\n2026\n첫 쪽")
    expect(await read(all, "<w:evenAndOddHeaders/>", texts)).toBe("본문\n\n### 머리말\n2026\n짝수 쪽")
    expect(await read("", "", texts)).toBe("본문")
  })

  test("writes formulas of several rows or parts on one line", async () => {
    const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`
    const e = (text: string) => `<m:e>${run(text)}</m:e>`
    const math = (content: string) => `<w:p><m:oMath>${content}</m:oMath></w:p>`

    expect(
      await DocumentText.text(
        "docx",
        zip({
          "word/document.xml": xml(
            `<w:document ${W}><w:body>${[
              `<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr><m:e><m:eqArr>${e("x+y=1")}${e("2x-y=3")}</m:eqArr></m:e></m:d>`,
              `<m:m><m:mr>${e("1")}${e("2")}</m:mr><m:mr>${e("3")}${e("4")}</m:mr></m:m>`,
              `<m:d><m:dPr><m:sepChr m:val=","/></m:dPr>${e("3")}${e("5")}</m:d>`,
              `<m:func><m:fName>${run("log")}</m:fName>${e("x")}</m:func>`,
              `<m:func><m:fName><m:limLow>${e("lim")}<m:lim>${run("n→∞")}</m:lim></m:limLow></m:fName>${e("a")}</m:func>`,
            ]
              .map(math)
              .join("")}</w:body></w:document>`,
          ),
        }),
      ),
    ).toBe(["{x+y=1; 2x-y=3", "[1, 2; 3, 4]", "(3 , 5)", "log(x)", "lim[n→∞](a)"].join("\n"))
  })

  test("gives a table no more columns than one can have, whatever the file says", async () => {
    const word = (span: string) =>
      zip({
        "word/document.xml": xml(
          `<w:document ${W}><w:body><w:tbl><w:tr><w:tc><w:tcPr><w:gridSpan w:val="${span}"/></w:tcPr><w:p><w:r><w:t>가</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`,
        ),
      })
    const hangul = (row: string, column: string) =>
      zip({
        "Contents/section0.xml": xml(
          `<hs:sec ${HP}><hp:p><hp:run><hp:tbl><hp:tr><hp:tc><hp:subList><hp:p><hp:run><hp:t>가</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="${column}" rowAddr="${row}"/></hp:tc></hp:tr></hp:tbl></hp:run></hp:p></hs:sec>`,
        ),
      })

    expect(await DocumentText.text("docx", word("2"))).toBe("| 가 |  |\n| --- | --- |")
    // Word has no more than 63.
    for (const span of ["400", "400000000"]) expect(await DocumentText.text("docx", word(span))).toBe("| 가 |\n| --- |")
    expect(await DocumentText.text("hwpx", hangul("7", "1"))).toBe("|  | 가 |\n| --- | --- |")
    expect(await DocumentText.text("hwpx", hangul("4000000000", "4000000000"))).toBe("| 가 |\n| --- |")
  })

  test("puts the rows a damaged table ran together back in rows as wide as the others", async () => {
    const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
    const row = (...cells: string[]) => `<w:tr>${cells.map(cell).join("")}</w:tr>`
    const amounts = Array.from({ length: 1500 }, (_, index) => `${index}`)
    const read = (rows: string) =>
      DocumentText.text(
        "docx",
        zip({ "word/document.xml": xml(`<w:document ${W}><w:body><w:tbl>${rows}</w:tbl></w:body></w:document>`) }),
      )

    expect(await read(row("항목", "금액", "비고") + row("국비", "120") + row(...amounts) + row("끝"))).toBe(
      [
        "| 항목 | 금액 | 비고 |",
        "| --- | --- | --- |",
        "| 국비 | 120 |  |",
        ...Array.from({ length: 500 }, (_, index) => `| ${index * 3} | ${index * 3 + 1} | ${index * 3 + 2} |`),
        "| 끝 |  |  |",
        "(위 표에는 한 줄에 칸이 100개를 넘는 곳이 있어서, 그 줄은 3칸씩 나누어 적었어요.)",
      ].join("\n"),
    )
    const slide = (cells: readonly string[]) =>
      `<a:tr>${cells.map((text) => `<a:tc><a:txBody><a:p><a:r><a:t>${text}</a:t></a:r></a:p></a:txBody></a:tc>`).join("")}</a:tr>`
    const deck = zip({
      "ppt/presentation.xml": xml(
        `<p:presentation ${P}><p:sldIdLst><p:sldId r:id="rId1"/></p:sldIdLst></p:presentation>`,
      ),
      "ppt/_rels/presentation.xml.rels": rels({ rId1: "slides/slide1.xml" }),
      "ppt/slides/slide1.xml": xml(
        `<p:sld ${P}><p:cSld><p:spTree><a:tbl>${slide(["구분", "인원"])}${slide(amounts.slice(0, 102))}</a:tbl></p:spTree></p:cSld></p:sld>`,
      ),
    })
    expect(await DocumentText.text("pptx", deck)).toContain("\n| 100 | 101 |\n(위 표에는")
    // Filled up to the longest of them, sixteen thousand rows were two hundred million letters.
    const [head, , ...rest] = (await read(row(...amounts))).split("\n")
    expect(head.split(" | ")).toHaveLength(100)
    expect(rest).toHaveLength(15)
    // As many as a table may have are left as they are, and nothing is said of them.
    const wide = await read(row(...amounts.slice(0, 100)) + row("끝"))
    expect(wide.split("\n")).toHaveLength(3)
  })

  test("reads all of a document that lost the ends of its parts, however deep that puts the rest", async () => {
    const run = (index: number) => `<w:r><w:t>${index},</w:t></w:r>`
    const read = (body: string) =>
      DocumentText.text(
        "docx",
        zip({ "word/document.xml": xml(`<w:document ${W}><w:body>${body}</w:body></w:document>`) }),
      )
    const numbers = (text: string) => text.match(/\d+(?=,)/g)?.map(Number)
    const count = Array.from({ length: 12_000 }, (_, index) => index)

    // Cells each in the paragraph of the one before with tags that end nothing, then tables each in a cell of the one
    // before.
    const cells = count.map((index) => `<w:tc><w:p>${run(index)}</w:q></w:t></w:tq>`).join("")
    expect(numbers(await read(`<w:tbl><w:tr>${cells}`))).toEqual(count)
    expect(
      numbers(
        await read(
          count
            .slice(0, 2000)
            .map((index) => `<w:tbl><w:tr><w:tc><w:p>${run(index)}</w:p>`)
            .join(""),
        ),
      ),
    ).toEqual(count.slice(0, 2000))
    // The parser looks for what each tag ends in all that is open, which took minutes with so many of both.
    const started = performance.now()
    const stray = `${"<w:tc><w:p>".repeat(40_000)}${run(7)}${"</w:q>".repeat(400_000)}`
    expect(numbers(await read(`<w:tbl><w:tr>${stray}`))).toEqual([7])
    expect(performance.now() - started).toBeLessThan(10_000)
    // A sound one may have tables in tables, which stay where they are.
    const nested = [1, 2, 3].reduceRight(
      (inner, index) => `<w:tbl><w:tr><w:tc><w:p>${run(index)}</w:p>${inner}</w:tc></w:tr></w:tbl>`,
      "",
    )
    expect(await read(nested)).toBe("| 1,<br>\\| 2,<br>\\\\| 3, \\\\|<br>\\\\| --- \\\\| \\|<br>\\| --- \\| |\n| --- |")
  })

  test("reads charts with labels in tiers, years in red and points of several groups", async () => {
    const point = (value: string | number, index: number) => `<c:pt idx="${index}"><c:v>${value}</c:v></c:pt>`
    const numbers = (values: readonly (string | number)[], format = "General") =>
      `<c:numRef><c:numCache><c:formatCode>${format}</c:formatCode>${values.map(point).join("")}</c:numCache></c:numRef>`
    const named = (name: string) => `<c:tx><c:strRef><c:strCache>${point(name, 0)}</c:strCache></c:strRef></c:tx>`
    const read = (kind: string, ...groups: readonly string[]) =>
      DocumentText.text(
        "docx",
        zip({
          "word/document.xml": xml(
            `<w:document ${W}><w:body><w:p><w:r><w:t>표</w:t></w:r></w:p></w:body></w:document>`,
          ),
          "word/charts/chart1.xml": xml(
            `<c:chartSpace xmlns:c="c"><c:chart><c:plotArea><c:${kind}>${groups.map((group) => `<c:ser>${group}</c:ser>`).join("")}</c:${kind}></c:plotArea></c:chart></c:chartSpace>`,
          ),
          "word/_rels/document.xml.rels": relations([["chart", "charts/chart1.xml"]]),
        }),
      )
    const tiers = `<c:cat><c:multiLvlStrRef><c:multiLvlStrCache><c:lvl>${["1분기", "2분기", "1분기", "2분기"].map(point).join("")}</c:lvl><c:lvl>${point("2025년", 0)}${point("2026년", 2)}</c:lvl></c:multiLvlStrCache></c:multiLvlStrRef></c:cat>`

    expect(await read("barChart", `${named("접수")}${tiers}<c:val>${numbers([1, 2, 3, 4])}</c:val>`)).toEndWith(
      [
        "|  | 접수 |",
        "| --- | --- |",
        "| 2025년 1분기 | 1 |",
        "| 2025년 2분기 | 2 |",
        "| 2026년 1분기 | 3 |",
        "| 2026년 2분기 | 4 |",
      ].join("\n"),
    )
    expect(
      await read(
        "lineChart",
        `${named("예산")}<c:cat>${numbers([2025, 2026], "[Red]0;[Red]\\-0")}</c:cat><c:val>${numbers([10, 20])}</c:val>`,
      ),
    ).toEndWith("| 2025 | 10 |\n| 2026 | 20 |")
    expect(
      await read(
        "lineChart",
        `${named("예산")}<c:cat>${numbers([46023, 46054], "[Blue]yyyy\\-mm")}</c:cat><c:val>${numbers([10, 20])}</c:val>`,
      ),
    ).toEndWith("| 2026-01 | 10 |\n| 2026-02 | 20 |")
    expect(
      await read(
        "scatterChart",
        `${named("가조")}<c:xVal>${numbers([1, 2])}</c:xVal><c:yVal>${numbers([10, 20])}</c:yVal>`,
        `${named("나조")}<c:xVal>${numbers([7, 9])}</c:xVal><c:yVal>${numbers([33, 44])}</c:yVal>`,
      ),
    ).toEndWith(
      [
        "|  | 가로 | 세로 |",
        "| --- | --- | --- |",
        "| 가조 | 1 | 10 |",
        "| 가조 | 2 | 20 |",
        "| 나조 | 7 | 33 |",
        "| 나조 | 9 | 44 |",
      ].join("\n"),
    )
  })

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
        content: ["## 슬라이드 1: 집행 현황", "신청", "심사", "", ...CHARTED, "", "### 메모", "- 금액 다시 볼 것"].join(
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
          "word/document.xml": xml(
            `<w:document ${W}><w:body>${paragraph("노선 조정 계획")}<w:sectPr><w:headerReference r:id="rId1"/></w:sectPr></w:body></w:document>`,
          ),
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
      expect(read).toStartWith(`${SPOILED}\n\n노선 조정 계획\n`)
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

  test("reads no more of a damaged part than it says it holds, and gives up one far past what a document has", async () => {
    const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
    const said = xml(`<w:document ${W}><w:body>${paragraph("가".repeat(3000))}</w:body></w:document>`)
    const more = xml(`<w:document ${W}><w:body>${paragraph("가".repeat(300_000))}</w:body></w:document>`)
    const swollen = await DocumentText.text(
      "docx",
      zip({ "word/document.xml": said }, {}, () => deflateRawSync(Buffer.from(more))),
    )

    expect(swollen).toStartWith(`${SPOILED}\n\n가가가`)
    expect(swollen.length).toBeLessThan(4000)

    const blank = Buffer.alloc(DocumentText.MAX_DOCUMENT_BYTES + 1, " ")
    expect(DocumentText.text("docx", zip({ "word/document.xml": blank }))).rejects.toMatchObject({ kind: "large" })
    // A section of 한글 is unpacked by the reader's own inflater.
    expect(
      DocumentText.text(
        "hwp",
        hwp(1, () => deflateRawSync(blank)),
      ),
    ).rejects.toMatchObject({ kind: "large" })
  })

  it.live("does not take in a document larger than it can hold", () =>
    Effect.gen(function* () {
      const large = { size: DocumentText.MAX_DOCUMENT_BYTES + 1 }
      const files = { read: () => Effect.succeed({ info: large, bytes: zip({ "word/document.xml": "" }) }) }
      const error = yield* ReadToolFileSystem.read(
        files as unknown as Parameters<typeof ReadToolFileSystem.read>[0],
        AbsolutePath.make("/큰 보고서.docx"),
        "큰 보고서.docx",
      ).pipe(Effect.flip)

      expect(error.message).toBe(
        "Cannot read 큰 보고서.docx: the Word document is larger than the 64 MiB document limit",
      )
    }),
  )

  // SheetJS never came back from some of these either: a container whose sectors run in a circle, a record without the
  // length of its text.
  test("never hangs on a damaged file of the older formats", async () => {
    const workbook = utils.book_new()
    const rows = Array.from({ length: 400 }, (_, index) => [`항목 ${index}`, index, `비고 ${index}`])
    utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), "예산")
    const files = [
      ["sheet", write(workbook, { type: "buffer", bookType: "biff8" })],
      ["doc", doc()],
      ["ppt", ppt()],
      ["hwp", hwp(1)],
    ] as const
    let read = 0

    for (const [format, file] of files) {
      const sectors = Math.floor(file.length / 512)
      for (let sector = 0; sector < sectors; sector++)
        for (const damage of ["zero", "ones", "swap", "small"]) {
          const copy = Buffer.from(file)
          const [start, other] = [sector * 512, ((sector * 7 + 3) % sectors) * 512]
          if (damage === "zero") copy.fill(0, start, start + 512)
          if (damage === "ones") copy.fill(255, start, start + 512)
          if (damage === "swap") file.copy(copy, start, other, other + 512)
          // Numbers small enough to be sectors of the file, as a table of which follows which would hold.
          if (damage === "small")
            for (let at = start; at < start + 512; at += 4) copy.writeUInt32LE((at / 4) % sectors, at)
          await DocumentText.text(format, copy).then(
            (text) => {
              read++
              // One that lost its list of sheets was said to be empty or a scan.
              if (format === "sheet") expect(text).toContain("## 시트: ")
            },
            (error) => expect(error).toBeInstanceOf(Error),
          )
        }
    }
    expect(read).toBeGreaterThan(100)
    // What stands in for SheetJS's own reader while it reads is gone after it.
    expect("read_shift" in Uint8Array.prototype).toBe(false)
  })

  test("says that a file of the older formats is damaged when what leads to its texts is", async () => {
    const lost = (file: Buffer) => {
      const copy = Buffer.from(file)
      copy.writeUInt32LE(0xffffffff, copy.indexOf(utf16("Root Entry")) + 76)
      return copy
    }
    const damaged = "\n\n(이 파일은 일부가 망가져 있어서 빠지거나 틀린 글이 있을 수 있어요.)"

    for (const [format, file] of [
      ["doc", doc()],
      ["ppt", ppt()],
    ] as const)
      expect(await DocumentText.text(format, lost(file))).toBe(`${await DocumentText.text(format, file)}${damaged}`)

    // A part that ends before the length the file gives it.
    const short = Buffer.from(doc())
    const size = short.indexOf(utf16("WordDocument")) + 120
    short.writeUInt32LE(short.readUInt32LE(size) + 512, size)
    expect(await DocumentText.text("doc", short)).toEndWith(damaged)
  })

  test("reads what is left of a workbook without one of its sheets or its styles", async () => {
    const row = (text: string) => sheetOf(`<row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row>`)

    expect(await DocumentText.text("sheet", zip(book({ "1월": row("가"), "2월": undefined, "3월": row("다") })))).toBe(
      "## 시트: 1월\n가\n\n## 시트: 2월\n(이 시트는 읽지 못했어요.)\n\n## 시트: 3월\n다",
    )
    const entries = book({ "1월": row("가") })
    const styled = entries["[Content_Types].xml"].replace(
      "</Types>",
      `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
    )
    expect(await DocumentText.text("sheet", zip({ ...entries, "[Content_Types].xml": styled }))).toStartWith(
      "## 시트: 1월\n가\n",
    )
  })

  test("reads a workbook however large it unpacks, however far apart its cells are, and however it is zipped", async () => {
    const cell = (at: string, text: string) => `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`
    const one = book({ 예산: sheetOf(`<row r="1">${cell("A1", "가")}</row>`) })
    const large = `${one["xl/worksheets/sheet1.xml"]}${" ".repeat(70 * 1024 * 1024)}`
    const apart = sheetOf(`<row r="1">${cell("A1", "처음")}</row><row r="1048576">${cell("XFD1048576", "끝")}</row>`)

    expect(await DocumentText.text("sheet", zip({ ...one, "xl/worksheets/sheet1.xml": large }))).toBe(
      "## 시트: 예산\n가",
    )
    expect(await DocumentText.text("sheet", zip(book({ 예산: apart })))).toBe(
      `## 시트: 예산\n(값이 없는 행은 뺐어요: 2~1048575행.)\n처음\n${",".repeat(16_383)}끝`,
    )
    expect(await DocumentText.text("sheet", Buffer.concat([zip(one), Buffer.alloc(100_000, "덧붙은 것")]))).toBe(
      "## 시트: 예산\n가",
    )
    expect(await DocumentText.text("sheet", zip(one, {}, undefined, true))).toBe("## 시트: 예산\n가")
    // A picture that does not unpack takes nothing from what the workbook says.
    const picture = { ...one, "xl/media/image1.png": "그림".repeat(500) }
    const torn = zip(picture, {}, (name, packed) => (name.endsWith(".png") ? packed.fill(0xff, 2) : packed))
    expect(await DocumentText.text("sheet", torn)).toBe("## 시트: 예산\n가")
  })

  test("writes a sheet's cells where they stand, in quotes when a comma or a line is in them", async () => {
    const cell = (at: string, text: string) => `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`
    const rows = [
      `<row r="2">${cell("B2", "항목")}${cell("C2", "금액")}${cell("E2", "비고")}</row>`,
      `<row r="4">${cell("B4", "인건비")}${cell("C4", "1,200,000")}${cell("E4", `"확정" 전\n다시`)}</row>`,
      `<row r="5">${cell("D5", "소계")}<c r="E5" s="1"/></row>`,
    ].join("")
    const from = (dimension: string) =>
      sheetOf(rows).replace("<sheetData>", `<dimension ref="${dimension}"/><sheetData>`)

    expect(await DocumentText.text("sheet", zip(book({ 예산: from("B2:E5") })))).toBe(
      `## 시트: 예산\n(시트의 B열 2행부터 적었어요. 값이 없는 행은 뺐어요: 3행.)\n항목,금액,,비고\n인건비,"1,200,000",,"""확정"" 전\n다시"\n,,소계`,
    )
    expect(await DocumentText.text("sheet", zip(book({ 예산: from("A1:E5") })))).toStartWith(
      "## 시트: 예산\n(시트의 A열 2행부터 적었어요. 값이 없는 행은 뺐어요: 3행.)\n,항목,금액,,비고\n",
    )
  })

  test("writes the numbers of every sheet as Excel in Korean shows them, in new workbooks and old, from 1900 or 1904", async () => {
    const formats: readonly (readonly [code: string, value: number | string, text: string])[] = [
      ["yyyy-mm-dd(aaa)", 46204, "2026-07-01(수)"],
      ["yyyy. m. d.", 46204, "2026. 7. 1."],
      ["[$-412]AM/PM h:mm", 46204.6, "오후 2:24"],
      ["m/d/yy", 46204, "2026-07-01"],
      ["m/d/yy h:mm", 46204.6, "2026-07-01 14:24"],
      ["0건", 12, "12건"],
      ["0h", 8, "8"],
      ["@님", "홍길동", "홍길동님"],
      // As they were read before: right by SheetJS, hidden on purpose, and a number that is no date, which was left out.
      ["0.0%", 0.352, "35.2%"],
      ["yyyy\\-mm\\-dd", 46204, "2026-07-01"],
      [";;;", 12, ""],
      ["yyyy.mm.dd", 20260701, "20260701"],
      ["yyyy-mm-dd", 20260701, "20260701"],
    ]
    const workbook = (date1904: boolean) => {
      const sheet = utils.aoa_to_sheet([["서식", "값"]])
      formats.forEach(([code, value], index) => {
        const early = date1904 && typeof value === "number" && value > 1462 && value < 1e6
        sheet[`A${index + 2}`] = { t: "s", v: `${index}번` }
        sheet[`B${index + 2}`] = {
          t: typeof value === "string" ? "s" : "n",
          v: early ? value - 1462 : value,
          z: code,
        }
      })
      // What a formula that failed shows is no date.
      sheet[`B${formats.length + 2}`] = { t: "e", v: 42, w: "#N/A", z: "yyyy.mm.dd" }
      sheet["!ref"] = `A1:B${formats.length + 2}`
      const made = utils.book_new()
      utils.book_append_sheet(made, sheet, "상반기")
      utils.book_append_sheet(made, sheet, "하반기")
      made.Workbook = { ...made.Workbook, WBProps: { date1904 } }
      return made
    }
    const rows = ["서식,값", ...formats.map(([, , text], index) => `${index}번${text && ","}${text}`), ",#N/A"].join(
      "\n",
    )

    for (const bookType of ["xlsx", "xlsb", "biff8"] as const)
      for (const date1904 of [false, true])
        expect([
          bookType,
          date1904,
          await DocumentText.text("sheet", write(workbook(date1904), { type: "buffer", bookType })),
        ]).toEqual([bookType, date1904, `## 시트: 상반기\n${rows}\n\n## 시트: 하반기\n${rows}`])
  })

  test("reads what the cells of an OpenDocument sheet show, whether or not they name their format", async () => {
    const urn = "urn:oasis:names:tc:opendocument:xmlns"
    const names = `xmlns:office="${urn}:office:1.0" xmlns:table="${urn}:table:1.0" xmlns:text="${urn}:text:1.0" xmlns:style="${urn}:style:1.0" xmlns:number="${urn}:datastyle:1.0"`
    const cells: readonly (readonly [value: string, text: string])[] = [
      [`office:value-type="date" office:date-value="2026-07-01T14:24:00"`, "2026-07-01 14:24"],
      [`office:value-type="date" office:date-value="2026-07-01"`, "2026. 7. 1.(수)"],
      [`office:value-type="time" office:time-value="PT14H24M00S"`, "오후 2:24"],
      [`office:value-type="float" office:value="1234567"`, "1,234,567원"],
      [`office:value-type="string"`, "미정"],
    ]
    const rows = (named: string) =>
      cells
        .map(
          ([value, text]) =>
            `<table:table-row><table:table-cell ${named} ${value}><text:p>${text}</text:p></table:table-cell></table:table-row>`,
        )
        .join("")
    const sheet = (name: string, content: string) => `<table:table table:name="${name}">${content}</table:table>`
    const days = `<number:date-style style:name="N1"><number:month/><number:text>.</number:text><number:day/></number:date-style><style:style style:name="ce1" style:family="table-cell" style:data-style-name="N1"/>`
    const file = zip({
      mimetype: "application/vnd.oasis.opendocument.spreadsheet",
      "META-INF/manifest.xml": xml(`<manifest:manifest xmlns:manifest="${urn}:manifest:1.0"/>`),
      "styles.xml": xml(`<office:document-styles ${names}/>`),
      "content.xml": xml(
        `<office:document-content ${names}><office:automatic-styles>${days}</office:automatic-styles><office:body><office:spreadsheet>${[
          sheet("열", `<table:table-column table:default-cell-style-name="ce1"/>${rows("")}`),
          sheet("칸", rows(`table:style-name="ce1"`)),
          // A program may leave out what a cell shows.
          sheet(
            "값",
            `<table:table-row><table:table-cell office:value-type="date" office:date-value="2026-07-01"></table:table-cell></table:table-row>`,
          ),
        ].join("")}</office:spreadsheet></office:body></office:document-content>`,
      ),
    })
    const shown = cells.map(([, text]) => (text.includes(",") ? `"${text}"` : text)).join("\n")

    expect(await DocumentText.text("sheet", file)).toBe(
      `## 시트: 열\n${shown}\n\n## 시트: 칸\n${shown}\n\n## 시트: 값\n2026-07-01`,
    )
  })

  test("knows the formats Excel in Korean has ready, of which a workbook gives only the numbers", async () => {
    const texts = { 14: "2026-07-01", 31: "2026년 07월 01일", 34: "2026-07-01", 41: " 46,204 ", 3: "46,204" }
    const entries = book({
      예산: sheetOf(
        `<row r="1">${Object.keys(texts)
          .map((_, index) => `<c r="${"ABCDE"[index]}1" s="${index}"><v>46204</v></c>`)
          .join("")}</row>`,
      ),
    })
    const styled = {
      ...entries,
      "[Content_Types].xml": entries["[Content_Types].xml"].replace(
        "</Types>",
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
      ),
      "xl/styles.xml": `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs>${Object.keys(
        texts,
      )
        .map((number) => `<xf numFmtId="${number}"/>`)
        .join("")}</cellXfs></styleSheet>`,
    }
    // The numbers stand in their order in an object.
    const read = Object.values(texts).map((text) => (text.includes(",") ? `"${text}"` : text))
    expect(await DocumentText.text("sheet", zip(styled))).toBe(`## 시트: 예산\n${read.join(",")}`)

    // An old one, whose format 0.000 gets the number 31 in its cell's style and a number that is in no style.
    const sheet = utils.aoa_to_sheet([[46204]])
    sheet.A1.z = "0.000"
    const old = utils.book_new()
    utils.book_append_sheet(old, sheet, "예산")
    const container = CFB.read(write(old, { type: "buffer", bookType: "biff8" }), { type: "buffer" })
    const stream = Buffer.from(CFB.find(container, "/Workbook")!.content as Uint8Array)
    let custom = 0
    for (let at = 0; at + 4 <= stream.length; at += 4 + stream.readUInt16LE(at + 2)) {
      const kind = stream.readUInt16LE(at)
      if (kind === 0x41e && stream.subarray(at + 9, at + 19).equals(utf16("0.000"))) {
        custom = stream.readUInt16LE(at + 4)
        stream.writeUInt16LE(500, at + 4)
      }
      if (kind === 0xe0 && custom && stream.readUInt16LE(at + 6) === custom) stream.writeUInt16LE(31, at + 6)
    }
    expect(await DocumentText.text("sheet", compound({ Workbook: stream }))).toBe("## 시트: 예산\n2026년 07월 01일")
  })

  // By its address alone, models took the comment for one on the line of that number, two rows further down.
  test("says which row of the sheet a comment is on and what that says, and which rows are left out", async () => {
    const workbook = utils.book_new()
    const sheet = utils.aoa_to_sheet([
      ["물품 구입 내역"],
      [],
      ["품명", "금액", "비고", "담당자"],
      [],
      ["책상", "45,000", `${"긴 설명 ".repeat(30)}끝`, "최라온"],
      ["모니터", 63_000, "두\n줄", "정마루"],
      [],
      [],
      ["볼펜", 1_500, null, "문초롱"],
    ])
    sheet.B5.c = [{ a: "KIM", t: "CHECK THIS" }]
    sheet.D6.c = [{ a: "KIM", t: "ASK HIM" }]
    sheet.A8 = { t: "z", c: [{ a: "KIM", t: "ADD ONE" }] }
    utils.book_append_sheet(workbook, sheet, "물품")

    for (const bookType of ["xlsx", "xlsb", "biff8"] as const) {
      const lines = (await DocumentText.text("sheet", write(workbook, { type: "buffer", bookType }))).split("\n")
      expect(lines.slice(0, 3)).toEqual(["## 시트: 물품", "(값이 없는 행은 뺐어요: 2, 4, 7~8행.)", "물품 구입 내역"])
      expect(lines.slice(-5)).toEqual([
        "### 칸에 달린 메모",
        COMMENTS_NOTE,
        `- B5 「45,000」 칸 (시트 5행: 책상,"45,000",${"긴 설명 ".repeat(8)}…,최라온): CHECK THIS`,
        "- D6 「정마루」 칸 (시트 6행: 모니터,63000,두 줄,정마루): ASK HIM",
        "- A8 빈 칸 (시트 8행: 값 없음): ADD ONE",
      ])
    }

    const apart = utils.aoa_to_sheet(Array.from({ length: 31 }, (_, index) => (index % 2 ? [] : [index + 1])))
    const wide = utils.aoa_to_sheet([Array.from({ length: 90 }, (_, index) => 100 + index)])
    wide.A1.c = [{ a: "KIM", t: "TOO MANY" }]
    const other = utils.book_new()
    utils.book_append_sheet(other, apart, "띄엄띄엄")
    utils.book_append_sheet(other, wide, "넓은 줄")
    const read = await DocumentText.text("sheet", write(other, { type: "buffer", bookType: "xlsx" }))
    expect(read).toContain("(값이 없는 행은 뺐어요: 2, 4, 6, 8, 10, 12, 14, 16, 18, 20 … 모두 15개 행.)")
    // Counted by rows, not by the gaps they are in.
    const gaps = utils.aoa_to_sheet(Array.from({ length: 34 }, (_, index) => (index % 3 ? [] : [index + 1])))
    const third = utils.book_new()
    utils.book_append_sheet(third, gaps, "두 줄씩")
    expect(await DocumentText.text("sheet", write(third, { type: "buffer", bookType: "xlsx" }))).toContain(
      "29~30 … 모두 22개 행.)",
    )
    // One that begins at another column.
    const moved = utils.aoa_to_sheet([])
    utils.sheet_add_aoa(
      moved,
      [
        ["품명", "담당자"],
        ["책상", "최라온"],
      ],
      { origin: "B2" },
    )
    moved["!ref"] = "B2:C3"
    moved.C3.c = [{ a: "KIM", t: "HIM" }]
    const fourth = utils.book_new()
    utils.book_append_sheet(fourth, moved, "옮긴 표")
    expect(await DocumentText.text("sheet", write(fourth, { type: "buffer", bookType: "xlsx" }))).toBe(
      `## 시트: 옮긴 표\n(시트의 B열 2행부터 적었어요.)\n품명,담당자\n책상,최라온\n### 칸에 달린 메모\n${COMMENTS_NOTE}\n- C3 「최라온」 칸 (시트 3행: 책상,최라온): HIM`,
    )
    expect(read).toEndWith(
      `- A1 「100」 칸 (시트 1행: ${Array.from({ length: 50 }, (_, index) => 100 + index).join(",")},…): TOO MANY`,
    )
  })

  test("says which formulas have no result, and takes none for that whose result is an empty text", async () => {
    const formula = (at: string, rest: string, attributes = "") => `<c r="${at}"${attributes}><f>A1*2</f>${rest}</c>`
    const rows = [
      `<row r="1"><c r="A1"><v>3</v></c>${formula("B1", "<v>6</v>")}${formula("C1", "<v></v>")}</row>`,
      `<row r="2">${formula("A2", "", ' s="0"')}${formula("B2", "<v/>")}${formula("C2", "<v></v>", ' t="str"')}</row>`,
      `<row r="3"><c r="A3"><f t="shared" si="0"/><v>9</v></c><c r="B3"><f t="shared" si="0"/><v /></c></row>`,
      `<row r="4"><c r="A4" t="inlineStr"><is><t>a &lt;f> of: f x</t></is></c></row>`,
    ].join("")
    const ruled = sheetOf(rows).replace(
      "</worksheet>",
      `<extLst><ext><x14:cfRule r="B9"><xm:f>B9</xm:f></x14:cfRule></ext></extLst></worksheet>`,
    )
    const many = Array.from({ length: 12 }, (_, index) => `<row r="${index + 1}">${formula(`A${index + 1}`, "")}</row>`)
    const said = (cells: string) =>
      `(셈 결과가 저장되지 않은 수식 칸이 있어요: ${cells}. 파일을 열어 한 번 저장하면 값이 보여요.)`

    expect(await DocumentText.text("sheet", zip(book({ 예산: ruled })))).toBe(
      `## 시트: 예산\n(값이 없는 행은 뺐어요: 2행.)\n3,6\n9\na <f> of: f x\n${said("C1, A2, B2, B3")}`,
    )
    // Said of the sheet whose part has them, whichever stands first.
    const swapped = book({ 앞: ruled, 뒤: sheetOf(`<row r="1"><c r="A1"><v>7</v></c></row>`) })
    const links = "xl/_rels/workbook.xml.rels"
    swapped[links] = swapped[links]
      .replace("sheet1.xml", "sheet0.xml")
      .replace("sheet2.xml", "sheet1.xml")
      .replace("sheet0.xml", "sheet2.xml")
    expect(await DocumentText.text("sheet", zip(swapped))).toBe(
      `## 시트: 앞\n7\n\n## 시트: 뒤\n(값이 없는 행은 뺐어요: 2행.)\n3,6\n9\na <f> of: f x\n${said("C1, A2, B2, B3")}`,
    )
    expect(await DocumentText.text("sheet", zip(book({ 앞: ruled, 뒤: sheetOf(many.join("")) })))).toEndWith(
      `## 시트: 뒤\n(비었어요)\n${said("A1, A2, A3, A4, A5, A6, A7, A8, A9, A10 … 모두 12칸")}`,
    )
    // Some programs name each element with the space it is of.
    const prefixed = sheetOf(rows).replace(/<(\/?)(?=[a-z])/g, "<$1x:")
    expect(await DocumentText.text("sheet", zip(book({ 예산: prefixed.replace("xmlns=", "xmlns:x=") })))).toEndWith(
      said("C1, A2, B2, B3"),
    )
  })

  // Each of these took the engine a minute and gigabytes, or never ended.
  test("leaves out cells farther than a sheet goes, and lists longer than their record, and says so", async () => {
    const cell = (at: string, text: string) => `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`
    const far = sheetOf(
      `<row r="1">${cell("A1", "가")}${cell("ZZZZZZ1", "먼 칸")}</row><row r="4000000000">${cell("A4000000000", "먼 줄")}</row>`,
    )
    const damaged = "(이 파일은 일부가 망가져 있어서 빠지거나 틀린 글이 있을 수 있어요.)"

    expect(await DocumentText.text("sheet", zip(book({ 예산: far })))).toBe(`## 시트: 예산\n가\n\n${damaged}`)

    const workbook = utils.book_new()
    utils.book_append_sheet(
      workbook,
      utils.aoa_to_sheet([
        ["가", null, 1],
        ["나", null, 2],
      ]),
      "예산",
    )
    const binary = CFB.read(write(workbook, { type: "buffer", bookType: "xlsb" }), { type: "buffer" })
    const parts = (change: (name: string, content: Buffer) => Buffer) =>
      zip(
        Object.fromEntries(
          binary.FullPaths.flatMap((name: string, index: number) => {
            const content = binary.FileIndex[index].content
            const short = name.replace(/^Root Entry\//, "")
            return short && !short.endsWith("/") && content?.length
              ? [[short, change(short, Buffer.from(content))]]
              : []
          }),
        ),
      )
    // A number not beside the cell before it says first which column it is in, here the 300 millionth.
    const moved = (name: string, content: Buffer) => {
      const copy = Buffer.from(content)
      if (name.endsWith("sheet1.bin"))
        copy.writeUInt32LE(300_000_000, content.indexOf(Buffer.from([2, 12, 2, 0, 0, 0])) + 2)
      return copy
    }
    // A record of metadata that says it has four billion entries, of which none is there.
    const endless = (name: string, content: Buffer) =>
      name.endsWith("sheet1.bin") ? Buffer.concat([Buffer.from([0x33, 4, 255, 255, 255, 255]), content]) : content

    expect(
      await DocumentText.text(
        "sheet",
        parts((_, content) => content),
      ),
    ).toBe("## 시트: 예산\n가,,1\n나,,2")
    expect(await DocumentText.text("sheet", parts(moved))).toBe(`## 시트: 예산\n가\n나,,2\n\n${damaged}`)
    expect(await DocumentText.text("sheet", parts(endless))).toEndWith(damaged)
  })

  test("finds the parts of an archive by what stands before each when the list at its end is damaged", async () => {
    const cell = (text: string) => `<row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row>`
    const sound = zip(book({ "1월": sheetOf(cell("가")), "2월": sheetOf(cell("나")) }))
    const text = "## 시트: 1월\n가\n\n## 시트: 2월\n나"
    const list = sound.indexOf(Buffer.from([0x50, 0x4b, 1, 2]))
    const change = (at: number, ...bytes: number[]) => {
      const copy = Buffer.from(sound)
      Buffer.from(bytes).copy(copy, at)
      return copy
    }
    const entry = sound.indexOf("xl/worksheets/sheet1.xml", list)
    const local = sound.readUInt32LE(entry - 46 + 42)

    // The name in the list and the mark of a part; then the mark of an entry in the list, where the part is, how it is
    // packed, that it is locked, and how it is packed as said before the part.
    for (const damaged of [change(entry + 3, 0xff), change(local, 0)])
      expect(await DocumentText.text("sheet", damaged)).toBe(text)
    for (const damaged of [
      change(entry - 46, 0),
      change(entry - 46 + 42, 0xff, 0xff, 0xff),
      change(entry - 46 + 10, 0x63),
      change(entry - 46 + 8, 1),
      change(local + 8, 0x63),
    ])
      expect((await DocumentText.text("sheet", damaged)).replace(/\n\n\(이 파일은 [^)]*\)$/, "")).toBe(text)
  })

  // One without the list at its end was refused, though all but a few bytes of it had come.
  test("reads a workbook whose download broke off as far as it goes, and says so before and after", async () => {
    const cell = (at: string, text: string) => `<c r="${at}" t="inlineStr"><is><t>${text}</t></is></c>`
    const rows = Array.from(
      { length: 1201 },
      (_, index) =>
        `<row r="${index + 1}">${cell(`A${index + 1}`, `접수 ${(index * 7919) % 10007}`)}<c r="B${index + 1}"><v>${index}</v></c></row>`,
    )
    const line = (index: number) => `접수 ${(index * 7919) % 10007},${index}`
    const ranged = (range: string) =>
      sheetOf(rows.join("")).replace("<sheetData>", `${range && `<dimension ref="${range}"/>`}<sheetData>`)

    for (const pack of [zip, streamed]) {
      const file = pack(book({ 접수: ranged("A1:B1201"), 안내: sheetOf(`<row r="1">${cell("A1", "담당")}</row>`) }))
      const all = `## 시트: 접수\n${rows.map((_, index) => line(index)).join("\n")}\n\n## 시트: 안내\n담당`
      expect(await DocumentText.text("sheet", file)).toBe(all)
      expect(await DocumentText.text("sheet", file.subarray(0, -22))).toBe(`${CUT}\n\n${all}\n\n${CUT}`)
      expect(await DocumentText.sniff(file.subarray(0, -22))).toBe("sheet")

      const half = (await DocumentText.text("sheet", file.subarray(0, file.length / 2))).split("\n")
      const last = half.findIndex((text) => text.startsWith("(원래")) - 3
      expect(last).toBeGreaterThan(300)
      expect(half).toEqual([
        ...[CUT, "", "## 시트: 접수"],
        ...rows.slice(0, last).map((_, index) => line(index)),
        `(원래 1,201행까지 있던 시트인데 ${last}행까지만 읽었어요. 나머지 ${1201 - last}행은 망가져서 파일을 직접 열어 봐도 나오지 않아요. 여기서 센 개수나 합계는 전체가 아니라 ${last}행까지의 값이에요.)`,
        ...["", "## 시트: 안내", "(이 시트는 읽지 못했어요.)", "", CUT],
      ])
    }
    // Another digit in a row that is written as it should be is told by the part's check alone.
    const other = zip(book({ 접수: ranged("A1:B1201") }), {}, (name, packed) =>
      name.endsWith("sheet1.xml")
        ? Buffer.concat([packed.subarray(0, -400), Buffer.alloc(3, 7), packed.subarray(-397)])
        : packed,
    )
    const told = await DocumentText.text("sheet", other)
    expect(told).toStartWith(`${SPOILED}\n\n## 시트: 접수\n`)
    expect(told).toEndWith(`\n\n${DAMAGED}`)
    // A range that is none, or ends before what was read, tells nothing of where the sheet did.
    for (const range of ["", "A1", "A1:B2000000", "A1:B"]) {
      const file = zip(book({ 접수: ranged(range) }))
      const read = await DocumentText.text("sheet", file.subarray(0, file.length / 2))
      expect(read).toContain("원래 몇 행까지 있었는지는 알 수 없으니, 여기서 끝나는 시트라고 보면 안 돼요.")
      expect(read).not.toContain("있던 시트인데")
    }
    await expect(DocumentText.text("sheet", Buffer.from("PK\x03\x04 nothing of a file"))).rejects.toMatchObject({
      message: "it is not a valid ZIP-based document; it may be damaged",
    })
  })

  // openpyxl and others put the list of sheets after them and what kind each part is last, and one without was refused.
  test("reads the sheets of a workbook whose download broke off before the list of them", async () => {
    const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    const text = (at: string, value: string) => `<c r="${at}" t="inlineStr"><is><t>${value}</t></is></c>`
    const parts = book({
      접수: sheetOf(`<row r="1">${text("A1", "도토리")}<c r="B1" s="1"><v>46204</v></c></row>`),
      단가: sheetOf(`<row r="1">${text("A1", "참솔")}<c r="B1"><v>38400</v></c></row>`),
      수량: sheetOf(`<row r="1">${text("A1", "의자")}<c r="B1"><v>12</v></c></row>`),
    })
    const sheets = [1, 2, 3].map((index) => `xl/worksheets/sheet${index}.xml`)
    const file = zip({
      ...Object.fromEntries(sheets.map((name) => [name, parts[name]])),
      "xl/styles.xml": xml(
        `<styleSheet xmlns="${main}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`,
      ),
      "xl/workbook.xml": parts["xl/workbook.xml"].replace('name="단가"', 'name="단가" state="hidden"'),
      "xl/_rels/workbook.xml.rels": parts["xl/_rels/workbook.xml.rels"],
      "[Content_Types].xml": parts["[Content_Types].xml"].replace(
        "</Types>",
        `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`,
      ),
    })
    const before = (name: string, more = 0) => file.subarray(0, file.indexOf(name) - 30 + more)
    const read = (bytes: Uint8Array) => DocumentText.text("sheet", bytes)
    const dated = "도토리,2026-07-01"
    const numbered = [
      `## 시트: 시트 1\n${UNNAMED}\n${dated}`,
      `## 시트: 시트 2\n${UNNAMED}\n참솔,38400`,
      `## 시트: 시트 3\n${UNNAMED}\n의자,12`,
      UNLISTED,
    ]
    const named = [`## 시트: 접수\n${dated}`, "## 시트: 단가 (숨김)\n참솔,38400", "## 시트: 수량\n의자,12"]
    const cut = (sheets: readonly string[]) => [CUT, ...sheets, CUT].join("\n\n")

    expect(await read(file)).toBe(named.join("\n\n"))
    // With the list, whatever comes after it is not needed.
    for (const name of ["[Content_Types].xml", "xl/_rels/workbook.xml.rels"]) {
      expect(await read(before(name))).toBe(cut(named))
      expect(await read(before(name, 60))).toBe(cut(named))
    }
    expect(await read(before("xl/workbook.xml"))).toBe(cut(numbered))
    expect(await DocumentText.sniff(before("xl/workbook.xml"))).toBe("sheet")
    // Without the styles a date is but a number.
    expect(await read(before("xl/styles.xml"))).toBe(
      cut([
        `## 시트: 시트 1\n${UNNAMED}\n(칸의 모양이 적힌 곳이 망가져서, 날짜나 시각이 46204 같은 숫자로 보일 수 있어요.)\n도토리,46204`,
        ...numbered.slice(1),
      ]),
    )
    // The names there are stay, and a sheet called what a nameless one would be is not taken for it.
    const listed = parts["xl/workbook.xml"].slice(0, parts["xl/workbook.xml"].indexOf('<sheet name="단가"'))
    const half = zip({
      ...Object.fromEntries(sheets.map((name) => [name, parts[name]])),
      "xl/workbook.xml": listed.replace("접수", "시트 2"),
      "xl/other.xml": "",
    })
    expect((await read(half.subarray(0, half.indexOf("xl/other.xml")))).match(/## 시트: .*/g)).toEqual([
      "## 시트: 시트 2",
      "## 시트: 시트 2 (이름 모름)",
      "## 시트: 시트 3",
    ])
    // With no sheet at all there is nothing to read.
    const late = zip({ "docProps/app.xml": "<Properties/>", ...parts })
    const none = late.subarray(0, late.indexOf("[Content_Types].xml") - 30)
    await expect(read(none)).rejects.toMatchObject({ kind: "damaged", message: expect.stringContaining("끊겼거나") })
  })

  test("gives no table the name of a chart that is a sheet of its own when a broken download lost which is which", async () => {
    const parts = book({
      "앞 & 뒤": sheetOf(`<row r="1"><c r="A1"><v>1</v></c></row>`),
      그림표: undefined,
      수량: sheetOf(`<row r="1"><c r="A1"><v>2</v></c></row>`),
    })
    const file = zip({
      "xl/worksheets/sheet1.xml": parts["xl/worksheets/sheet1.xml"],
      "xl/worksheets/sheet2.xml": parts["xl/worksheets/sheet3.xml"],
      "xl/chartsheets/sheet1.xml": `<chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>`,
      "xl/workbook.xml": parts["xl/workbook.xml"].replace("앞 & 뒤", "앞 &amp; 뒤"),
      "xl/_rels/workbook.xml.rels": relations([
        ["worksheet", "worksheets/sheet1.xml"],
        ["chartsheet", "chartsheets/sheet1.xml"],
        ["worksheet", "worksheets/sheet2.xml"],
      ]),
      "[Content_Types].xml": parts["[Content_Types].xml"],
    })
    const read = (name: string, from = file) => DocumentText.text("sheet", from.subarray(0, from.indexOf(name) - 30))
    const left = (names: string) =>
      `(시트 목록에 차례대로 적혀 있던 이름: ${names}. 차트만 든 시트처럼 표가 아닌 시트의 이름도 섞여 있을 수 있어서, 어느 이름이 어느 시트의 것인지는 알 수 없어요.)`
    const numbered = [`## 시트: 시트 1\n${UNNAMED}\n1`, `## 시트: 시트 2\n${UNNAMED}\n2`]

    expect((await read("[Content_Types].xml")).match(/^## .*|^\d$/gm)).toEqual([
      "## 시트: 앞 & 뒤",
      "1",
      "## 시트: 그림표",
      "## 시트: 수량",
      "2",
    ])
    // The list is whole, so no sheet is missing from it.
    expect(await read("xl/_rels/workbook.xml.rels")).toBe(
      [CUT, ...numbered, left("「앞 & 뒤」, 「그림표」, 「수량」"), CUT].join("\n\n"),
    )
    expect(await read("xl/workbook.xml")).toBe([CUT, ...numbered, UNLISTED, CUT].join("\n\n"))

    // One with styles it does not have is opened a second time, from what it had at first.
    const styles = `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`
    const twice = zip({
      "[Content_Types].xml": parts["[Content_Types].xml"].replace("</Types>", styles),
      "xl/workbook.xml": parts["xl/workbook.xml"],
      "xl/_rels/workbook.xml.rels": rels({ rId1: "worksheets/sheet1.xml", rId3: "worksheets/sheet2.xml" }, "worksheet"),
      "xl/worksheets/sheet1.xml": parts["xl/worksheets/sheet1.xml"],
      "xl/worksheets/sheet2.xml": parts["xl/worksheets/sheet3.xml"],
      "xl/chartsheets/sheet1.xml": "<chartsheet/>",
      "docProps/app.xml": "<Properties/>",
    })
    expect(await read("docProps/app.xml", twice)).toBe(
      [CUT, "## 시트: 앞 & 뒤\n1", "## 시트: 수량\n2", left("「그림표」"), CUT].join("\n\n"),
    )
  })

  // Excel puts the list of texts after the sheets, so that is what a broken download loses first.
  test("keeps the rows whose texts are left of a workbook that lost the list of them", async () => {
    const entries = book({
      접수: sheetOf(
        Array.from(
          { length: 400 },
          (_, index) =>
            `<row r="${index + 1}"><c r="A${index + 1}" t="s"><v>${index}</v></c><c r="B${index + 1}"><v>${index}</v></c></row>`,
        ).join(""),
      ),
    })
    const type = `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`
    const texts = Array.from({ length: 400 }, (_, index) => `<si><t>이름 ${(index * 7919) % 10007}</t></si>`)
    const file = zip({
      ...entries,
      "[Content_Types].xml": entries["[Content_Types].xml"].replace("</Types>", type),
      "xl/sharedStrings.xml": xml(
        `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${texts.join("")}</sst>`,
      ),
    })
    const start = file.indexOf("xl/sharedStrings.xml") + "xl/sharedStrings.xml".length
    const list = file.indexOf(Buffer.from([0x50, 0x4b, 1, 2]))

    const read = (await DocumentText.text("sheet", file.subarray(0, start + (list - start) / 2))).split("\n")
    const last = read.findIndex((text) => text.startsWith("(이 시트는")) - 3
    expect(last).toBeGreaterThan(50)
    expect(read.slice(3, 3 + last)).toEqual(
      Array.from({ length: last }, (_, index) => `이름 ${(index * 7919) % 10007},${index}`),
    )
    expect(read[3 + last]).toStartWith(`(이 시트는 ${last}행까지만 읽었어요.`)
    expect(await DocumentText.text("sheet", file.subarray(0, start - 60))).toBe(
      `${CUT}\n\n## 시트: 접수\n(이 시트는 읽지 못했어요. 칸의 글자를 모아 둔 곳이 망가져서, 남은 숫자만으로는 무엇의 값인지 알 수 없어요.)\n\n${CUT}`,
    )
    // Looked through anew from each of them, a sheet of nothing but these took minutes.
    const endless = zip(book({ 접수: sheetOf(' t="s"'.repeat(200_000)) }))
    const started = performance.now()
    await DocumentText.text("sheet", endless.subarray(0, -22))
    expect(performance.now() - started).toBeLessThan(10_000)
  })

  test("reads a Word, PowerPoint or Hangul document whose download broke off as far as it goes, and says so", async () => {
    const said = Array.from({ length: 600 }, (_, index) => `방문 ${index}: 손님 ${(index * 7919) % 10007}명`)
    const word = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
    const hangul = (text: string) => `<hp:p><hp:run><hp:t>${text}</hp:t></hp:run></hp:p>`
    const slide = (texts: readonly string[]) =>
      xml(
        `<p:sld ${P}><p:cSld><p:spTree>${texts.map((text) => shape(undefined, text)).join("")}</p:spTree></p:cSld></p:sld>`,
      )
    const files = {
      docx: { "word/document.xml": xml(`<w:document ${W}><w:body>${said.map(word).join("")}</w:body></w:document>`) },
      hwpx: { "Contents/section0.xml": xml(`<hs:sec ${HP}>${said.map(hangul).join("")}</hs:sec>`) },
      pptx: {
        "ppt/presentation.xml": xml(
          `<p:presentation ${P}><p:sldIdLst><p:sldId r:id="rId1"/><p:sldId r:id="rId2"/></p:sldIdLst></p:presentation>`,
        ),
        "ppt/_rels/presentation.xml.rels": rels({ rId1: "slides/slide1.xml", rId2: "slides/slide2.xml" }),
        "ppt/slides/slide1.xml": slide(said),
        "ppt/slides/slide2.xml": slide(["끝"]),
      },
    }

    for (const format of ["docx", "hwpx", "pptx"] as const)
      for (const pack of [zip, streamed]) {
        const file = pack(files[format])
        const all = await DocumentText.text(format, file)
        expect(await DocumentText.text(format, file.subarray(0, -22))).toBe(`${CUT}\n\n${all}\n\n${CUT}`)

        const half = await DocumentText.text(format, file.subarray(0, file.length / 2))
        expect(half).toStartWith(`${CUT}\n\n`)
        expect(half).toEndWith(`\n\n${CUT}`)
        const lines = half.split("\n").filter((line) => line.startsWith("방문"))
        expect(lines.length).toBeGreaterThan(100)
        expect(lines.slice(0, -1)).toEqual(said.slice(0, lines.length - 1))
        if (format === "pptx")
          expect(half).toContain(
            "\n(이 슬라이드는 여기까지만 읽었어요.)\n\n## 슬라이드 2\n(이 슬라이드는 읽지 못했어요.)\n",
          )
      }
    // A number or a letter cut in two is marked, and so is not taken for another.
    for (const [end, seen] of [
      [Buffer.from("손님 3"), "손님 3…"],
      [Buffer.from("손님 37명").subarray(0, -1), "손님 37…"],
      [Buffer.from("가 &am"), "가 …"],
      [Buffer.from("손님 37명</w:"), "손님 37명…"],
    ] as const) {
      const part = Buffer.concat([Buffer.from(`<w:document ${W}><w:body><w:p><w:r><w:t>`), end, Buffer.alloc(99, "0")])
      const file = streamed({ "word/document.xml": part }, 0)
      const cut = file.subarray(0, file.indexOf(end) + end.length)
      expect(await DocumentText.text("docx", cut)).toBe(`${CUT}\n\n${seen}\n\n${CUT}`)
    }
    // One other digit does not hinder the reading, so that only the check, which stands after the part, tells of it.
    const other = streamed(files.docx, 0)
    other[other.indexOf(`손님 ${7919 % 10007}명`) + 7]++
    expect(await DocumentText.text("docx", other.subarray(0, -22))).toStartWith(`${SPOILED}\n\n${CUT}\n\n방문 0`)
    // The end of a workbook inside, kept as it is, is not the end of the document it is in.
    const inside = zip(
      { "word/document.xml": files.docx["word/document.xml"], "word/embeddings/a.xlsx": "책" },
      {},
      (name, packed) => (name.endsWith(".xlsx") ? zip(book({ 안: sheetOf("") })) : packed),
    )
    const list = inside.lastIndexOf("word/document.xml") - 46
    expect(await DocumentText.text("docx", inside.subarray(0, list))).toBe(`${CUT}\n\n${said.join("\n")}\n\n${CUT}`)
  })

  // What reads a whole Hangul document gives the first of one cut short, and nothing to tell it from the whole. It gives
  // up one cut in its only section, so only one of several sections shows that.
  it.live("says of a Hangul document whose download broke off that it is not all there", () =>
    Effect.gen(function* () {
      const lines = Array.from({ length: 900 }, (_, index) => `방문 ${index}: 손님 ${(index * 7919) % 10007}명`)
      const paragraph = (text: string) => `<hp:p><hp:run><hp:t>${text}</hp:t></hp:run></hp:p>`
      const sections = [0, 1, 2]
      const file = zip({
        mimetype: "application/hwp+zip",
        "Contents/content.hpf": xml(
          `<opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest>${sections.map((index) => `<opf:item id="section${index}" href="Contents/section${index}.xml" media-type="application/xml"/>`).join("")}</opf:manifest><opf:spine>${sections.map((index) => `<opf:itemref idref="section${index}"/>`).join("")}</opf:spine></opf:package>`,
        ),
        ...Object.fromEntries(
          sections.map((index) => [
            `Contents/section${index}.xml`,
            xml(
              `<hs:sec ${HP}>${lines
                .slice(index * 300, index * 300 + 300)
                .map(paragraph)
                .join("")}</hs:sec>`,
            ),
          ]),
        ),
      })
      const shown = (bytes: Uint8Array) =>
        readDocument("방문.hwpx", bytes, undefined, { limit: 5 }).pipe(Effect.map((page) => JSON.stringify(page)))
      const whole = yield* shown(file)
      const cut = [yield* shown(file.subarray(0, file.length * 0.9)), yield* shown(file.subarray(0, -22))]
      for (const page of [whole, ...cut]) expect(page).toContain("방문 0: 손님 0명")
      expect([whole, ...cut].map((page) => page.includes(CUT))).toEqual([false, true, true])

      // One whose section has lost its mark or its name before it, all of which is there.
      const at = file.indexOf("Contents/section1.xml")
      for (const place of [at - 30, at]) {
        const copy = Buffer.from(file)
        copy[place] ^= 0xff
        expect(visits(yield* Effect.promise(() => ReadDocument.text("hwpx", copy)))).toEqual(lines)
      }
    }),
  )

  test("reads the footers and formulas of a Hangul document whose list of parts is damaged, and says it is", async () => {
    const paragraph = (inside: string) => `<hp:p><hp:run>${inside}</hp:run></hp:p>`
    const footer = `<hp:ctrl><hp:footer id="1" applyPageType="BOTH"><hp:subList>${paragraph("<hp:t>담당 김민수</hp:t>")}</hp:subList></hp:footer></hp:ctrl>`
    const parts = {
      mimetype: "application/hwp+zip",
      "version.xml": xml(`<hv:HCFVersion xmlns:hv="http://www.hancom.co.kr/hwpml/2011/version" major="5"/>`),
      "Contents/content.hpf": xml(
        `<opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`,
      ),
      "Contents/header.xml": xml(`<hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"/>`),
      "Contents/section0.xml": xml(`<hs:sec ${HP}>${paragraph(`${footer}<hp:t>본문</hp:t>`)}</hs:sec>`),
    }
    const file = zip(parts)
    const whole = await ReadDocument.text("hwpx", file)
    expect(whole).toContain("담당 김민수")
    expect(whole).not.toContain("망가져")

    // The last holds nothing the document says, nor how it hangs together.
    for (const name of ["Contents/content.hpf", "Contents/header.xml", "version.xml"]) {
      const inside = Buffer.from(file)
      const at = inside.indexOf(name) + name.length
      for (let index = 0; index < 8; index++) inside[at + 20 + index] ^= 0x5a
      expect([name, await ReadDocument.text("hwpx", inside)]).toEqual([
        name,
        name.startsWith("Contents/") ? `${whole}\n\n${DAMAGED}` : whole,
      ])
      // The mark before a part, or how large it says that is, all of which is there itself.
      for (const place of [30, 5]) {
        const before = Buffer.from(file)
        before[before.indexOf(name) - place] ^= 0xff
        expect([name, place, await ReadDocument.text("hwpx", before)]).toEqual([name, place, whole])
      }
    }
  })

  // What reads a whole HWP document drops all that comes after damage in the middle, so that what was left was counted as
  // all there is.
  test("says of an HWP document with damage in the middle that its texts may be missing", async () => {
    for (const pack of [HWP_PACKED.checked, HWP_PACKED.bare]) {
      const file = hwpOf([VISITS.slice(0, 200), VISITS.slice(200, 400), VISITS.slice(400)], { pack })
      expect(visits(await ReadDocument.text("hwp", file))).toEqual(VISITS)
      let told = 0

      for (let seed = 1; seed <= 120; seed++) {
        const copy = Buffer.from(file)
        const at = 512 + ((seed * 7919) % (file.length - 520))
        for (let index = 0; index < 4; index++)
          copy[at + index] = (seed * 167 + index * 59 + copy[at + index] * 7) % 256
        const read = await ReadDocument.text("hwp", copy).catch((error) => {
          expect(error).toMatchObject({ kind: expect.stringMatching(/damaged|locked|sealed/) })
          return undefined
        })
        if (read === undefined) continue
        if (visits(read).length === VISITS.length && (pack === HWP_PACKED.bare || !read.includes("망가져"))) {
          // Without a check another letter in the place of one cannot be told.
          if (pack === HWP_PACKED.checked) expect(visits(read)).toEqual(VISITS)
          continue
        }
        told++
        expect(read).toStartWith(`${SPOILED}\n\n`)
        expect(read).toEndWith(`\n\n${DAMAGED}`)
        // The preview shows the same.
        expect(await DocumentText.text("hwp", copy)).toBe(read)
      }
      expect(told).toBeGreaterThan(60)
    }
  })

  test("tells damage to an HWP document's section by its check, or by how its records hang together", async () => {
    const told = async (pack: (body: Buffer) => Buffer) => {
      const read = await ReadDocument.text("hwp", hwpOf([VISITS.slice(0, 20)], { pack }))
      return [read.startsWith(SPOILED), read.endsWith(DAMAGED)]
    }
    const paragraph = hwpRecordsOf(["방문 0: 손님 0명"]).length
    const change = (body: Buffer, at: number, value: number) => {
      const copy = Buffer.from(body)
      copy[at] = value
      return copy
    }

    // Another digit in the place of one, with the check of what it was.
    const digit = (body: Buffer) => change(body, paragraph - 6, 0x37)
    expect(await told((body) => Buffer.concat([deflateRawSync(digit(body)), u32(crc32(body), body.length)]))).toEqual([
      true,
      true,
    ])
    for (const damage of [
      // A record that goes on past the end, and the start of one there is no room for.
      (body: Buffer) => body.subarray(0, -10),
      (body: Buffer) => Buffer.concat([body, u16(0)]),
      // A paragraph three deep in none, a text that is none any more, and one that is no paragraph's.
      (body: Buffer) => change(body, paragraph + 1, 0x0c),
      (body: Buffer) => change(body, paragraph + 26, 0x50),
      (body: Buffer) => change(body, paragraph, 0x52),
      // Two paragraphs run together in one, and a letter that is nothing or half of one.
      (body: Buffer) => change(body, paragraph - 6, 0x0d),
      (body: Buffer) => change(body, paragraph - 6, 0),
      (body: Buffer) => change(body, paragraph - 5, 0xd8),
    ])
      expect(await told((body) => deflateRawSync(damage(body)))).toEqual([true, true])
    // What a control carries is no letter, whatever it is.
    const carried = Buffer.concat([utf16("가"), u16(9, 0x0d, 0, 0xd800, 0, 0, 0, 9), utf16("나")])
    const file = compound({
      "/FileHeader": hwpHeader(1),
      "/BodyText/Section0": deflateRawSync(hwpParagraph(0, carried)),
    })
    expect(await DocumentText.text("hwp", file)).toBe("가\t나")
  })

  test("tells no damage of a sound HWP document, however its sections are packed", async () => {
    const [first, second] = [VISITS.slice(0, 20), VISITS.slice(20, 40)]
    for (const pack of Object.values(HWP_PACKED)) {
      const read = await ReadDocument.text("hwp", hwpOf([first, second], { pack }))
      expect(visits(read)).toEqual([...first, ...second])
      expect(read).not.toContain("망가져")
    }
  })

  test("says that an HWP document lost a section, wherever what leads to it is damaged", async () => {
    const [first, second] = [VISITS.slice(0, 20), VISITS.slice(20, 40)]
    const marked = (text: string) => [text.startsWith(SPOILED), text.endsWith(DAMAGED)]
    // Of two sections one is there; the record of how many there are is all that tells.
    expect(marked(await ReadDocument.text("hwp", hwpOf([first], { count: 2 })))).toEqual([true, true])
    expect(marked(await ReadDocument.text("hwp", hwpOf([first], { count: 1 })))).toEqual([false, false])

    const file = hwpOf([first, second])
    const entry = (name: string) => file.indexOf(utf16(name))
    const change = (at: number, ...bytes: number[]) => {
      const copy = Buffer.from(file)
      Buffer.from(bytes).copy(copy, at)
      return ReadDocument.text("hwp", copy)
    }
    // Its name; what kind of entry it is, without which its text is there all the same.
    const [renamed, unkind] = [await change(entry("Section1"), 0x58), await change(entry("Section1") + 66, 0)]
    expect([renamed, unkind].map(marked)).toEqual([
      [true, true],
      [false, true],
    ])
    expect(visits(renamed)).toEqual(first)
    expect(visits(unkind)).toEqual([...first, ...second])
    // The way into the folder of the sections, each of which is found beside it.
    const lost = await change(entry("BodyText") + 76, 0xff, 0xff, 0xff, 0xff)
    expect(visits(lost)).toEqual([...first, ...second])
    expect(marked(lost)).toEqual([false, true])
  })

  test("says that what an HWP document's sections share is damaged, whose texts are all there", async () => {
    const file = hwpOf([VISITS.slice(0, 20)], { count: 1 })
    const at = file.indexOf(HWP_PACKED.checked(hwpInfo(1)))
    file[at + 3] ^= 0xff
    const read = await ReadDocument.text("hwp", file)
    expect(read).toBe(`${VISITS.slice(0, 20).join("\n")}\n\n${DAMAGED}`)
  })

  it.live("says that an HWP document of which no text is left is cut short or damaged", () =>
    Effect.gen(function* () {
      const file = hwpOf([VISITS])
      const emptied = Buffer.from(file)
      emptied.fill(0xff, file.indexOf(HWP_PACKED.checked(hwpRecordsOf(VISITS))), file.length - 512)
      // 한글 writes what a preview shows first, so that a download that broke off may have nothing else.
      const preview = compound({ "/PrvText": utf16("방문 0"), "/PrvImage": Buffer.alloc(5_000, 1) })
      for (const bytes of [file.subarray(0, 400), file.subarray(0, file.length * 0.7), emptied, preview]) {
        const error = yield* readDocument("방문.hwp", bytes).pipe(Effect.flip)
        expect(error).toBeInstanceOf(ReadToolFileSystem.DocumentError)
        expect(error.message).toContain("끊겼거나 망가진 파일")
        expect(error.message).toContain("downloaded or sent again")
      }
      const other = yield* readDocument("방문.hwp", compound({ "/Workbook": Buffer.alloc(5_000) })).pipe(Effect.flip)
      expect(other.message).toContain("or not an HWP document")
    }),
  )

  // Past the damage "손님 60명" may read "손님 6376명", and all that told of it stood after hundreds of lines.
  it.live("says before a damaged Word document that its numbers may be others, where a reader of pages begins", () =>
    Effect.gen(function* () {
      const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
      const body = Array.from({ length: 300 }, (_, index) => paragraph(`손님 ${(index * 7919) % 10007}명`)).join("")
      const parts = {
        "word/document.xml": xml(`<w:document ${W}><w:body>${body}</w:body></w:document>`),
        "word/styles.xml": xml(`<w:styles ${W}><!--${"모양 ".repeat(50)}--></w:styles>`),
      }
      const spoil = (part: string) =>
        zip(parts, {}, (name, packed) => {
          const at = Math.floor(packed.length * 0.6)
          return name === part
            ? Buffer.concat([packed.subarray(0, at), Buffer.from([1, 2, 3]), packed.subarray(at + 3)])
            : packed
        })
      const file = spoil("word/document.xml")

      const first = yield* readDocument("방문.docx", file, undefined, { limit: 4 })
      expect(first).toMatchObject({ content: `${SPOILED}\n\n손님 0명\n손님 7919명`, truncated: true, next: 5 })
      expect(yield* readDocument("방문.docx", file, undefined, { offset: 5, limit: 1 })).toMatchObject({
        content: "손님 5831명",
      })
      expect(yield* Effect.promise(() => DocumentText.text("docx", file))).toEndWith(`\n\n${DAMAGED}`)
      // How it looks says no numbers.
      const plain = yield* Effect.promise(() => DocumentText.text("docx", spoil("word/styles.xml")))
      expect(plain).toStartWith("손님 0명\n")
      expect(plain).toEndWith(`\n\n${DAMAGED}`)
    }),
  )

  test("says the value of a cell with a comment on one line and no longer than it need be, also left of the table", async () => {
    const sheet = utils.aoa_to_sheet([])
    const rows = [
      [`${"긴 설명 ".repeat(30)}끝`, "두\n줄"],
      ["책상", "최라온"],
    ]
    utils.sheet_add_aoa(sheet, rows, { origin: "B2" })
    sheet.A3 = { t: "s", v: "바깥", c: [{ a: "KIM", t: "OUTSIDE" }] }
    sheet.B2.c = [{ a: "KIM", t: "TOO LONG" }]
    sheet.C2.c = [{ a: "KIM", t: "TWO LINES" }]
    sheet["!ref"] = "A2:C3"
    const workbook = utils.book_new()
    utils.book_append_sheet(workbook, sheet, "물품")
    const packed = CFB.read(write(workbook, { type: "buffer", bookType: "xlsx" }), { type: "buffer" })
    // The range some programs write leaves out a cell beside the table.
    const file = zip(
      Object.fromEntries(
        packed.FullPaths.flatMap((name: string, index: number) => {
          const content = Buffer.from(packed.FileIndex[index].content ?? []).toString()
          return content ? [[name.replace(/^Root Entry\//, ""), content.replace('ref="A2:C3"', 'ref="B2:C3"')]] : []
        }),
      ),
    )
    const brief = `${"긴 설명 ".repeat(8)}…`

    expect(await DocumentText.text("sheet", file)).toEndWith(
      [
        "\n책상,최라온\n### 칸에 달린 메모",
        COMMENTS_NOTE,
        `- B2 「${brief}」 칸 (시트 2행: ${brief},두 줄): TOO LONG`,
        `- C2 「두 줄」 칸 (시트 2행: ${brief},두 줄): TWO LINES`,
        "- A3 「바깥」 칸 (시트 3행: 책상,최라온): OUTSIDE",
      ].join("\n"),
    )
  })

  test("says so when a sheet is cut short though its part is whole", async () => {
    const row = `<row r="1"><c r="A1" t="inlineStr"><is><t>가</t></is></c></row>`
    const cut = sheetOf(row.replace("</row>", "")).replace("</sheetData></worksheet>", "")

    expect(await DocumentText.text("sheet", zip(book({ 예산: cut })))).toBe(
      "## 시트: 예산\n(비었거나, 망가져서 읽지 못했어요.)\n\n(이 파일은 일부가 망가져 있어서 빠지거나 틀린 글이 있을 수 있어요.)",
    )
    expect(await DocumentText.text("sheet", zip(book({ 예산: sheetOf("") })))).toBe("## 시트: 예산\n(비었어요)")
  })

  // Ended wherever its last row did, a damaged sheet had the values of its first rows written over by what came after.
  test("reads the sound rows of a sheet before the damage, and none that come after", async () => {
    const cell = (at: string, value: string) => `<c r="${at}" t="inlineStr"><is><t>${value}</t></is></c>`
    const row = (number: number, value = `값 ${number}`) =>
      `<row r="${number}">${cell(`A${number}`, value)}<c r="B${number}"><f>1+${number}</f><v>${number}</v></c></row>`
    const sound = `${row(1)}${row(2)}<row r="3"/>\n${row(5)}`
    const read = (rest: string, change = (sheet: string) => sheet) =>
      DocumentText.text(
        "sheet",
        zip(book({ 예산: change(sheetOf(sound + rest).replace("</sheetData></worksheet>", "")), 끝: sheetOf(row(1)) })),
      )
    const kept =
      "## 시트: 예산\n(값이 없는 행은 뺐어요: 3~4행.)\n값 1,1\n값 2,2\n값 5,5\n(이 시트는 5행까지만 읽었어요. 그 뒤는 망가져서 파일을 직접 열어 봐도 나오지 않아요. 원래 몇 행까지 있었는지는 알 수 없으니, 여기서 끝나는 시트라고 보면 안 돼요. 여기서 센 개수나 합계는 전체가 아니라 5행까지의 값이에요.)\n\n## 시트: 끝\n값 1,1\n\n(이 파일은 일부가 망가져 있어서 빠지거나 틀린 글이 있을 수 있어요.)"

    for (const rest of [
      "",
      `<row r="6"><c r="A6"><v>6</v>`,
      // A number that does not go up, cells of another row or out of their order, and something between the rows.
      `${row(2, "덮어쓴 값")}${row(7)}`,
      `<row r="6">${cell("A2", "덮어쓴 값")}</row>${row(7)}`,
      `<row r="6">${cell("B6", "나")}${cell("A6", "가")}</row>${row(7)}`,
      `깨진 글${row(6)}`,
      `<row r="6">${cell("A6", "가")}깨진 글</row>${row(7)}`,
      `<row r="6"><c r="A6" t="inlineStr"><is><t>가</t></i${cell("B6", "나")}</row>${row(7)}`,
      // No number, no text of the workbook, a letter that is none, and a tag of a row that lost its name.
      `<row r="6"><c r="A6"><v>1,4#</v></c></row>${row(7)}`,
      `<row r="6"><c r="A6" t="s"><v>8</v></c></row>${row(7)}`,
      `${row(6, "값 \ufffd")}${row(7)}`,
      // A kind of cell there is none of, whose text would be left out, and AA before B.
      `<row r="6"><c r="A6" t="inl/20Str"><is><t>가</t></is></c><c r="B6"><v>6</v></c></row>${row(7)}`,
      `<row r="6">${cell("AA6", "가")}${cell("B6", "나")}</row>${row(7)}`,
      `<r"6">${cell("A6", "가")}</row>${row(7)}`,
    ])
      expect(await read(rest)).toBe(kept)
    expect(await read("", (sheet) => sheet.replace(/<(\/?)(?=[a-z])/g, "<$1x:").replace("xmlns=", "xmlns:x="))).toBe(
      kept,
    )
    const { "xl/_rels/workbook.xml.rels": _, ...unlinked } = book({
      예산: sheetOf(sound).replace(/<\/sheetData>.*/, ""),
    })
    expect(await DocumentText.text("sheet", zip(unlinked))).toContain("(이 시트는 5행까지만 읽었어요.")
    // A row that was kept may have a formula without its result.
    expect(await read(`<row r="6"><c r="A6"><f>1+5</f></c><c r="B6"><v>6</v></c></row><row r="7">`)).toContain(
      "(셈 결과가 저장되지 않은 수식 칸이 있어요: A6.",
    )
    // Texts kept in a list of their own are read as long as that is whole.
    const listed = (strings: string) => {
      const entries = book({
        예산: sheetOf(`<row r="1"><c r="A1" t="s"><v>1</v></c></row>`).replace(/<\/sheetData>.*/, ""),
      })
      const type = `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>`
      return DocumentText.text(
        "sheet",
        zip({
          ...entries,
          "[Content_Types].xml": entries["[Content_Types].xml"].replace("</Types>", type),
          "xl/sharedStrings.xml": xml(strings),
        }),
      )
    }
    const strings = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>가</t></si><si><t>나</t></si></sst>`
    expect(await listed(strings)).toStartWith("## 시트: 예산\n나\n(이 시트는 1행까지만 읽었어요.")
    expect(await listed(strings.replace("</sst>", ""))).toStartWith(
      "## 시트: 예산\n(이 시트는 읽지 못했어요. 칸의 글자를",
    )
    // One whose rows end is read as before, though its part is cut short after them.
    expect(await read("</sheetData><mergeCells>")).toBe(
      kept.replace(
        "(이 시트는 5행까지만 읽었어요. 그 뒤는 망가져서 파일을 직접 열어 봐도 나오지 않아요. 원래 몇 행까지 있었는지는 알 수 없으니, 여기서 끝나는 시트라고 보면 안 돼요. 여기서 센 개수나 합계는 전체가 아니라 5행까지의 값이에요.)\n",
        "",
      ),
    )
  })

  test("reads a workbook of Excel 95 in its code page, and one for both 95 and 97 by its later half", async () => {
    const make = (name: string, text: string, amount: number) => {
      const workbook = utils.book_new()
      utils.book_append_sheet(workbook, utils.aoa_to_sheet([[text, amount]]), name)
      return (bookType: "biff5" | "biff8", stream: string) =>
        Buffer.from(
          CFB.find(CFB.read(write(workbook, { type: "buffer", bookType }), { type: "buffer" }), stream)!.content,
        )
    }
    // "집행" and "총무과" as code page 949 has them, and the record that says it is in that.
    const early = make("NAME", "OFFICE", 1200)("biff5", "/Book")
    for (const [from, to] of [
      ["4e414d45", "c1fdc7e0"],
      ["4f4646494345", "c3d1b9abb0fa"],
      ["42000200e404", "42000200b503"],
    ])
      Buffer.from(to, "hex").copy(early, early.indexOf(from, 0, "hex"))
    const later = make("집행", "총무과", 1300)("biff8", "/Workbook")

    expect(await DocumentText.text("sheet", compound({ "/Book": early }))).toBe("## 시트: 집행\n총무과,1200")
    expect(await DocumentText.text("sheet", compound({ "/Book": early, "/Workbook": later }))).toBe(
      "## 시트: 집행\n총무과,1300",
    )

    // A comment is in the same code page, and stands before the end of the sheet.
    const end = early.lastIndexOf(Buffer.from([0x0a, 0, 0, 0]))
    const note = Buffer.concat([u16(0x1c, 12, 0, 1, 6), Buffer.from("c3d1b9abb0fa", "hex")])
    const noted = Buffer.concat([early.subarray(0, end), note, early.subarray(end)])
    expect(await DocumentText.text("sheet", compound({ "/Book": noted }))).toBe(
      `## 시트: 집행\n총무과,1200\n### 칸에 달린 메모\n${COMMENTS_NOTE}\n- B1 「1200」 칸 (시트 1행: 총무과,1200): 총무과`,
    )

    // Cut short in the middle of its last letter it is read without that, and what is in no code page stays as it is.
    for (const [bytes, said] of [
      ["c3d1b9abb0", "총무"],
      ["c3ffffffff", "Ãÿÿÿÿ"],
    ]) {
      const cut = Buffer.concat([u16(0x1c, 11, 0, 1, 5), Buffer.from(bytes, "hex")])
      const file = Buffer.concat([early.subarray(0, end), cut, early.subarray(end)])
      expect(await DocumentText.text("sheet", compound({ "/Book": file }))).toEndWith(
        `\n- B1 「1200」 칸 (시트 1행: 총무과,1200): ${said}`,
      )
    }

    // "予算" and "経理" as code page 932 has them.
    const japanese = make("NAME", "KIND", 900)("biff5", "/Book")
    for (const [from, to] of [
      ["4e414d45", "975c8e5a"],
      ["4b494e44", "8c6f979d"],
      ["42000200e404", "42000200a403"],
    ])
      Buffer.from(to, "hex").copy(japanese, japanese.indexOf(from, 0, "hex"))
    expect(await DocumentText.text("sheet", compound({ "/Book": japanese }))).toBe("## 시트: 予算\n経理,900")
  })

  // SheetJS takes the bytes of a comment for its letters, and reads on into how it is to look.
  test("reads the comments of an old workbook to their end and no further", async () => {
    const workbook = utils.book_new()
    const sheet = utils.aoa_to_sheet([["항목", 1200]])
    sheet.A1.c = [{ a: "KIM", t: "CHECK AGAIN" }]
    utils.book_append_sheet(workbook, sheet, "예산")
    const stream = Buffer.from(
      CFB.find(CFB.read(write(workbook, { type: "buffer", bookType: "biff8" }), { type: "buffer" }), "/Workbook")!
        .content,
    )
    // The record with the text goes on from the one that says how long it is: a zero, then a byte a letter.
    const at = stream.indexOf("CHECK AGAIN") - 5
    const said = async (text: string) => {
      const letters = utf16(text)
      const wide = Buffer.concat([u16(0x3c, letters.length + 1), Buffer.from([1]), letters])
      const copy = Buffer.concat([stream.subarray(0, at), wide, stream.subarray(at + 5 + "CHECK AGAIN".length)])
      copy.writeUInt16LE(text.length, at - 8)
      return DocumentText.text("sheet", compound({ "/Workbook": copy }))
    }

    expect(await DocumentText.text("sheet", compound({ "/Workbook": stream }))).toBe(
      `## 시트: 예산\n항목,1200\n### 칸에 달린 메모\n${COMMENTS_NOTE}\n- A1 「항목」 칸 (시트 1행: 항목,1200): CHECK AGAIN`,
    )
    for (const text of ["금액은 부가세 포함", "가", "담당 바뀜 3월부터 ".repeat(40).trim()])
      expect(await said(text)).toBe(
        `## 시트: 예산\n항목,1200\n### 칸에 달린 메모\n${COMMENTS_NOTE}\n- A1 「항목」 칸 (시트 1행: 항목,1200): ${text}`,
      )
  })

  test("says which sheets are hidden, and writes a short date the same wherever it is read", async () => {
    const workbook = utils.book_new()
    const day = { t: "n", v: 46_113, z: "m/d/yy" } as const
    utils.book_append_sheet(workbook, { "!ref": "A1:B1", A1: { t: "s", v: "기한" }, B1: day }, "일정")
    utils.book_append_sheet(workbook, utils.aoa_to_sheet([["단가"]]), "계산")
    workbook.Workbook = { Sheets: [{ Hidden: 0 }, { Hidden: 1 }] }

    for (const bookType of ["xlsx", "biff8"] as const)
      expect(await DocumentText.text("sheet", write(workbook, { type: "buffer", bookType }))).toBe(
        "## 시트: 일정\n기한,2026-04-01\n\n## 시트: 계산 (숨김)\n단가",
      )
  })

  test("says of an old workbook whether it is locked or damaged", async () => {
    const workbook = utils.book_new()
    utils.book_append_sheet(workbook, utils.aoa_to_sheet([["가"]]), "예산")
    const stream = Buffer.from(
      CFB.find(CFB.read(write(workbook, { type: "buffer", bookType: "biff8" }), { type: "buffer" }), "/Workbook")!
        .content,
    )
    const start = 4 + stream.readUInt16LE(2)
    const locked = Buffer.concat([
      stream.subarray(0, start),
      Buffer.from([0x2f, 0, 6, 0, 0, 0, 1, 2, 3, 4]),
      stream.subarray(start),
    ])

    expect(DocumentText.text("sheet", compound({ "/Workbook": locked }))).rejects.toMatchObject({ kind: "locked" })
    expect(DocumentText.text("sheet", compound({ "/EncryptedPackage": stream }))).rejects.toMatchObject({
      kind: "locked",
    })
    expect(DocumentText.text("sheet", compound({ "/Workbook": Buffer.alloc(5000, "가나") }))).rejects.toMatchObject({
      kind: "damaged",
    })
  })

  // Past some 7 MB, the table of what follows what no longer fits where a compound file begins.
  test("reads a file of the older formats however large", async () => {
    const workbook = utils.book_new()
    const rows = Array.from({ length: 300 }, (_, index) => [`항목 ${index}`, index])
    utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), "예산")
    const stream = CFB.find(
      CFB.read(write(workbook, { type: "buffer", bookType: "biff8" }), { type: "buffer" }),
      "/Workbook",
    )!
    const file = compound({ "/A": Buffer.alloc(9 * 1024 * 1024, 1), "/Workbook": Buffer.from(stream.content) })

    expect(file.readUInt32LE(72)).toBeGreaterThan(0)
    const unlinked = compound({ "/Workbook": Buffer.from(stream.content) })
    const root = unlinked.indexOf(utf16("Root Entry"))
    unlinked.writeUInt32LE(0xffffffff, root + 76)
    // A stream the folder of the file no longer leads to is there all the same.
    expect(await DocumentText.text("sheet", unlinked)).toStartWith("## 시트: 예산\n항목 0,0\n")
    expect(await DocumentText.text("sheet", file)).toBe(
      ["## 시트: 예산", ...rows.map((row) => row.join(","))].join("\n"),
    )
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
          "## 슬라이드 1: 첫 장",
          "| 합친 칸 |  |",
          "| --- | --- |",
          "### 발표자 노트",
          "발표 메모",
          "",
          "## 슬라이드 2: 둘째 장",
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
      expect(cut).toMatchObject({
        content: [SPOILED, "보고서\n\n| 항목 | 담당 |\n| --- | --- |", DAMAGED].join("\n\n"),
      })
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

  it.live("says that an old Word or Hangul document is locked, and not to ask for its password", () =>
    Effect.gen(function* () {
      const word = doc()
      // The flag stands in the header of the document, which begins with its magic number.
      const header = word.indexOf(u16(0xa5ec, 0xc1))
      word.writeUInt16LE(word.readUInt16LE(header + 10) | 0x100, header + 10)

      for (const [name, bytes] of [
        ["잠긴 공문.hwp", hwp(0b11)],
        ["잠긴 보고서.doc", word],
      ] as const) {
        const error = yield* readDocument(name, bytes).pipe(Effect.flip)
        expect(error.message).toStartWith(`Cannot read ${name}: it is password-protected (encrypted)`)
        expect(error.message).toContain("do not ask for the password")
      }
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
            headers: "\x03\r대외비 2026\r대외비 2026\r- \x13 PAGE \x143\x15 -\r2026-17\r",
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
            "2026-17",
          ].join("\n"),
        })
      }),
  )

  test("keeps a long cell of an old Word table on lines of its own, and the cells of a table inside one apart", async () => {
    const none = { footnotes: "", headers: "", comments: "", boxes: "", deleted: [0, 0] as const }
    const terms = Array.from(
      { length: 10 },
      (_, index) => `제${index + 1}조 ${"계약 상대자는 정한 날까지 낸다. ".repeat(9)}끝`,
    )

    expect(await DocumentText.text("doc", oldWord({ ...none, body: `${terms.join("\v")}\x07비고\x07\n` }))).toBe(
      `${terms.join("\n")}\t비고`,
    )
    expect(
      await DocumentText.text(
        "doc",
        oldWord({ ...none, body: "인력\x07성명\t직위\t김하늘\t주무관\t\x07\n단계\x07모집\v접수\x07\n" }),
      ),
    ).toBe("인력\t성명 | 직위 | 김하늘 | 주무관\n단계\t모집 / 접수")
  })

  // Word keeps a mark from its list of symbols as a bracket, and a form full of them read as "( 동의함 ( 동의하지 않음".
  test("reads the boxes an old Word form ticks, whether put in as symbols or typed in a font of them", async () => {
    const body = "( 동의함 ( 반대 ( 전화 (주) \u00fe 확인 \uf0a8 보류 \u00fe 그대로\r"
    const at = (text: string, from = 0) => body.indexOf(text, from)
    const symbol = (code: number) => Buffer.concat([u16(0x6a09, 1), u16(code)])
    const read = await DocumentText.text(
      "doc",
      oldWord({
        ...{ body, footnotes: "", headers: "", comments: "", boxes: "", deleted: [0, 0] },
        fonts: ["맑은 고딕", "Wingdings"],
        drawn: [
          { at: at("("), length: 1, values: symbol(0xf0fe) },
          { at: at("( 반대"), length: 1, values: symbol(0xf0a8) },
          { at: at("( 전화"), length: 1, values: symbol(0xf028) },
          { at: at("\u00fe 확인"), length: 7, values: u16(0x4a4f, 1) },
          { at: at("\u00fe 그대로"), length: 1, values: u16(0x4a4f, 0) },
        ],
      }),
    )

    expect(read).toBe("☑ 동의함 ☐ 반대 (기호) 전화 (주) ☑ 확인 ☐ 보류 \u00fe 그대로")
  })

  test("leaves out what Word deleted with changes tracked, but not the end of a deleted row", async () => {
    const body = "가\x07나\x07\n다\x07라\x07\n마\x07바\x07\n"
    const none = { footnotes: "", headers: "", comments: "", boxes: "" }

    // Word writes 0x81, the opposite of what the style says, where others write 1.
    for (const mark of [1, 0x81])
      expect(await DocumentText.text("doc", oldWord({ ...none, body, mark, deleted: [5, 5] }))).toBe("가\t나\n\n마\t바")
  })

  it.live("reads a PowerPoint 97-2003 presentation through its persist directory", () =>
    Effect.gen(function* () {
      const result = yield* readDocument("old.ppt", ppt())

      expect(result).toMatchObject({
        document: "PowerPoint 97-2003 presentation",
        content: ["## 슬라이드 1: 자비수 소개", "본문 줄", "둘째 줄", "글상자", "### 발표자 노트", "발표자 메모"].join(
          "\n",
        ),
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
      const expected = ["## 시트: 예산", "항목,금액", "인건비,1500000", "", "## 시트: 빈 시트", "(비었어요)"].join("\n")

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
        content: [
          "## 시트: 예산",
          "항목,금액",
          "인건비,1500000",
          "### 칸에 달린 메모",
          COMMENTS_NOTE,
          "- B2 「1500000」 칸 (시트 2행: 인건비,1500000): 확정 전 다시 볼 것",
        ].join("\n"),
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
        content: expect.stringContaining("- B2 「1500000」 칸 (시트 2행: 인건비,1500000): 단가를 확인해 주세요"),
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

  it.live("goes on in the next line with a cell too long for one, and leaves nothing out", () =>
    Effect.gen(function* () {
      const said = Array.from({ length: 60 }, (_, index) => `제${index + 1}조 ${"정한 날까지 낸다. ".repeat(12)}끝`)
      const one = (content: string) => `<w:tbl><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>`
      const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
      const whole = "가".repeat(1999) + "😀" + "나".repeat(3000)
      const result = yield* readDocument(
        "계약서.docx",
        zip({
          "word/document.xml": xml(
            `<w:document ${W}><w:body>${one(said.map(paragraph).join(""))}${paragraph(whole)}${paragraph("끝")}</w:body></w:document>`,
          ),
        }),
      )
      const content = result.type === "text-page" ? result.content : ""

      expect(content).not.toContain("truncated")
      expect(content.split("\n").every((line) => line.length <= 2002)).toBe(true)
      expect(content.replaceAll("\n↪ ", "")).toBe(`| ${said.join("<br>")} |\n| --- |\n${whole}\n끝`)
      // It goes on after a paragraph of the cell.
      expect(content.split("\n")[0]).toEndWith("끝<br>")
    }),
  )

  // Copied anew for each line it went on in, the rest of one so long took minutes and tens of gigabytes.
  it.live("goes on with a line of millions of letters without copying it each time", () =>
    Effect.gen(function* () {
      const whole = "Send it by the day. ".repeat(150_000)
      const file = zip({
        "word/document.xml": xml(
          `<w:document ${W}><w:body><w:p><w:r><w:t>${whole}</w:t></w:r></w:p></w:body></w:document>`,
        ),
      })
      const before = process.memoryUsage().rss
      const result = yield* readDocument("긴 줄.docx", file)

      expect(result).toMatchObject({ truncated: true, content: expect.stringContaining("day. \n↪ Send") })
      expect(process.memoryUsage().rss - before).toBeLessThan(1024 ** 3)
    }),
  )

  it.live("reports an encrypted Office document", () =>
    Effect.gen(function* () {
      const container = CFB.utils.cfb_new()
      CFB.utils.cfb_add(container, "/EncryptedPackage", Buffer.from("secret"))
      const error = yield* readDocument("locked.docx", CFB.write(container, { type: "buffer" })).pipe(Effect.flip)

      expect(error.message).toStartWith("Cannot read locked.docx: it is password-protected (encrypted)")
      expect(error.message).toContain("do not ask for the password")
    }),
  )

  it.live("hands on all of a long document's text for a program, its long lines whole", () =>
    Effect.gen(function* () {
      const handed: string[] = []
      const read = (paragraphs: readonly string[], page?: ReadToolFileSystem.PageInput) =>
        readDocument(
          "record.docx",
          zip({
            "word/document.xml": xml(
              `<w:document ${W}><w:body>${paragraphs.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`,
            ),
          }),
          { copy: (text) => Effect.sync(() => (handed.push(text), "copy.txt")) },
          page,
        )
      const long = "가나다 ".repeat(1_000).trim()

      expect(yield* read(["한 줄", long])).not.toHaveProperty("copy")
      expect(handed).toEqual([])
      const paragraphs = [long, ...Array.from({ length: 250 }, (_, index) => `${index + 1}번째 방문`)]
      expect(yield* read(paragraphs, { limit: 3 })).toMatchObject({ copy: "copy.txt", truncated: true })
      expect(handed.map((text) => text.split("\n").filter(Boolean))).toEqual([paragraphs])
    }),
  )

  it.live("reads a PDF as text only when asked", () =>
    Effect.gen(function* () {
      const media = yield* readDocument("notice.pdf", PDF, { pdfAsText: Effect.succeed(false) })
      const text = yield* readDocument("notice.pdf", PDF, { pdfAsText: Effect.succeed(true) })
      const cut = yield* Effect.flip(
        readDocument("notice.pdf", PDF.subarray(0, PDF.length * 0.7), { pdfAsText: Effect.succeed(true) }),
      )

      expect(cut.message).toContain("cut short or damaged (끊겼거나 망가진 파일)")
      expect(media).toMatchObject({ type: "file", encoding: "base64", mime: "application/pdf" })
      expect(text).toMatchObject({ type: "text-page", document: "PDF", content: "## 쪽 1\nHello PDF" })
    }),
  )

  it.live(
    "tells where the text of a long PDF is that a model takes in as it is, and hands it none it cannot open",
    () =>
      Effect.gen(function* () {
        const handed: string[] = []
        const read = (bytes: Uint8Array) =>
          readDocument("record.pdf", bytes, {
            pdfAsText: Effect.succeed(false),
            copy: (text) => Effect.sync(() => (handed.push(text), "copy.txt")),
          })
        const drawn = (text: string) =>
          Buffer.from(
            PDF.toString().replace(PDF_TEXT, text).replace(`/Length ${PDF_TEXT.length}`, `/Length ${text.length}`),
          )
        const long = drawn(
          `BT /F1 0.4 Tf 20 140 Td ${Array.from({ length: 250 }, (_, index) => `(Visit ${index + 1}) Tj 0 -0.5 Td`).join(" ")} ET`,
        )

        expect(yield* read(long)).toMatchObject({ type: "file", mime: "application/pdf", copy: "copy.txt" })
        expect(handed.map((text) => text.match(/Visit \d+/g)?.length)).toEqual([250])
        // A short one, and one of scans, of which the model sees more than is read here.
        expect(yield* read(PDF)).not.toHaveProperty("copy")
        const scan = yield* read(drawn("0 0 m 9 9 l S"))
        expect(scan).toMatchObject({ type: "file", mime: "application/pdf" })
        expect(scan).not.toHaveProperty("copy")
        expect(handed).toHaveLength(1)

        const cut = yield* Effect.flip(read(long.subarray(0, long.length * 0.7)))
        expect(cut.message).toContain("cut short or damaged (끊겼거나 망가진 파일)")
        expect(cut.message).toContain("downloaded or sent again")
      }),
  )

  it.live("reads a PDF whose table is wrong about a part, and all but the pages that are damaged themselves", () =>
    Effect.gen(function* () {
      const lines = Array.from({ length: 250 }, (_, index) => `(Visit ${index + 1}) Tj 0 -0.5 Td`).join(" ")
      const page = (contents: number) =>
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents ${contents} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`
      const drawn = (text: string) => `<< /Length ${text.length} >> stream\n${text}\nendstream`
      const first = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        page(5),
        drawn(`BT /F1 0.4 Tf 20 140 Td ${lines} ET`),
      ]
      const later = [page(7), drawn(PDF_TEXT), page(9), drawn("BT /F1 18 Tf 20 100 Td (The end) Tj ET")]
      const sound = listedPdf([first, later])
      const convert = (bytes: Uint8Array) => Effect.promise(() => ReadDocument.convert("pdf", bytes))
      // As a model that takes in a PDF as it is, and one that does not.
      const read = (bytes: Uint8Array, pdfAsText = false) =>
        readDocument("record.pdf", bytes, {
          pdfAsText: Effect.succeed(pdfAsText),
          copy: () => Effect.succeed("copy.txt"),
        })
      const whole = yield* convert(sound)
      expect(whole.text).toContain("Visit 250\n\n## 쪽 2\nHello PDF\n\n## 쪽 3\nThe end")

      const wrong = listedPdf([first, later], 7)
      expect(yield* convert(wrong)).toEqual({ text: `${whole.text}\n\n${DAMAGED}`, blank: [] })
      expect(yield* read(wrong)).toMatchObject({ type: "file", mime: "application/pdf", copy: "copy.txt" })

      // A program would count too few in the text of one with a page left out, and the model may see that page.
      const torn = listedPdf([first, later.with(1, later[1].replace("/Length", "/L)ngth"))])
      const without = yield* convert(torn)
      expect(without).toMatchObject({ blank: [2], broken: "pages" })
      expect(without.text).toMatch(/^\(주의: 이 PDF는 일부가 망가져 있어서 쪽 2의 글을 읽지 못했어요\. 아래/)
      expect(without.text).toEndWith("## 쪽 2\n(이 쪽은 망가져 있어서 읽지 못했어요.)\n\n## 쪽 3\nThe end")
      const seen = yield* read(torn)
      expect(seen).toMatchObject({ type: "file", mime: "application/pdf" })
      expect(seen).not.toHaveProperty("copy")

      // Where the pages break off a provider may refuse it all, so that every model gets what can be read.
      const short = listedPdf([first.with(1, first[1].replace("6 0 R", "99 0 R")), later])
      for (const pdfAsText of [true, false])
        expect(yield* read(short, pdfAsText)).toMatchObject({
          type: "text-page",
          document: "PDF",
          copy: "copy.txt",
          content: expect.stringContaining("그 뒤에 쪽이 더 있었을 수도 있어요."),
        })

      // One of scans with a damaged page among them is still for a model that sees them.
      const scans = [first.with(4, drawn("0 0 m 9 9 l S")), later.with(3, drawn("0 0 m 9 9 l S"))] as const
      expect(
        yield* read(listedPdf([scans[0], scans[1].with(1, scans[1][1].replace("/Length", "/L)ngth"))])),
      ).toMatchObject({ type: "file" })

      // A download that broke off after the end the first part has of its own.
      const cut = yield* Effect.flip(read(sound.subarray(0, sound.indexOf("8 0 obj")), true))
      expect(cut.message).toContain("cut short or damaged (끊겼거나 망가진 파일)")
    }),
  )

  it.live("says that a PDF is locked, in whichever way, and hands it to no model", () =>
    Effect.gen(function* () {
      const key = "0123456789abcdef".repeat(4)
      const locked = (how: string) =>
        Buffer.from(PDF.toString().replace("/Root 1 0 R", `/Root 1 0 R /ID [<${key}> <${key}>] /Encrypt << ${how} >>`))
      for (const [how, reason] of [
        [`/Filter /Standard /V 1 /R 2 /P -4 /O <${key}> /U <${key}>`, "it is password-protected (encrypted)"],
        ["/Filter /Adobe.PubSec /V 2 /Length 128", "it is encrypted in a way that cannot be read here"],
      ])
        for (const pdfAsText of [true, false]) {
          const error = yield* readDocument("record.pdf", locked(how), {
            pdfAsText: Effect.succeed(pdfAsText),
            copy: () => Effect.succeed("copy.txt"),
          }).pipe(Effect.flip)
          expect(error.message).toStartWith(`Cannot read record.pdf: ${reason}`)
          expect(error.message).toContain("do not ask for the password")
        }
    }),
  )

  it.live("leaves other ZIP files to the binary check", () =>
    Effect.gen(function* () {
      const error = yield* readDocument("bundle.zip", zip({ "a.txt": "a" })).pipe(Effect.flip)

      expect(error).toBeInstanceOf(ReadToolFileSystem.BinaryFileError)
    }),
  )
})

describe("ReadTool text in older encodings", () => {
  // "부서,금액\r\n총무과,1200\r\n" as Excel saves a CSV.
  const KOREAN = Buffer.from("bacebcad2cb1ddbed70d0ac3d1b9abb0fa2c313230300d0a", "hex")

  it.live("reads Korean text of code page 949 and UTF-16, and leaves UTF-8 and binary files as they were", () =>
    Effect.gen(function* () {
      const content = "부서,금액\n총무과,1200"
      expect(yield* readDocument("집행.csv", KOREAN)).toMatchObject({ document: "code page 949 text file", content })
      expect(yield* readDocument("집행.csv", KOREAN, undefined, { offset: 2, limit: 1 })).toMatchObject({
        content: "총무과,1200",
        offset: 2,
      })
      expect(
        yield* readDocument(
          "메모.txt",
          Buffer.concat([Buffer.from([0xff, 0xfe]), utf16("부서,금액\r\n총무과,1200\r\n")]),
        ),
      ).toMatchObject({ document: "UTF-16 text file", content })
      expect(
        yield* readDocument(
          "메모.txt",
          Buffer.concat([Buffer.from([0xff, 0xfe]), utf16("부서,금액\r\n총무과,1200\r\n")]).swap16(),
        ),
      ).toMatchObject({ document: "UTF-16 text file", content })
      expect(yield* readDocument("메모.txt", Buffer.from("부서 \ufffd 금액"))).toMatchObject({
        type: "file",
        content: "부서 \ufffd 금액",
      })
      expect(yield* readDocument("자료.bin", Buffer.from([0xb0, 0xa1, 0, 1])).pipe(Effect.flip)).toBeInstanceOf(
        ReadToolFileSystem.BinaryFileError,
      )
    }),
  )

  it.live("reads the Korean of a large older file to its end, even when it begins with pages of numbers", () =>
    Effect.gen(function* () {
      const numbers = Array.from({ length: 30_000 }, (_, index) => `${index},${index * 7}`).join("\r\n")
      for (const head of ["", "부서"]) {
        const file = Buffer.concat([
          ...[head ? KOREAN : Buffer.alloc(0), Buffer.from(`${numbers}\r\n`), KOREAN],
          ...[Buffer.from(`${numbers}\r\n`), KOREAN],
        ])
        const lines = 60_004 + (head ? 2 : 0)

        expect(file.length).toBeGreaterThan(600 * 1024)
        expect(yield* readDocument("큰 집행.csv", file, undefined, { offset: lines - 1 })).toMatchObject({
          document: "code page 949 text file",
          content: "부서,금액\n총무과,1200",
          offset: lines - 1,
        })
      }
      // A letter of UTF-8 may be cut in two where one chunk ends and the next begins.
      const utf8 = Buffer.from("가".repeat(66_000) + "\n" + "x".repeat(300_000) + "\n끝")
      for (const shift of [0, 1, 2])
        expect(
          yield* readDocument("긴 글.txt", Buffer.concat([Buffer.alloc(shift, "a"), utf8]), undefined, { offset: 3 }),
        ).toMatchObject({ content: "끝", offset: 3 })
    }),
  )

  test("reads UTF-16 without a mark either way round, and takes no binary file for it", () => {
    const utf16be = (text: string) => utf16(text).swap16()
    for (const text of [
      "이름\t값\r\n설아름\t58\r\n",
      "가저가저 가저가저 가저가저 가저",
      "plain words 😀 only",
      `${"총무과 예산 1,200원\r\n".repeat(10_000)}끝`,
    ])
      for (const bytes of [utf16(text), utf16be(text)])
        expect(DocumentText.oldText(bytes)).toEqual({ label: "UTF-16 text file", text })
    const words = utf16("이름 값 설아름 58 총무과 예산 ")
    for (const bytes of [
      // A few letters are too few to tell, and so is one zero: taken in pairs, English letters are Hanja.
      utf16("a b c"),
      Buffer.from("abcdefghijklmnopqrstuvwxyz\0z"),
      Buffer.concat([words, Buffer.from([0])]),
      Buffer.concat([words, u16(0, 0)]),
      Buffer.concat([words, u16(0xd800, 0x20)]),
      Buffer.concat([words, u16(7)]),
      u32(1, 2, 3, 4, 5, 6, 7, 8),
      Buffer.from(Float64Array.from([1.5, 2.25, 1200, 44]).buffer),
    ])
      expect(DocumentText.oldText(bytes)).toBeUndefined()
  })

  test("takes UTF-8 cut in the middle of a letter for UTF-8", () => {
    // What is left of the last letter of each is a letter of code page 949 as well.
    for (const text of ["총무과 예산", "budget 가"])
      expect(DocumentText.oldText(Buffer.from(text).subarray(0, -1))).toBeUndefined()
    expect(DocumentText.oldText(Buffer.from("caf\xe9 au lait", "latin1"))?.label).toBeUndefined()
  })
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
    expect(converted.text).toContain("\n\n## 쪽 2\n")
    expect(converted.text).toContain("Hello PDF")
    expect(converted.text).toContain("(no text on this page; it may be a scanned image)")
  })

  test("reads the letters of a PDF whose Korean font is not in it, and tells those of other languages from a scan", async () => {
    // 가족 증명 as each way of writing Korean names its letters.
    const written = {
      "KSCms-UHC-H": "B0A1C1B720C1F5B8ED",
      "KSC-EUC-H": "B0A1C1B720C1F5B8ED",
      "UniKS-UCS2-H": "AC00C8710020C99DBA85",
      "UniKS-UTF16-H": "AC00C8710020C99DBA85",
    }
    const named =
      (encoding: string, ordering = "Korea1") =>
      (id: number) => [
        `${id} 0 obj << /Type /Font /Subtype /Type0 /BaseFont /HYSMyeongJo-Medium /Encoding /${encoding} /DescendantFonts [${id + 1} 0 R] >> endobj`,
        `${id + 1} 0 obj << /Type /Font /Subtype /CIDFontType0 /BaseFont /HYSMyeongJo-Medium /CIDSystemInfo << /Registry (Adobe) /Ordering (${ordering}) /Supplement 1 >> /FontDescriptor ${id + 2} 0 R >> endobj`,
        `${id + 2} 0 obj << /Type /FontDescriptor /FontName /HYSMyeongJo-Medium /Flags 6 /FontBBox [0 -120 1000 880] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 700 /StemV 80 >> endobj`,
      ]
    const standard = (name: string) => (id: number) => [
      `${id} 0 obj << /Type /Font /Subtype /Type1 /BaseFont /${name} >> endobj`,
    ]
    // A page for each font, with these letters in it.
    const pdf = (...pages: readonly (readonly [font: (id: number) => string[], letters: string])[]) =>
      ReadDocument.convert(
        "pdf",
        Buffer.from(
          [
            "%PDF-1.4",
            "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
            `2 0 obj << /Type /Pages /Kids [${pages.map((_, index) => `${index * 10 + 10} 0 R`).join(" ")}] /Count ${pages.length} >> endobj`,
            ...pages.flatMap(([font, letters], index) => {
              const id = index * 10 + 10
              const text = `BT /F1 18 Tf 20 100 Td <${letters}> Tj ET`
              return [
                `${id} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents ${id + 1} 0 R /Resources << /Font << /F1 ${id + 2} 0 R >> >> >> endobj`,
                `${id + 1} 0 obj << /Length ${text.length} >> stream`,
                text,
                "endstream endobj",
                ...font(id + 2),
              ]
            }),
            "trailer << /Root 1 0 R >>",
            "%%EOF",
          ].join("\n"),
        ),
      )

    for (const [encoding, letters] of Object.entries(written))
      expect([encoding, (await pdf([named(encoding), letters])).text]).toEqual([encoding, "## 쪽 1\n가족 증명"])

    // The older encodings of half as wide letters have an overline by name where Korean fonts draw this.
    for (const encoding of ["KSC-EUC-H", "KSCms-UHC-HW-H"])
      expect((await pdf([named(encoding), "B0A17EB0A1"])).text).toBe("## 쪽 1\n가~가")

    const japanese = [named("90ms-RKSJ-H", "Japan1"), "93FA967B8CEA"] as const
    await expect(pdf(japanese)).rejects.toThrow("in a font that cannot be read here")
    const mixed = await pdf([named("KSCms-UHC-H"), written["KSCms-UHC-H"]], japanese)
    expect(mixed.blank).toEqual([2])
    expect(mixed.text.split("\n\n")).toEqual([
      "## 쪽 1\n가족 증명",
      "## 쪽 2\n(no text on this page; it may be a scanned image or in a font that cannot be read here)",
      expect.stringContaining("그 글자는 위의 글에서 빠졌어요."),
    ])
    // Blanks of such a font leave nothing out: the narrow one and the wide one, as each way of writing names it.
    const korean = [named("KSCms-UHC-H"), written["KSCms-UHC-H"]] as const
    for (const [encoding, ordering, blanks] of [
      ["90ms-RKSJ-H", "Japan1", "208140"],
      ["GBK-EUC-H", "GB1", "20A1A1"],
      ["ETen-B5-H", "CNS1", "20A140"],
      ["UniGB-UTF16-H", "GB1", "00203000"],
      // By its number among the letters of the font.
      ["Identity-H", "GB1", "0001"],
    ]) {
      expect((await pdf(korean, [named(encoding, ordering), blanks])).text).toBe(
        "## 쪽 1\n가족 증명\n\n## 쪽 2\n(no text on this page; it may be a scanned image)",
      )
      expect((await pdf(korean, [named(encoding, ordering), `${blanks}B0EC`])).text).toContain("위의 글에서 빠졌어요.")
    }
    // A Korean way of writing that the PDF format does not name, of which the letters are lost all the same.
    await expect(pdf([named("UniKS-UTF8-H"), "EAB080"])).rejects.toThrow("in a font that cannot be read here")

    // PDF.js asks for the file of this font as well, and nothing is left out without it.
    const helvetica = [standard("Helvetica"), Buffer.from("Report 2026").toString("hex")] as const
    expect((await pdf(helvetica, [standard("Symbol"), "616263"])).text).toBe("## 쪽 1\nReport 2026\n\n## 쪽 2\nαβχ")
  })

  test("reads the ticks and boxes of a form, drawn with letters of a font of signs, as what they show", async () => {
    // The font may be in the file or not. A tick is a 4 there.
    const read = async (font: string) => {
      const text = [
        "BT /F1 12 Tf 20 100 Td (Room 4, 44 people) Tj ET",
        "BT /F2 12 Tf 20 80 Td (4) Tj /F1 12 Tf ( agreed) Tj ET",
        "BT /F2 12 Tf 20 60 Td (8) Tj /F1 12 Tf ( refused) Tj ET",
        "BT /F2 12 Tf 20 40 Td (nlo\\300) Tj /F1 12 Tf ( 4) Tj ET",
      ].join(" ")
      return ReadDocument.convert(
        "pdf",
        Buffer.from(
          [
            "%PDF-1.4",
            "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj",
            "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
            "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >> endobj",
            `4 0 obj << /Length ${text.length} >> stream`,
            text,
            "endstream endobj",
            "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj",
            `6 0 obj << /Type /Font /Subtype /Type1 ${font} >> endobj`,
            "trailer << /Root 1 0 R >>",
            "%%EOF",
          ].join("\n"),
        ),
      ).then((converted) => converted.text)
    }
    const named = "/Encoding << /Type /Encoding /Differences [52 /a20 56 /a24 108 /a71 110 /a73 /a74 192 /a140] >>"
    const signs = "## 쪽 1\nRoom 4, 44 people\n✔ agreed\n✘ refused\n■●❏➀ 4"

    expect(await read("/BaseFont /ZapfDingbats")).toBe(signs)
    expect(await read(`/BaseFont /ABCDEF+Dingbats ${named}`)).toBe(signs)
    expect(await read("/BaseFont /Courier")).toBe("## 쪽 1\nRoom 4, 44 people\n4 agreed\n8 refused\nnlo 4")
  })

  test("reads the ticks on every page of forms put together, without unpacking the scans behind them", async () => {
    const stream = (id: number, head: string, content: Buffer | string) => [
      `${id} 0 obj << ${head} /Length ${content.length} >> stream\n`,
      content,
      "\nendstream endobj\n",
    ]
    // Each page has a font of its own, as in a file made of many.
    const read = async (count: number, steps = "") => {
      const pages = Array.from({ length: count }, (_, index) => index * 3 + 10)
      const started = performance.now()
      const { text } = await ReadDocument.convert(
        "pdf",
        Buffer.concat(
          [
            "%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
            `2 0 obj << /Type /Pages /Kids [${pages.map((id) => `${id} 0 R`).join(" ")}] /Count ${count} >> endobj\n`,
            "3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
            ...stream(
              4,
              "/Type /XObject /Subtype /Image /Width 16000 /Height 16000 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /DCTDecode",
              scan,
            ),
            ...pages.flatMap((id) => [
              `${id} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents ${id + 1} 0 R /Resources << /XObject << /X 4 0 R >> /Font << /F1 3 0 R /F2 ${id + 2} 0 R >> >> >> endobj\n`,
              ...stream(
                id + 1,
                "",
                `${steps} /X Do BT /F2 12 Tf 20 80 Td (4) Tj /F1 12 Tf ( I agree to these 4 terms) Tj ET`,
              ),
              `${id + 2} 0 obj << /Type /Font /Subtype /Type1 /BaseFont /ZapfDingbats >> endobj\n`,
            ]),
            "trailer << /Root 1 0 R >>\n%%EOF",
          ].map((part) => Buffer.from(part)),
        ),
      )
      return { parts: text.split("\n\n"), time: performance.now() - started }
    }
    // A gray JPEG of 16,000 by 16,000 dots, each square of eight by eight in two bits that are zero.
    const table = `ffc40014%0100${"00".repeat(15)}00`
    const scan = Buffer.concat([
      Buffer.from(
        `ffd8 ffdb004300${"01".repeat(64)} ffc0000b083e803e800101 1100 ${table.replace("%", "00")} ${table.replace("%", "10")} ffda0008010100003f00`.replaceAll(
          " ",
          "",
        ),
        "hex",
      ),
      Buffer.alloc((2000 * 2000) / 4),
      Buffer.from("ffd9", "hex"),
    ])
    const page = (index: number, sign = "✔") => `## 쪽 ${index + 1}\n${sign} I agree to these 4 terms`

    const forms = await read(30)
    expect(forms.parts).toEqual(Array.from({ length: 30 }, (_, index) => page(index)))
    // About ten seconds with the scan unpacked, and a tenth of one without.
    expect(forms.time).toBeLessThan(4_000)

    // Pages of so many lines that their fonts are not all looked at: it says so.
    const plans = await read(4, "0 w ".repeat(300_000))
    expect(plans.parts).toEqual([page(0), page(1), page(2, "4"), page(3, "4"), expect.stringContaining("쪽 3부터는")])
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

  test("reads what was chosen in a PDF form: the words the person saw, one box of several, or none", async () => {
    const widget = (id: number, more: string) =>
      `${id} 0 obj << /Type /Annot /Subtype /Widget /Rect [10 10 90 30] /P 3 0 R ${more} >> endobj`
    const boxes = (first: number, parent: number, names: readonly string[], on: string) =>
      names.map((name, index) =>
        widget(
          first + index,
          `/Parent ${parent} 0 R /AS /${name === on ? name : "Off"} /AP << /N << /${name} << >> /Off << >> >> >>`,
        ),
      )
    const group = (id: number, title: string, flags: number, on: string, kids: readonly number[]) =>
      `${id} 0 obj << /FT /Btn /Ff ${flags} /T (${title}) /V /${on} /Kids [${kids.map((kid) => `${kid} 0 R`).join(" ")}] >> endobj`
    const pdf = Buffer.from(
      [
        "%PDF-1.4",
        "1 0 obj << /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [5 0 R 6 0 R 10 0 R 20 0 R 30 0 R 40 0 R] >> >> endobj",
        "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj",
        "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Annots [5 0 R 6 0 R 11 0 R 12 0 R 21 0 R 22 0 R 31 0 R 32 0 R 33 0 R 41 0 R 42 0 R 43 0 R] >> endobj",
        widget(5, "/FT /Ch /Ff 131072 /T (city) /V (36) /Opt [[(11) (Seoul)] [(36) (Sejong)]]"),
        widget(
          6,
          "/FT /Ch /Ff 2097152 /T (fields) /V [(1) (3)] /Opt [[(1) (Startup)] [(2) (Welfare)] [(3) (Culture)]]",
        ),
        group(10, "gender", 49152, "Off", [11, 12]),
        ...boxes(11, 10, ["M", "F"], ""),
        group(20, "kind", 49152, "renew", [21, 22]),
        ...boxes(21, 20, ["new", "renew"], "renew"),
        group(30, "paper", 0, "2", [31, 32, 33]),
        ...boxes(31, 30, ["1", "2", "3"], "2"),
        group(40, "size", 49152, "1", [41, 42, 43]),
        ...boxes(41, 40, ["0", "1", "2"], "1"),
        "trailer << /Root 1 0 R >>",
        "%%EOF",
      ].join("\n"),
    )

    expect((await ReadDocument.convert("pdf", pdf)).text).toEndWith(
      [
        "## 양식에 채운 값",
        "- city: Sejong",
        "- fields: Startup, Culture",
        "- gender: ☐ (고르지 않음)",
        "- kind: ☑ renew",
        "- paper: ☑ 3개 가운데 2번째",
        "- size: ☑ 3개 가운데 2번째",
      ].join("\n"),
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

const VISITS = Array.from({ length: 600 }, (_, index) => `방문 ${index}: 손님 ${(index * 7919) % 10007}명`)
const visits = (text: string): readonly string[] => text.match(/방문 \d+: 손님 \d+명/g) ?? []

const DAMAGED = "(이 파일은 일부가 망가져 있어서 빠지거나 틀린 글이 있을 수 있어요.)"
const CUT =
  "(이 파일은 끝부분이 잘렸거나 망가져 있어서 남아 있는 데까지만 읽었어요. 빠지거나 틀린 글이 있을 수 있으니, 이것이 전부라고 보면 안 돼요.)"
const SPOILED =
  "(주의: 이 파일은 글이 든 곳이 망가져 있어서 아래 글자와 숫자가 원래와 다르거나 일부가 빠졌을 수 있어요. 그럴듯해 보여도 숫자나 개수를 그대로 믿지 말고, 온전한 파일과 맞춰 보세요.)"
const UNNAMED =
  "(이 시트는 이름이 적힌 곳이 망가져서 번호만 붙였어요. 원래 이름이 무엇인지, 숨긴 시트였는지는 알 수 없어요.)"
const UNLISTED = "(시트 목록이 적힌 곳이 망가져서, 여기 없는 시트가 더 있었을 수도 있어요.)"
const COMMENTS_NOTE = "(「」 안이 메모가 달린 칸의 값이고, 괄호 안이 그 줄이에요. 번호는 시트의 행 번호예요.)"

const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`
const P = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`
const HP = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`

const xml = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${body}`

const sheetOf = (rows: string) =>
  xml(
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`,
  )

/** The parts of a workbook; a sheet without content is listed in it but not there. */
const book = (sheets: Record<string, string | undefined>) => {
  const names = Object.keys(sheets)
  const main = "application/vnd.openxmlformats-officedocument.spreadsheetml"
  return {
    "[Content_Types].xml": xml(
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${main}.sheet.main+xml"/>${names.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${main}.worksheet+xml"/>`).join("")}</Types>`,
    ),
    "_rels/.rels": rels({ rId1: "xl/workbook.xml" }, "officeDocument"),
    "xl/workbook.xml": xml(
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((name, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`,
    ),
    "xl/_rels/workbook.xml.rels": relations(names.map((_, index) => ["worksheet", `worksheets/sheet${index + 1}.xml`])),
    ...Object.fromEntries(
      names.flatMap((name, index) => {
        const content = sheets[name]
        return content === undefined ? [] : [[`xl/worksheets/sheet${index + 1}.xml`, content]]
      }),
    ),
  } as Record<string, string>
}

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

// A ZIP archive of deflated entries, as Office and Hancom write them. `damage` alters an entry after it is packed; a `long`
// one says its sizes and places in the wider fields a file past 4 GiB needs.
function zip(
  entries: Record<string, string | Buffer>,
  options: ZlibOptions = {},
  damage = (_: string, packed: Buffer): Buffer => packed,
  long = false,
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
      if (!long) return Buffer.concat([header, entry.name])
      for (const at of [20, 24, 42]) header.writeUInt32LE(0xffffffff, at)
      header.writeUInt16LE(28, 30)
      return Buffer.concat([header, entry.name, u16(1, 24), u64(entry.size, entry.data.length, offsets[index])])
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
  if (!long) return Buffer.concat([...locals, central, end])
  const place = end.readUInt32LE(16)
  end.fill(0xff, 8, 20)
  return Buffer.concat([
    ...[...locals, central],
    ...[u32(0x06064b50), u64(44), u16(45, 45), u32(0, 0), u64(records.length, records.length, central.length, place)],
    ...[u32(0x07064b50, 0), u64(place + central.length), u32(1)],
    end,
  ])
}

/** A ZIP archive as programs write one while they make it: the check and the sizes of each part stand after it. */
function streamed(entries: Record<string, string | Buffer>, level = 6) {
  const locals: Buffer[] = []
  const listed: Buffer[] = []
  for (const [name, content] of Object.entries(entries)) {
    const packed = deflateRawSync(Buffer.from(content), { level })
    const sizes = u32(crc32(content), packed.length, Buffer.byteLength(content))
    const place = locals.reduce((total, local) => total + local.length, 0)
    const letters = Buffer.from(name)
    const head = [u16(20, 8, 8, 0, 0), Buffer.alloc(12), u16(letters.length, 0), letters]
    locals.push(Buffer.concat([u32(0x04034b50), ...head, packed, u32(0x08074b50), sizes]))
    const tail = [sizes, u16(letters.length, 0, 0, 0, 0, 0, 0), u32(place), letters]
    listed.push(Buffer.concat([u32(0x02014b50), u16(20, 20, 8, 8, 0, 0), ...tail]))
  }
  const [parts, list] = [Buffer.concat(locals), Buffer.concat(listed)]
  const end = [u16(0, 0, listed.length, listed.length), u32(list.length, parts.length), u16(0)]
  return Buffer.concat([parts, list, u32(0x06054b50), ...end])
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
const u64 = (...values: number[]) => Buffer.from(BigUint64Array.from(values.map(BigInt)).buffer)

const hwpRecord = (tag: number, level: number, body: Buffer) =>
  Buffer.concat([u32((tag | (level << 10) | (body.length << 20)) >>> 0), body])
const hwpParagraph = (level: number, text: Buffer) =>
  Buffer.concat([hwpRecord(0x42, level, Buffer.alloc(22)), hwpRecord(0x43, level + 1, Buffer.concat([text, u16(13)]))])
const hwpRecordsOf = (lines: readonly string[]) => Buffer.concat(lines.map((line) => hwpParagraph(0, utf16(line))))
/** What the sections of an HWP document share, which begins with how many there are. */
const hwpInfo = (count: number) => hwpRecord(0x10, 0, Buffer.concat([u16(count), Buffer.alloc(24)]))

function hwpHeader(flags: number) {
  const header = Buffer.alloc(256)
  header.write("HWP Document File", "latin1")
  header.writeUInt32LE(0x05000300, 32)
  header.writeUInt32LE(flags, 36)
  return header
}

// The ways a section may be packed: as 한글 does, with its check and its length after it; without them; with the
// letters of zlib around it; and not at all.
const HWP_PACKED = {
  checked: (body: Buffer) => Buffer.concat([deflateRawSync(body), u32(crc32(body), body.length)]),
  bare: (body: Buffer) => deflateRawSync(body),
  zlib: (body: Buffer) => deflateSync(body),
  plain: (body: Buffer) => body,
}

/** HWP 5.0 with sections of plain paragraphs, and with what they share when it is to say how many there are. */
function hwpOf(
  sections: readonly (readonly string[])[],
  { pack = HWP_PACKED.checked, count }: { readonly pack?: (body: Buffer) => Buffer; readonly count?: number } = {},
) {
  return compound({
    "/FileHeader": hwpHeader(pack === HWP_PACKED.plain ? 0 : 1),
    ...(count === undefined ? {} : { "/DocInfo": pack(hwpInfo(count)) }),
    ...Object.fromEntries(sections.map((lines, index) => [`/BodyText/Section${index}`, pack(hwpRecordsOf(lines))])),
  })
}

// HWP 5.0 with a paragraph, a paragraph anchoring a one-row table, and a paragraph with an inline tab control.
function hwp(flags: number, damage = (packed: Buffer): Buffer => packed) {
  const [record, paragraph] = [hwpRecord, hwpParagraph]
  const control = (code: number) => u16(code, 0, 0, 0, 0, 0, 0, code)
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
  return compound({
    "/FileHeader": hwpHeader(flags),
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
// "\v" for the end of a paragraph inside a cell and "\t" for the end of a cell of a table inside it.
function oldWord(texts: {
  readonly body: string
  readonly footnotes: string
  readonly headers: string
  readonly comments: string
  readonly boxes: string
  readonly deleted: readonly [start: number, length: number]
  readonly mark?: number
  /** Letters of the body that say more of how they are drawn. */
  readonly drawn?: readonly { readonly at: number; readonly length: number; readonly values: Buffer }[]
  readonly fonts?: readonly string[]
}) {
  // In the order of their lengths in the header: body, footnotes, headers, macros, comments, endnotes, boxes, header boxes.
  const parts = [texts.body, texts.footnotes, texts.headers, "", texts.comments, "", texts.boxes, ""]
  const text = utf16(
    parts
      .join("")
      .replace(/[\n\f]/g, "\x07")
      .replace(/[\v\t]/g, "\r"),
  )
  const textStart = 0x400
  const page = Math.max(4, Math.ceil((textStart + text.length) / 512))
  const paragraphs = [...texts.body.matchAll(/[^\r\x07\n\v\f\t]*([\r\x07\n\v\f\t])/g)].map((match) => ({
    end: match.index + match[0].length,
    kind: { "\r": 0, "\n": 2, "\f": 3, "\t": 4 }[match[1]] ?? 1,
  }))
  // A page has room for what twenty paragraphs say of themselves.
  const pages = Array.from({ length: Math.ceil(paragraphs.length / 20) }, (_, index) =>
    paragraphs.slice(index * 20, index * 20 + 20),
  )
  const word = Buffer.alloc((page + 1 + pages.length) * 512)
  word.writeUInt16LE(0xa5ec, 0)
  word.writeUInt16LE(0xc1, 2)
  word.writeUInt16LE(14, 32)
  word.writeUInt16LE(22, 62)
  parts.forEach((part, index) => word.writeUInt32LE(part.length, 64 + 12 + index * 4))
  word.writeUInt16LE(93, 152)
  text.copy(word, textStart)
  // The page of character properties: the runs that say something of themselves, each between two that do not.
  const said = [
    { at: texts.deleted[0], length: texts.deleted[1], values: Buffer.from([0x00, 0x08, texts.mark ?? 1]) },
    ...(texts.drawn ?? []),
  ].sort((a, b) => a.at - b.at)
  const places = [0, ...said.flatMap((run) => [run.at, run.at + run.length]), text.length / 2]
  const runs = u32(...places.map((at) => textStart + at * 2))
  runs.copy(word, page * 512)
  said.forEach((run, index) => {
    const place = 400 - index * 16
    word[page * 512 + runs.length + index * 2 + 1] = place / 2
    Buffer.concat([Buffer.from([run.values.length]), run.values]).copy(word, page * 512 + place)
  })
  word[page * 512 + 511] = places.length - 1
  // The pages of paragraph properties: whether each paragraph stands in a table, and whether it ends a row there.
  const kinds = [
    Buffer.from([0]),
    Buffer.from([3, 0, 0, 0x16, 0x24, 1]),
    // The shape of the table, whose length takes two bytes, stands before the mark of a row's end.
    Buffer.from([8, 0, 0, 0x16, 0x24, 1, 0x08, 0xd6, 4, 0, 1, 2, 3, 0x17, 0x24, 1]),
    Buffer.from([5, 0, 0, 0x46, 0x66, 4, 0, 0, 0, 0]),
    Buffer.from([5, 0, 0, 0x16, 0x24, 1, 0x4b, 0x24, 1, 0]),
  ]
  const shape = Buffer.alloc(300)
  const elsewhere = Buffer.concat([
    ...[Buffer.alloc(4), u16(314), Buffer.from([0x16, 0x24, 1])],
    ...[u16(0xd608, shape.length + 1), shape, Buffer.from([0x17, 0x24, 1])],
  ])
  const bounds = [0, ...pages.map((items) => items.at(-1)?.end ?? 0)].map((end) => textStart + end * 2)
  pages.forEach((items, number) => {
    const last = (page + 1 + number) * 512
    u32(bounds[number], ...items.map((item) => textStart + item.end * 2)).copy(word, last)
    kinds.forEach((kind, index) => kind.copy(word, last + 352 + index * 24))
    items.forEach((item, index) => {
      word[last + (items.length + 1) * 4 + index * 13] = item.kind ? 176 + item.kind * 12 : 0
    })
    word[last + 511] = items.length
  })
  const plc = Buffer.concat([u32(0, text.length / 2), u16(0), u32(textStart), u16(0)])
  const clx = Buffer.concat([Buffer.from([0x02]), u32(plc.length), plc])
  const properties = u32(textStart, textStart + text.length, page)
  const rows = u32(...bounds, ...pages.map((_, number) => page + 1 + number))
  // How many fonts, then each with its length, 39 bytes of what it is like and its name.
  const fonts = Buffer.concat([
    u16(texts.fonts?.length ?? 0, 0),
    ...(texts.fonts ?? []).map((name) =>
      Buffer.concat([Buffer.from([39 + name.length * 2 + 2]), Buffer.alloc(39), utf16(`${name}\0`)]),
    ),
  ])
  word.writeUInt32LE(clx.length, 154 + 12 * 8)
  word.writeUInt32LE(properties.length, 154 + 12 * 8 + 4)
  word.writeUInt32LE(clx.length + properties.length, 154 + 13 * 8)
  word.writeUInt32LE(rows.length, 154 + 13 * 8 + 4)
  word.writeUInt32LE(clx.length + properties.length + rows.length, 154 + 15 * 8)
  word.writeUInt32LE(fonts.length, 154 + 15 * 8 + 4)
  word.writeUInt32LE(0, 154 + 33 * 8)
  word.writeUInt32LE(clx.length, 154 + 33 * 8 + 4)
  return compound({
    "/WordDocument": word,
    "/0Table": Buffer.concat([clx, properties, rows, fonts]),
    "/Data": elsewhere,
  })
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

/**
 * A PDF of these parts with tables of where each stands: those of a second list come after the end of the first, as in
 * one that was changed later. The table is some bytes off about one that is `wrong`.
 */
function listedPdf(lists: readonly (readonly string[])[], wrong?: number) {
  let [file, id, before] = ["%PDF-1.4\n", 1, ""]
  for (const parts of lists) {
    const first = id
    const places = parts.map((part) => {
      const place = file.length + (id === wrong ? 7 : 0)
      file += `${id++} 0 obj ${part} endobj\n`
      return `${String(place).padStart(10, "0")} 00000 n \n`
    })
    const table = file.length
    file += `xref\n${first} ${parts.length}\n${places.join("")}trailer << /Size ${id} /Root 1 0 R${before} >>\nstartxref\n${table}\n%%EOF\n`
    before = ` /Prev ${table}`
  }
  return Buffer.from(file)
}
