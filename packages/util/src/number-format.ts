export * as NumberFormat from "./number-format.js"

import { SSF } from "xlsx"

// What a workbook's cell shows of its number, as Excel on a Korean PC does. SheetJS writes it, but gives up a format with
// a letter outside of quotes that it does not know, and has no Korean names of days. So it gets the format in terms it
// knows, and the names it writes in English are put into Korean after it. The read tool and the app's preview share
// this, so that a model and a person see the same.

/** A cell's number or text as its format writes it; undefined where that tells less than the number itself. */
export function write(code: string, value: number | string, date1904 = false): string | undefined {
  const known = parse(code)
  try {
    const text: string = SSF.format(known.code, value, { date1904 })
    // Excel fills a cell with # when its number is too large for a date.
    if (!text && known.dated && typeof value === "number" && (value < 0 || value > LAST_DAY)) return undefined
    return text.replace(NAMED, (_, name: string) => NAMES[name])
  } catch {
    return undefined
  }
}

/** Whether SheetJS alone writes a format otherwise than Excel. */
export const misread = (code: string) => parse(code).code !== code

/**
 * A workbook's list of styles with every format under a number of its own, and the codes of those in use. For the
 * formats Excel has ready a file gives only their numbers, which SheetJS takes for American ones. The preview's engine
 * takes no code for such a number even where a file gives one, as Excel does for 41, amounts with commas.
 */
export function numbered(styles: string) {
  const list = /<(\w+:)?numFmts(?:\s[^<>]*)?(?:\/>|>([^]*?)<\/(?:\w+:)?numFmts>)/.exec(styles)
  const codes = new Map(
    (list?.[2]?.match(/<(?:\w+:)?numFmt\s(?:"[^"]*"|'[^']*'|[^"'>])*>/g) ?? []).flatMap((tag) => {
      const code = /\sformatCode=("[^"]*"|'[^']*')/.exec(tag)?.[1]
      return code ? [[Number(/\snumFmtId=["'](\d+)/.exec(tag)?.[1]), code] as const] : []
    }),
  )
  const used = new Set<string>()
  const moved = new Map<number, { readonly number: number; readonly code: string }>()
  const first = Math.max(FIRST_CUSTOM, ...[...codes.keys()].filter(Number.isInteger)) + 1
  const text = styles.replace(/<(?:\w+:)?xf\s[^<>]*>/g, (tag) =>
    tag.replace(/(\snumFmtId=["'])(\d+)/, (all: string, before: string, digits: string) => {
      const number = Number(digits)
      const code = codes.get(number) ?? (READY[number] && `'${READY[number]}'`)
      if (!code || number === 0) return all
      used.add(code.slice(1, -1).replace(/&(quot|amp|lt|gt|apos);/g, (_, name: string) => ENTITIES[name]))
      if (number >= FIRST_CUSTOM) return all
      const place = moved.get(number) ?? { number: first + moved.size, code }
      moved.set(number, place)
      return `${before}${place.number}`
    }),
  )
  if (!moved.size) return { styles, codes: [...used] }
  const prefix = /<(\w+:)?styleSheet[\s>]/.exec(styles)?.[1] ?? ""
  const added = [...moved.values()].map(
    (format) => `<${prefix}numFmt numFmtId="${format.number}" formatCode=${format.code}/>`,
  )
  const whole = `<${prefix}numFmts>${list?.[2] ?? ""}${added.join("")}</${prefix}numFmts>`
  return {
    styles: list
      ? text.replace(list[0], () => whole)
      : text.replace(/<(?:\w+:)?styleSheet(?:\s[^<>]*)?>/, (tag) => `${tag}${whole}`),
    codes: [...used],
  }
}

/** Gives SheetJS the same for an old workbook, which it reads with what it has at the time. */
export function load() {
  for (const [number, code] of Object.entries(READY)) SSF.load(code, Number(number))
}

/** The number a file's own formats start from. Those below are Excel's. */
const FIRST_CUSTOM = 164
const ENTITIES: Readonly<Record<string, string>> = { quot: '"', amp: "&", lt: "<", gt: ">", apos: "'" }

const DATE = "yyyy-mm-dd"
const DATE_TIME = "yyyy-mm-dd h:mm"
const HANJA_DATE = 'yyyy"年" mm"月" dd"日"'
/**
 * What Excel in Korean has ready, by ECMA-376 18.8.30, and its amounts with commas. Those with a currency are left out:
 * which one they show depends on the PC.
 */
const READY: Readonly<Record<number, string>> = {
  14: DATE,
  22: DATE_TIME,
  27: HANJA_DATE,
  28: "mm-dd",
  29: "mm-dd",
  30: "mm-dd-yy",
  31: 'yyyy"년" mm"월" dd"일"',
  32: 'h"시" mm"분"',
  33: 'h"시" mm"분" ss"초"',
  34: DATE,
  35: DATE,
  36: HANJA_DATE,
  41: '_(* #,##0_);_(* (#,##0);_(* "-"_);_(@_)',
  43: '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
  50: HANJA_DATE,
  51: "mm-dd",
  52: DATE,
  53: DATE,
  54: "mm-dd",
  55: DATE,
  56: DATE,
  57: HANJA_DATE,
  58: "mm-dd",
}

/** The codes that stand for 14 and 22, which Excel writes as the PC writes its dates. */
const LOCAL: Readonly<Record<string, string>> = { "m/d/yy": DATE, "m/d/yy h:mm": DATE_TIME }

/** The last day Excel knows, 9999-12-31. */
const LAST_DAY = 2_958_465

type Known = { readonly code: string; readonly dated: boolean }

const parsed = new Map<string, Known>()

function parse(code: string) {
  const found = parsed.get(code)
  if (found) return found
  // A workbook has a few hundred at the most, unless it is damaged.
  if (parsed.size >= 1_000) parsed.clear()
  const known = translate(code)
  parsed.set(code, known)
  return known
}

const TOKEN =
  /"[^"]*"?|\\[^]?|[_*][^]|\[[^\]]*\]?|general|g\/표준|am\/pm|a\/p|上午\/下午|(?<=s\]?)\.0+|e[+-]|y+|m+|d+|h+|s+|a+|[^]/giu
const DATE_PART = /^(?:y+|m+|d+|h+|s+|a{3,}|\[(?:h+|m+|s+)\])$/i
/** The signs SheetJS knows, and the letters it takes as they stand. */
const KNOWN = new Set("\"\\_*[@0123456789#?.,% $-+/():!^&'~{}<>=€acfijklopqrtuvwxzPA")
const isUnknown = (token: string) => [...token].length === 1 && !KNOWN.has(token)
/** A mark that only says which language a format is in. Where that is no date, SheetJS writes a dollar sign for it. */
const LANGUAGE = /^\[\$-[^\]]*\]$/
const quote = (letter: string) => `"${letter}"`

function translate(code: string): Known {
  if (LOCAL[code]) return { code: LOCAL[code], dated: true }
  const sections: string[][] = [[]]
  for (const token of code.match(TOKEN) ?? [])
    if (token === ";") sections.push([])
    else sections[sections.length - 1].push(token)
  const dates = sections.map((tokens) => tokens.some((token) => DATE_PART.test(token)))
  // Excel takes no format with parts of a date and places for digits together, as in 0cm or USD #,##0, and SheetJS would
  // write a part of a date beside the number, as if it were more digits. One with a year, as in yyyy-mm-dd 00:00, was
  // meant for a date all the same.
  const mixed = sections.filter((tokens, index) => dates[index] && tokens.some((token) => /^[0#?]$/.test(token)))
  if (mixed.some((tokens) => tokens.some((token) => /^y{2,}$/i.test(token)))) return { code: DATE_TIME, dated: true }
  if (mixed.length) return { code: "General", dated: false }
  // With no place for the number a word alone, such as 숫자, would hide it, and was likely not meant to.
  if (sections.length === 1 && !dates[0] && !/[#0?@]|general|g\/표준|\[[<=>]/i.test(code)) return { code, dated: false }
  const written = sections.map((tokens, index) => (dates[index] ? dateSection(tokens) : numberSection(tokens)))
  // SheetJS drops what follows this word at the start of a format.
  const known = written.length === 1 && /^General./s.test(written[0]) ? `""${written[0]}` : written.join(";")
  return { code: known, dated: dates.includes(true) }
}

function numberSection(tokens: readonly string[]) {
  return tokens
    .map((token) => {
      if (LANGUAGE.test(token)) return ""
      // Excel in Korean calls it by the second name on the screen.
      if (/^(?:general|g\/표준)$/i.test(token)) return "General"
      // E is a sign only as in 0.00E+00. SheetJS takes any other for a year, as in EA.
      return isUnknown(token) || token === "e+" || token === "e-" ? quote(token) : token
    })
    .join("")
}

function dateSection(tokens: readonly string[]) {
  const language = tokens.map(languageOf).find((name) => name !== undefined)
  if (language === "long date") return `yyyy"년" m"월" d"일 ${MARK}"dddd`
  if (language === "long time") return `"${MARK}"AM/PM h:mm:ss`
  return tokens
    .map((token) => {
      // Excel in Korean writes ddd in English and aaa in Korean, unless the format names a language.
      if (/^a{3,}$/i.test(token)) {
        const day = token.length === 3 ? "ddd" : "dddd"
        return language === "other" ? day : named(day)
      }
      if (language === "korean" && /^(?:d{3,}|am\/pm)$/i.test(token)) return named(token)
      if (language === "korean" && /^m{3,}$/i.test(token)) return named("mmmm")
      // A dot is a sign only before the parts of a second, which are one token with it.
      return token === "." || (isUnknown(token) && !/^[ymdhsebg]$/i.test(token)) ? quote(token) : token
    })
    .join("")
}

/** The language that a mark such as [$-412], [$-ko-KR] or [$₩-412] names, or which of Windows' own forms. */
function languageOf(token: string) {
  const name = /^\[\$[^\]-]*-([^\],]+)/.exec(token)?.[1]
  if (name === undefined) return undefined
  if (/^x-sysdate$/i.test(name)) return "long date"
  if (/^x-systime$/i.test(name)) return "long time"
  // Before the language stand the kinds of digits and of calendar.
  const number = /^[\da-f]+$/i.test(name) ? Number.parseInt(name, 16) % 0x10000 : undefined
  if (number === 0) return undefined
  if (number === 0xf800) return "long date"
  if (number === 0xf400) return "long time"
  return number === 0x412 || /^ko\b/i.test(name) ? "korean" : "other"
}

/** Stands before a name that SheetJS writes in English and that is to be Korean. */
const MARK = "\ue000"
const named = (token: string) => `"${MARK}"${token}`

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
const MONTHS = "January February March April May June July August September October November December".split(" ")
const NAMES: Readonly<Record<string, string>> = Object.fromEntries([
  ...DAYS.map((day, index) => [day, `${"일월화수목금토"[index]}요일`]),
  ...DAYS.map((day, index) => [day.slice(0, 3), "일월화수목금토"[index]]),
  ...MONTHS.map((month, index) => [month, `${index + 1}월`]),
  ["AM", "오전"],
  ["PM", "오후"],
])
// The names in full stand before the short ones that they begin with.
const NAMED = new RegExp(`${MARK}(${Object.keys(NAMES).join("|")})`, "g")
