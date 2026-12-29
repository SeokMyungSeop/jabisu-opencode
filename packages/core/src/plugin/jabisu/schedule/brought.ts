export * as ScheduleBrought from "./brought.js"

import { readdirSync, readFileSync, statSync } from "fs"
import path from "path"
import { JabisuSafety } from "../safety.js"

// What comes into the 작업실 when a folder is copied or an archive unpacked is named by neither. One file among them may
// tell the AI or a program what to do from then on: the engine starts what an opencode.json names.

/** More than these are not gone through, and may be anything. */
const LIMIT = { names: 5_000, bytes: 256 * 1024 * 1024 }

/** A name such as `GIT~1`, by which Windows finds a file that has a longer one, or with what no name may have. */
const HIDES = /^[^.]{1,7}~\d{1,6}(?:\.[^.]{0,3})?[. ]*$|[\0-\x1f]/

const steers = (name: string) =>
  JabisuSafety.steers(name) || name.split(/[\\/]/).some((part) => /^\.git(?:[. ]*$|:)/i.test(part) || HIDES.test(part))

/** Whether one of the files or folders, each a whole path that may have wildcards, has such a file in it. */
export const copied = (files: readonly string[]) => files.some((file) => names(file)?.some(steers) ?? true)

/** Whether an archive has such a file in it; one that cannot be read may. */
export const unpacked = (files: readonly string[]) => files.some((file) => entries(file)?.some(steers) ?? true)

function names(file: string): string[] | undefined {
  const found: string[] = []
  const walk = (directory: string, under: string): boolean => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const name = path.join(under, entry.name)
      // What a folder joined to another holds is copied with it, and is not gone through.
      if (found.push(name) > LIMIT.names || entry.isSymbolicLink()) return false
      if (entry.isDirectory() && !walk(path.join(directory, entry.name), name)) return false
    }
    return true
  }
  try {
    if (!/[*?[]/.test(file)) {
      const name = path.basename(file)
      found.push(name)
      return !statSync(file).isDirectory() || walk(file, name) ? found : undefined
    }
    const [directory, pattern] = [path.dirname(file), path.basename(file)]
    if (/[*?[]/.test(directory) || pattern.includes("[")) return undefined
    const fits = new RegExp(
      `^${pattern
        .replace(/[.+^${}()|\\\]]/g, "\\$&")
        .replaceAll("*", ".*")
        .replaceAll("?", ".")}$`,
      "i",
    )
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!fits.test(entry.name)) continue
      found.push(entry.name)
      if (entry.isSymbolicLink()) return undefined
      if (entry.isDirectory() && !walk(path.join(directory, entry.name), entry.name)) return undefined
    }
    return found
  } catch {
    return undefined
  }
}

/** The names in a ZIP archive, by the list at its end. */
function entries(file: string): string[] | undefined {
  try {
    if (statSync(file).size > LIMIT.bytes) return undefined
    const bytes = readFileSync(file)
    const mark = Buffer.from([0x50, 0x4b, 5, 6])
    const end = bytes.lastIndexOf(mark)
    // One with two such ends, or with more after it than it says, is read by the one and unpacked by the other.
    if (end < 0 || bytes.indexOf(mark) !== end || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length)
      return undefined
    const [count, start] = [bytes.readUInt16LE(end + 10), bytes.readUInt32LE(end + 16)]
    // One larger than these numbers can say, or in more than one file, has its list elsewhere.
    if (count === 0xffff || start === 0xffffffff || bytes.readUInt32LE(end + 4) !== 0) return undefined
    const found: string[] = []
    let at = start
    for (let index = 0; index < count; index++) {
      if (bytes.readUInt32LE(at) !== 0x02014b50) return undefined
      const [name, extra, comment] = [28, 30, 32].map((offset) => bytes.readUInt16LE(at + offset)) as [
        number,
        number,
        number,
      ]
      found.push(bytes.toString("latin1", at + 46, at + 46 + name))
      at += 46 + name + extra + comment
    }
    return found
  } catch {
    return undefined
  }
}
