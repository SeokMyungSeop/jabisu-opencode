export * as ShellText from "./text.js"

import { isUtf8 } from "node:buffer"

// Below this no byte can be the second half of a Korean character or part of a UTF-8 one, so text can be cut after it.
const SAFE = 0x41
const HELD_LIMIT = 8 * 1024

const utf8 = new TextDecoder()
const korean = new TextDecoder("euc-kr", { fatal: true })
const encoder = new TextEncoder()

export interface Reader {
  /** The part of what has arrived that can be read now. */
  readonly push: (chunk: Uint8Array) => Uint8Array
  /** What was still waiting for the rest of a character. */
  readonly end: () => Uint8Array
}

/**
 * Turns what a command prints into UTF-8 as it arrives.
 *
 * On a Korean Windows PC, PowerShell, cmd and most older programs print in code page 949, so every Hangul file name
 * reached the model broken. The command is left alone: telling the console to use UTF-8 instead makes older batch files
 * miss files with Hangul names, and makes `Get-Content` misread UTF-8 files it now happens to pass through.
 */
export function reader(enabled = isKoreanWindows()): Reader {
  const nothing = new Uint8Array(0)
  if (!enabled) return { push: (chunk) => chunk, end: () => nothing }
  let held: Uint8Array = nothing
  // What the last line that could only be one of them was, for the next that could be either.
  let last: Encoding | undefined
  const convert = (bytes: Uint8Array) => {
    if (!bytes.some((byte) => byte >= 0x80)) return bytes
    const lines = split(bytes).map((line) => ({ line, encoding: encodingOf(line) }))
    // A line that could be either is read as the ones around it, before it if there are any.
    last ??= lines.find((item) => item.encoding)?.encoding
    return Buffer.concat(
      lines.map((item) => {
        if (item.encoding) last = item.encoding
        return decode(item.line, item.encoding ?? last ?? guess(item.line))
      }),
    )
  }
  return {
    push: (chunk) => {
      const bytes = held.length ? Buffer.concat([held, chunk]) : chunk
      const start = boundary(bytes)
      const cut = bytes.length - start > HELD_LIMIT ? whole(bytes, start) : start
      held = bytes.slice(cut)
      return convert(bytes.subarray(0, cut))
    },
    end: () => {
      const rest = convert(held)
      held = nothing
      return rest
    },
  }
}

/** The same for output that has all arrived. */
export function read(bytes: Uint8Array) {
  const whole = reader()
  return Buffer.concat([whole.push(bytes), whole.end()]).toString("utf8")
}

function isKoreanWindows() {
  return process.platform === "win32" && Intl.DateTimeFormat().resolvedOptions().locale.startsWith("ko")
}

/** Where the last run holding a Hangul character starts, or the end when the text ends in plain ASCII. */
function boundary(bytes: Uint8Array) {
  let index = bytes.length
  let open = false
  while (index > 0 && bytes[index - 1]! >= SAFE) {
    index--
    if (bytes[index]! >= 0x80) open = true
  }
  return open ? index : bytes.length
}

/** Where text too long to hold back can be cut without parting a character. */
function whole(bytes: Uint8Array, start: number) {
  const cuts = [0, 1, 2, 3].map((back) => bytes.length - back)
  return (
    cuts.find((cut) => isUtf8(bytes.subarray(start, cut))) ??
    cuts.find((cut) => readKorean(bytes.subarray(start, cut)) !== undefined) ??
    bytes.length
  )
}

type Encoding = "utf8" | "korean" | "lossy" | "mixed"

function split(bytes: Uint8Array) {
  const lines: Uint8Array[] = []
  for (let start = 0; start < bytes.length; ) {
    const newline = bytes.indexOf(10, start)
    const end = newline === -1 ? bytes.length : newline + 1
    lines.push(bytes.subarray(start, end))
    start = end
  }
  return lines
}

function readKorean(bytes: Uint8Array) {
  try {
    return korean.decode(bytes)
  } catch {
    return undefined
  }
}

/** What a line is written in, or nothing when it is plain or could be either. */
function encodingOf(line: Uint8Array): Encoding | undefined {
  if (!line.some((byte) => byte >= 0x80)) return undefined
  if (isUtf8(line)) {
    // Hangul is three bytes in UTF-8 and two in the code page. Names such as "홈", "표" and "치환" are two-byte
    // characters of other alphabets when read as UTF-8: "Ȩ", "ǥ" and "ġȯ".
    const text = utf8.decode(line)
    return couldBeHangul(text) && !/[a-z][à-öø-ÿİıšžźż]|[à-öø-ÿİıšžźż][a-z]/.test(text) ? undefined : "utf8"
  }
  // UTF-8 with a few bytes lost, as when PowerShell passes a UTF-8 file through, is still better read as UTF-8.
  const text = utf8.decode(line)
  if ((text.match(/[가-힣]/g)?.length ?? 0) > (text.match(/\uFFFD/g)?.length ?? 0)) return "lossy"
  return readKorean(line) === undefined ? "mixed" : "korean"
}

/**
 * Whether every character that is not plain would be a common Hangul syllable in the code page. Those have a first byte
 * up to 0xC8 and a second from 0xA1, which leaves out Greek, Cyrillic, capitals such as "É" and most other letters.
 */
const couldBeHangul = (text: string) =>
  Array.from(text).every((letter) => {
    const code = letter.codePointAt(0)!
    return code < 0x80 || (code < 0x240 && (code & 0x3f) > 0x20)
  })

/** For a line that could be either, with nothing around it to tell: "3 · 4", "25°", "100 m²" and "£10", or "홈.txt". */
function guess(line: Uint8Array): Encoding {
  return /^(?:[\x00-\x7F]|(?<![^\x00-\x7F])(?:[¡-¿]|(?<=[\d ])÷(?=[\d ]|$))(?![^\x00-\x7F]))*$/.test(utf8.decode(line))
    ? "utf8"
    : "korean"
}

function decode(line: Uint8Array, encoding: Encoding): Uint8Array {
  if (encoding === "utf8") return line
  const text = encoding === "lossy" ? undefined : readKorean(line)
  if (text !== undefined) return encoder.encode(text)
  if (encoding === "korean") return line
  // A tool's own words and a file's may differ in one line, as in `findstr`'s "보고서.txt:내용", so each part between
  // plain letters is read by itself.
  const parts: Uint8Array[] = []
  for (let start = 0; start < line.length; ) {
    const plain = line[start]! < 0x80
    let end = start + 1
    while (end < line.length && line[end]! < 0x80 === plain) end++
    const part = line.subarray(start, end)
    const read = plain || isUtf8(part) ? undefined : readKorean(part)
    // In a line that is mostly UTF-8, a part is a word of the other kind only when all of it reads as one.
    if (encoding === "lossy" && (!/^[가-힣]{2,}$/.test(read ?? "") || /[가-힣]/.test(utf8.decode(part)))) {
      parts.push(part)
      start = end
      continue
    }
    parts.push(read === undefined ? part : encoder.encode(read))
    start = end
  }
  return Buffer.concat(parts)
}
