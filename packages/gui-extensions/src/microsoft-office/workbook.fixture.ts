import { crc32 } from "node:zlib"
import { initWasm } from "@betteroffice/xlsx"
import { openBook } from "./sheet-formats"

type Sheet = {
  readonly name: string
  readonly state?: "hidden" | "veryHidden"
  /** What stands before the rows, such as frozen panes and the widths of columns. */
  readonly head?: string
  readonly rows?: string
}

/** A number format of Excel's by its number alone, or one a file has under a number. */
type Format = { readonly number: number; readonly code?: string }

const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"

const links = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"

const kinds = "application/vnd.openxmlformats-officedocument.spreadsheetml"

/** An open workbook of `workbookBytes`. */
export async function openFixture(...input: Parameters<typeof workbookBytes>) {
  // The tests' window fetches no file.
  const engine = new URL("./generated/xlsx_wasm_bg.wasm", import.meta.resolve("@betteroffice/xlsx"))

  await initWasm(await Bun.file(engine).arrayBuffer())

  return openBook(workbookBytes(...input))
}

/**
 * An Excel workbook. A cell of style 1 is a date as 2026-07-01, and one of style 2 the same in the middle; one of
 * style 3 a number as 1,234명, and one of style 4 the same on the left; and one of style 5 is on the right. Styles 6 and
 * on are of the formats given.
 */
export function workbookBytes(sheets: readonly Sheet[], formats: readonly Format[] = [], date1904 = false) {
  const file = (index: number) => `worksheets/sheet${index + 1}.xml`

  return archive({
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${kinds}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${kinds}.styles+xml"/>${sheets.map((_, index) => `<Override PartName="/xl/${file(index)}" ContentType="${kinds}.worksheet+xml"/>`).join("")}</Types>`,
    "_rels/.rels": relationships([["officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${links}">${date1904 ? '<workbookPr date1904="1"/>' : ""}<sheets>${sheets.map((sheet, index) => `<sheet name="${sheet.name}" sheetId="${index + 1}" state="${sheet.state ?? "visible"}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": relationships([
      ...sheets.map((_, index) => ["worksheet", file(index)] as const),
      ["styles", "styles.xml"],
    ]),
    "xl/styles.xml": `<styleSheet xmlns="${main}"><numFmts><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="#,##0&quot;명&quot;"/>${formats.flatMap((format) => (format.code ? `<numFmt numFmtId="${format.number}" formatCode="${format.code.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;")}"/>` : [])).join("")}</numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs><xf/><xf numFmtId="164" applyNumberFormat="1"/><xf numFmtId="164" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="center"/></xf><xf numFmtId="165" applyNumberFormat="1"/><xf numFmtId="165" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="left"/></xf><xf applyAlignment="1"><alignment horizontal="right"/></xf>${formats.map((format) => `<xf numFmtId="${format.number}" applyNumberFormat="1"/>`).join("")}</cellXfs></styleSheet>`,
    ...Object.fromEntries(
      sheets.map((sheet, index) => [
        `xl/${file(index)}`,
        `<worksheet xmlns="${main}">${sheet.head ?? ""}<sheetData>${sheet.rows ?? ""}</sheetData></worksheet>`,
      ]),
    ),
  })
}

function relationships(targets: readonly (readonly [type: string, target: string])[]) {
  return `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${targets.map(([type, target], index) => `<Relationship Id="rId${index + 1}" Type="${links}/${type}" Target="${target}"/>`).join("")}</Relationships>`
}

/** A ZIP archive of parts as they are, not packed. */
function archive(parts: Readonly<Record<string, string>>) {
  const files = Object.entries(parts).map(([name, content]) => {
    const [letters, data] = [Buffer.from(name), Buffer.from(content)]
    const facts = Buffer.alloc(26)

    // The same in both places: a version, then the check, the sizes and the length of the name.
    facts.writeUInt16LE(20, 0)
    facts.writeUInt32LE(crc32(data), 10)
    facts.writeUInt32LE(data.length, 14)
    facts.writeUInt32LE(data.length, 18)
    facts.writeUInt16LE(letters.length, 22)

    return { letters, facts, part: Buffer.concat([Buffer.from("PK\x03\x04"), facts, letters, data]) }
  })

  const listed = files.map(({ letters, facts }, index) => {
    const tail = Buffer.alloc(14)

    tail.writeUInt32LE(
      files.slice(0, index).reduce((total, file) => total + file.part.length, 0),
      10,
    )

    return Buffer.concat([Buffer.from("PK\x01\x02\x14\x00"), facts, tail, letters])
  })

  const [body, list, end] = [Buffer.concat(files.map((file) => file.part)), Buffer.concat(listed), Buffer.alloc(22)]

  end.write("PK\x05\x06", "latin1")
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(body.length, 16)

  return new Uint8Array(Buffer.concat([body, list, end]))
}
