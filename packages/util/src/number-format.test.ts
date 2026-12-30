import { describe, expect, test } from "bun:test"
import { SSF } from "xlsx"
import { NumberFormat } from "./number-format.js"

/** 2026-07-01, a Wednesday, and 14:24 on it. */
const day = 46204
const time = 46204.6

describe("NumberFormat.write", () => {
  test.each([
    // Days of the week in Korean, which SheetJS leaves as the letters they are asked for with.
    ["yyyy-mm-dd(aaa)", day, "2026-07-01(수)"],
    ["yyyy-mm-dd (AAA)", day, "2026-07-01 (수)"],
    ["aaaa", day, "수요일"],
    ["aaa요일", day, "수요일"],
    ['m"월" d"일" aaaa', day, "7월 1일 수요일"],
    ["aaa", day - 3, "일"],
    // Letters outside of quotes, as a program that writes a workbook leaves them.
    ["yyyy. m. d.", day, "2026. 7. 1."],
    ["yyyy.mm.dd", day, "2026.07.01"],
    ["yy.m.d.", day, "26.7.1."],
    ["YYYY.MM.DD", day, "2026.07.01"],
    ["m. d.(aaa)", day, "7. 1.(수)"],
    ["yyyy년 m월 d일", day, "2026년 7월 1일"],
    ["yyyy년 m월 d일(aaa) h시 mm분", time, "2026년 7월 1일(수) 14시 24분"],
    ["yyyy.mm.dd hh:mm:ss.0", time, "2026.07.01 14:24:00.0"],
    ["yyyy-mm-ddThh:mm", time, "2026-07-01T14:24"],
    ["[h]시간 mm분", 1.6, "38시간 24분"],
    ["#,##0원", 1234567, "1,234,567원"],
    ["#,##0원", -1234, "-1,234원"],
    ["0건", 12, "12건"],
    ["0.0℃", 36.52, "36.5℃"],
    ["약 0.0%", 0.123, "약 12.3%"],
    ["제0호", 12, "제12호"],
    ["#,##0,천원", 1234567, "1,235천원"],
    ["₩#,##0", 1234, "₩1,234"],
    ["▲#,##0;▼#,##0;-", -1234, "▼1,234"],
    ["▲#,##0;▼#,##0;-", 0, "-"],
    ["#,##0;[Red]△#,##0", -1234, "△1,234"],
    ["[=1]남;[=2]여;General", 2, "여"],
    ["#,##0 EA", 12, "12 EA"],
    ["0.0kg", -5.5, "-5.5kg"],
    ['General"원"', 1234.5, "1234.5원"],
    ["G/표준", 1234.5, "1234.5"],
    // What names a language names it for the days, the months and the halves of a day.
    ["[$-412]ddd", day, "수"],
    ["[$-412]dddd", day, "수요일"],
    ["[$-ko-KR]yyyy-mm-dd(ddd)", day, "2026-07-01(수)"],
    ["[$-ko-KR]aaaa", day, "수요일"],
    ["[$-1010412]mmm d", day, "7월 1"],
    ["[$-412]mmmm", day, "7월"],
    ["[$-412]AM/PM h:mm", time, "오후 2:24"],
    ["[$-412]AM/PM h:mm;@", time - 0.5, "오전 2:24"],
    ["[$-F800]dddd\\,\\ mmmm\\ dd\\,\\ yyyy", day, "2026년 7월 1일 수요일"],
    ["[$-x-sysdate]dddd\\,\\ mmmm\\ dd\\,\\ yyyy", day, "2026년 7월 1일 수요일"],
    ["[$-F400]h:mm:ss\\ AM/PM", time, "오후 2:24:00"],
    ["[$-409]yyyy-mm-dd(aaa)", day, "2026-07-01(Wed)"],
    ["[$-412]#,##0", 1234, "1,234"],
    ["[DBNum4][$-412]General", 1234, "1234"],
    // The dates that Excel writes as the PC does.
    ["m/d/yy", day, "2026-07-01"],
    ["m/d/yy h:mm", time, "2026-07-01 14:24"],
    // A unit with a letter that asks for a part of a date, which Excel does not take. SheetJS wrote 80 for 8.
    ["0h", 8, "8"],
    ["#,##0cm", 180, "180"],
    ["#,##0m;-#,##0m", -1234567, "-1234567"],
    ["0.0;[Red]-0.0m", 5.25, "5.25"],
    ["USD #,##0", 12, "12"],
    // A date with places for digits where its time should be, which a program that writes a workbook may leave.
    ["yyyy-mm-dd 00:00", time, "2026-07-01 14:24"],
    ["yyyy.mm.dd 00:00:00", day, "2026-07-01 0:00"],
  ] as const)("writes %s of %d as Excel does", (code, value, text) => {
    expect(NumberFormat.write(code, value)).toBe(text)
    expect(NumberFormat.misread(code)).toBe(true)
  })

  test.each([
    ["ddd", day, "Wed"],
    ["yyyy-mm-dd(ddd)", day, "2026-07-01(Wed)"],
    ["[$-409]d-mmm-yy;@", day, "1-Jul-26"],
    ["AM/PM h:mm", time, "PM 2:24"],
    ["h:mm AM/PM", time, "2:24 PM"],
    ['yyyy"년" m"월" d"일";@', day, "2026년 7월 1일"],
    ["yyyy\\.\\ m\\.\\ d\\.", day, "2026. 7. 1."],
    ["mm:ss.0", 0.01234, "17:46.2"],
    ["[h]:mm:ss.00", 1.6, "38:24:00.00"],
    ["#,##0;h:mm", 1234, "1,234"],
    ['0"h"', 8, "8h"],
    ["[h]:mm:ss", 1.6, "38:24:00"],
    ["#,##0;[Red]-#,##0", -1234, "-1,234"],
    ["[Blue]#,##0.00_);[Red]\\(#,##0.00\\)", -1234.5, "(1,234.50)"],
    ["[<=9999999]###-####;(0##) ###-####", 212345678, "(021) 234-5678"],
    ["000-0000-0000", 1012345678, "010-1234-5678"],
    ['_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-', 0, " - "],
    ['_-"₩"* #,##0_-;\\-"₩"* #,##0_-;_-"₩"* "-"_-;_-@_-', 1234, " ₩1,234 "],
    ["[$₩-412]#,##0", 1234, "₩1,234"],
    ["# ?/?", 1.5, "1 1/2"],
    ["0.00E+00", 12345, "1.23E+04"],
    ["0.0%", 0.352, "35.2%"],
    ['"PM10 "0', 35, "PM10 35"],
    ["General", 12.5, "12.5"],
    ["@", 12, "12"],
    [";;;", 12, ""],
  ] as const)("leaves %s to SheetJS, which writes it right", (code, value, text) => {
    expect(NumberFormat.misread(code)).toBe(false)
    expect(NumberFormat.write(code, value)).toBe(text)
    expect(SSF.format(code, value)).toBe(text)
  })

  test("tells nothing where a format would hide the number that is there", () => {
    // 20260701 typed into a cell for dates, where Excel shows ########.
    expect(NumberFormat.write("yyyy-mm-dd", 20260701)).toBeUndefined()
    expect(NumberFormat.write("yyyy.mm.dd", -1)).toBeUndefined()
    // A word alone, and what Excel would not take.
    expect(NumberFormat.write("숫자", 12)).toBeUndefined()
    expect(NumberFormat.write('0"건', 12)).toBeUndefined()
  })

  test("writes a text, and a date counted from 1904", () => {
    expect(NumberFormat.write("@님", "홍길동")).toBe("홍길동님")
    expect(NumberFormat.write("yyyy.mm.dd", "미정")).toBe("미정")
    expect(NumberFormat.write("yyyy.mm.dd(aaa)", day - 1462, true)).toBe("2026.07.01(수)")
  })
})

describe("NumberFormat.numbered", () => {
  const styles = (formats: string, ids: readonly number[], prefix = "") =>
    `<${prefix}styleSheet xmlns="x">${formats}<${prefix}cellXfs>${ids.map((id) => `<${prefix}xf numFmtId="${id}" fontId="0"/>`).join("")}</${prefix}cellXfs></${prefix}styleSheet>`

  test("gives what Excel in Korean has ready, or a file under such a number, a number of its own", () => {
    const amounts = `_-* #,##0_-;\\-* #,##0_-;_-* &quot;-&quot;_-;_-@_-`
    const formats = `<numFmt numFmtId="41" formatCode="${amounts}"/><numFmt numFmtId="176" formatCode="0.0"/>`
    const result = NumberFormat.numbered(styles(`<numFmts count="2">${formats}</numFmts>`, [0, 3, 41, 176, 31, 41, 14]))

    expect(result.styles).toBe(
      styles(
        `<numFmts>${formats}<numFmt numFmtId="177" formatCode="${amounts}"/><numFmt numFmtId="178" formatCode='yyyy"년" mm"월" dd"일"'/><numFmt numFmtId="179" formatCode='yyyy-mm-dd'/></numFmts>`,
        [0, 3, 177, 176, 178, 177, 179],
      ),
    )
    expect(result.codes).toEqual([
      `_-* #,##0_-;\\-* #,##0_-;_-* "-"_-;_-@_-`,
      "0.0",
      'yyyy"년" mm"월" dd"일"',
      "yyyy-mm-dd",
    ])
  })

  test("writes the list where there is none, and leaves what needs none as it is", () => {
    const list = (prefix: string) =>
      `<${prefix}numFmts><${prefix}numFmt numFmtId="165" formatCode='yyyy-mm-dd'/></${prefix}numFmts>`

    expect(NumberFormat.numbered(styles("", [14])).styles).toBe(styles(list(""), [165]))
    expect(NumberFormat.numbered(styles('<x:numFmts count="0"/>', [14], "x:")).styles).toBe(
      styles(list("x:"), [165], "x:"),
    )

    const plain = styles('<numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts>', [0, 9, 164])

    expect(NumberFormat.numbered(plain)).toEqual({ styles: plain, codes: ["0.0%"] })
  })
})
