export * as ShellText from "./text.js"

import { isUtf8 } from "node:buffer"

// Below this no byte can be the second half of a Korean character or part of a UTF-8 one, so text can be cut after it.
const SAFE = 0x41
const HELD_LIMIT = 64 * 1024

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
  return {
    push: (chunk) => {
      const bytes = held.length ? Buffer.concat([held, chunk]) : chunk
      const cut = bytes.length > HELD_LIMIT ? bytes.length : boundary(bytes)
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

function convert(bytes: Uint8Array) {
  if (isUtf8(bytes)) return bytes
  // Programs in one command may differ, so each line is read by itself.
  const lines: Uint8Array[] = []
  for (let start = 0; start < bytes.length; ) {
    const newline = bytes.indexOf(10, start)
    const end = newline === -1 ? bytes.length : newline + 1
    lines.push(line(bytes.subarray(start, end)))
    start = end
  }
  return Buffer.concat(lines)
}

function line(bytes: Uint8Array) {
  if (isUtf8(bytes)) return bytes
  // UTF-8 with a few bytes lost, as when PowerShell passes a UTF-8 file through, is still better read as UTF-8.
  const text = utf8.decode(bytes)
  const lost = text.match(/\uFFFD/g)?.length ?? 0
  const read = text.match(/[^\x00-\x7F\uFFFD]/g)?.length ?? 0
  if (read > lost) return bytes
  try {
    return encoder.encode(korean.decode(bytes))
  } catch {
    return bytes
  }
}
