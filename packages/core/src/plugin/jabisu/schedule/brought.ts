export * as ScheduleBrought from "./brought.js"

import { readdirSync, readFileSync, statSync } from "fs"
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "fs/promises"
import path from "path"
import { JabisuSafety } from "../safety.js"
import { ScheduleAlone } from "./alone.js"

// What comes into the 작업실 when a folder is copied or an archive unpacked is named by neither. One file among them may
// tell the AI or a program what to do from then on: the next conversation takes an AGENTS.md for its instructions.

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

/** What a command puts somewhere: a file it writes, or what it copies or unpacks there, when that is known. */
export interface Put {
  readonly how: "write" | "copy" | "unpack"
  readonly to: string
  readonly from?: string
}

/** A pattern no file that steers an AI or a program goes by. */
const PLAIN = /[*?][^*?[\]]*\.(?!md$|json)\w+$/i
const WILD = /[*?[]/

/**
 * Whether a command has put something itself where it then copies or unpacks from, so that what is there now, when it is
 * looked at, is not what it takes.
 */
export const refilled = (files: readonly string[], unpacks: boolean, puts: readonly Put[]) =>
  files.some((file) => puts.some((put) => (unpacks ? replaces(put, file) : fills(put, file))))

const { under } = ScheduleAlone

/** Whether what is put somewhere may take the place of an archive. */
function replaces({ how, to, from }: Put, archive: string) {
  if (under(archive, to)) return true
  if (how === "write" || !under(to, archive)) return false
  const name = path.relative(to, archive)
  if (from === undefined || path.basename(from).includes("[")) return true
  if (how === "copy") return fitting(path.basename(from)).test(name.split(path.sep)[0])
  // An archive has its names in letters of one kind or another, of which only the plain ones are sure.
  const plain = (said: string) => path.normalize(said.replace(/[^\0-\x7f]+/g, "_")).toLowerCase()
  return entries(from)?.some((entry) => plain(entry) === plain(name)) ?? true
}

/** Whether what is put somewhere may be one of the files that are copied from a folder, and one that steers. */
function fills({ how, to, from }: Put, file: string) {
  if (PLAIN.test(path.basename(file))) return false
  const folder = WILD.test(path.basename(file)) ? path.dirname(file) : file
  if (isFile(folder)) return false
  if (how === "write") return under(folder, to) && steers(path.relative(folder, to))
  const clean = from !== undefined && !(how === "unpack" ? unpacked([from]) : copied([from]))
  if (clean && !steers(path.basename(to))) return false
  return under(folder, to) || under(to, folder)
}

const isFile = (file: string) => {
  try {
    return statSync(file).isFile()
  } catch {
    return false
  }
}

/** A name with wildcards as a pattern. */
const fitting = (name: string) =>
  new RegExp(
    `^${name
      .replace(/[.+^${}()|\\\]]/g, "\\$&")
      .replaceAll("*", ".*")
      .replaceAll("?", ".")}$`,
    "i",
  )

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
    const fits = fitting(pattern)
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

// Which files a command brings cannot always be told beforehand, nor that an archive is still the same by the time it is
// unpacked. So the 작업실 is looked through before a command and after it, and what steers an AI or a program and came in
// meanwhile, or was changed, is put aside, unless the person had let the command go on.

/** More names than these are not gone through before a command, which waits for it. */
const FULL = 200_000
/** A file larger than this is not held to be put back. */
const HELD = 1024 * 1024
/** Where what was put aside is, in the folder of what a run keeps. */
export const ASIDE = "aside"

interface Found {
  readonly mark: string
  readonly text?: Buffer
}

/** What steers an AI or a program in a folder, by its path there. */
type There = ReadonlyMap<string, Found>

interface Watch {
  /** What was there before the commands at work began; nothing when there was too much to go through. */
  there?: There
  /** The commands at work, and the conversation of each. */
  readonly working: Map<string, string>
  /** What could not be put aside yet, as when another program holds it open, and what was there in its place. */
  readonly left: Map<string, Found | undefined>
  /** What came in while a command the person let go on was at work beside another, so that either may have brought it. */
  readonly doubted: Set<string>
  /** Set when a command was done while such a one was still at work. */
  mixed?: boolean
  /** What each file that was put aside said, and what was there in its place. */
  readonly gone: Map<string, { readonly said?: string; readonly was?: string }>
  /** One look or clearing at a time. */
  last: Promise<unknown>
}

const watches = new WeakMap<ScheduleAlone.Alone, Watch>()

const next = <A>(watch: Watch, work: () => Promise<A>) => {
  const done = watch.last.then(work)
  watch.last = done.catch(() => undefined)
  return done
}

/** Looks through the 작업실 before a command begins, unless others are at work since an earlier look. */
export async function begin(alone: ScheduleAlone.Alone, call: string, session: string, most = FULL) {
  const watch: Watch = watches.get(alone) ?? {
    ...{ working: new Map(), left: new Map(), doubted: new Set(), gone: new Map(), last: Promise.resolve() },
  }
  watches.set(alone, watch)
  const first = watch.working.size === 0
  // What the person has let in since the last look is heeded while it is looked for.
  if (first) watch.there = undefined
  watch.working.set(call, session)
  await next(watch, () => (first ? note(alone, watch, most) : Promise.resolve()))
}

/** Whether there was too much in the 작업실 to go through, so that what comes in would not be seen. */
export const full = (alone: ScheduleAlone.Alone) => {
  const watch = watches.get(alone)
  return watch !== undefined && watch.working.size > 0 && watch.there === undefined
}

/** The commands at work, and the conversation of each. */
export const working = (alone: ScheduleAlone.Alone): ReadonlyMap<string, string> =>
  watches.get(alone)?.working ?? new Map()

/** Leaves what is in the 작업실 as it is when something the person let go on is done. */
export async function agreed(alone: ScheduleAlone.Alone, call: string) {
  const watch = watches.get(alone)
  if (!watch) return
  watch.working.delete(call)
  if (!watch.working.size && !watch.mixed) return
  await next(watch, async () => {
    watch.mixed = false
    for (const { name } of await came(alone, watch)) if (!watch.left.has(name)) watch.doubted.add(name)
    await note(alone, watch)
  })
}

/** Puts aside what came in by the time a command is done, and says what; `mixed` when the person let another go on. */
export async function done(alone: ScheduleAlone.Alone, call: string, mixed = false): Promise<readonly string[]> {
  const watch = watches.get(alone)
  if (!watch?.working.has(call)) return []
  if (mixed) watch.mixed = true
  // It counts as at work until then, so that what it brought is not heeded meanwhile.
  return next(watch, async () => (mixed ? [] : clear(alone, watch))).finally(() => watch.working.delete(call))
}

/** The same once a run is over, for a command that was cut short or what could not be put aside before. */
export async function over(alone: ScheduleAlone.Alone) {
  const watch = watches.get(alone)
  if (watch && (watch.working.size || watch.left.size)) await next(watch, () => clear(alone, watch))
}

/**
 * What a file of instructions is taken to say while a run is at work: what it said before the commands at work, which may
 * have brought or changed it, and nothing when it was not there. The engine reads it anew while they are still at work,
 * and notices only a moment later that it was put aside.
 */
export function heeded(file: string, said: string) {
  // One of the internet has an address for its path.
  if (!path.isAbsolute(file)) return said
  for (const alone of ScheduleAlone.runs()) {
    const watch = watches.get(alone)
    const name = watch && ScheduleAlone.within(alone, file)
    if (!name) continue
    const gone = watch.gone.get(name)
    // The person may have brought it back since.
    if (gone?.said === said && now(file) !== said) return gone.was
    if (!watch.left.has(name) && (!watch.working.size || !watch.there)) continue
    const was = watch.left.get(name) ?? watch.there?.get(name)
    if (!was?.text) return was ? said : undefined
    return text(was.text)
  }
  return said
}

const text = (bytes: Buffer) => new TextDecoder().decode(bytes)
const now = (file: string) => {
  try {
    return text(readFileSync(file))
  } catch {
    return undefined
  }
}

/** Says what was put aside in a run's folder and what could not be, for the person to read. */
export async function told(folder: string, alone?: ScheduleAlone.Alone) {
  const aside = path.join(folder, ASIDE)
  const names = [...((await look(aside, new Map()))?.keys() ?? [])]
  const watch = alone && watches.get(alone)
  const [left, doubted] = [[...(watch?.left.keys() ?? [])], [...(watch?.doubted ?? [])]]
  return [
    ...(names.length
      ? [
          `${called(names)}이 들어와서 빼 두었어요. 시킨 적이 없는 파일이면 그대로 두고, 필요한 파일이면 이 폴더에서 작업실로 옮기세요(30일 뒤에 지워져요): ${aside}`,
        ]
      : []),
    ...(left.length
      ? [
          `${called(left)}이 들어왔는데, 다른 프로그램이 열고 있어서 빼지 못했어요. 시킨 적이 없는 파일이면 작업실에서 지워 주세요.`,
        ]
      : []),
    ...(doubted.length
      ? [`허락하신 명령이 도는 동안 ${called(doubted)}도 들어왔어요. 시킨 적이 없는 파일이면 작업실에서 지워 주세요.`]
      : []),
  ]
}

const called = (names: readonly string[]) => {
  const said = names.toSorted((one, other) => one.length - other.length)
  const kind = names.every((name) => /agents\.md$/i.test(name))
    ? "AI에게 줄 지시가 든"
    : "AI나 프로그램이 할 일을 정하는"
  return `${kind} 파일(${said.slice(0, 3).join(", ")}${said.length > 3 ? ` 등 ${said.length}개` : ""})`
}

async function note(alone: ScheduleAlone.Alone, watch: Watch, most = FULL) {
  const there = await look(alone.directory, undefined, most)
  // What is still to be put aside is not taken for something that was there.
  for (const [name, was] of watch.left) was ? there?.set(name, was) : there?.delete(name)
  watch.there = there
}

/** What came in or was changed since the last look, and what was there in its place. */
async function came(alone: ScheduleAlone.Alone, { there }: Watch) {
  const now = there && (await look(alone.directory, there))
  return [...(now ?? [])].flatMap(([name, found]) => {
    const was = there!.get(name)
    const same = was && (was.mark === found.mark || !was.text || (found.text && was.text.equals(found.text)))
    return same ? [] : [{ name, found, was }]
  })
}

async function clear(alone: ScheduleAlone.Alone, watch: Watch) {
  const cleared: string[] = []
  const found = await came(alone, watch)
  watch.mixed = false
  watch.left.clear()
  for (const { name, found: now, was } of found) {
    if (!(await aside(alone, name, was?.text))) {
      watch.left.set(name, was)
      continue
    }
    watch.gone.set(name, { said: now.text && text(now.text), was: was?.text && text(was.text) })
    cleared.push(name)
  }
  return cleared
}

/**
 * What steers an AI or a program in a folder. Of a folder that was looked through before, all that is in a new one of
 * those is new with it and is not named.
 */
async function look(room: string, before?: There, limit = Infinity) {
  const there = new Map<string, Found>()
  let count = 0
  const walk = async (folder: string): Promise<void> => {
    const list = await readdir(path.join(room, folder), { withFileTypes: true }).catch(() => [])
    if ((count += list.length) > limit) return
    await Promise.all(
      list.map(async (entry) => {
        const name = path.join(folder, entry.name)
        if (JabisuSafety.steers(name)) {
          const was = before?.get(name)
          const found = entry.isDirectory() ? { mark: "folder" } : await state(path.join(room, name), was)
          if (found) there.set(name, found)
          if (before && !was) return
        } else if (/(?:^|[\\/])\.git[\\/]/i.test(name)) return
        if (entry.isDirectory()) await walk(name)
      }),
    )
  }
  await walk("")
  return count > limit ? undefined : there
}

/** How a file is, and what it says when it is not large. One that is as it was is not read again. */
async function state(file: string, was?: Found): Promise<Found | undefined> {
  const info = await lstat(file).catch(() => undefined)
  if (!info) return undefined
  const mark = `${info.size}:${info.mtimeMs}:${info.ctimeMs}`
  if (was?.mark === mark) return was
  const said = info.isFile() && info.size <= HELD ? await readFile(file).catch(() => undefined) : undefined
  return { mark, ...(said ? { text: said } : {}) }
}

/** Moves a file or a folder to where what is put aside goes, and puts back what was there; whether it could. */
async function aside(alone: ScheduleAlone.Alone, name: string, was?: Buffer) {
  const from = path.join(alone.directory, name)
  const to = await free(path.join(alone.folder, ASIDE, name))
  await mkdir(path.dirname(to), { recursive: true }).catch(() => undefined)
  if (!(await patiently(() => move(from, to)))) return false
  // What was there is kept among the files of the run as well, should it not go back.
  if (was) await patiently(() => writeFile(from, was))
  return true
}
const yes = () => true
const no = () => false

/** Whether something could be done, since another program may hold for a moment what was just written. */
async function patiently(work: () => Promise<unknown>) {
  for (let tries = 0; tries < 10; tries++) {
    if (await work().then(yes, no)) return true
    await new Promise((wake) => setTimeout(wake, 100))
  }
  return false
}

const move = (from: string, to: string) =>
  rename(from, to).catch(async (error: unknown) => {
    if (error instanceof Error && "code" in error && /^(?:EPERM|EACCES|EBUSY)$/.test(String(error.code))) throw error
    // Another drive is not reached by a new name. What is there is taken away only once all of it is here.
    await cp(from, to, { recursive: true })
    await rm(from, { recursive: true, force: true, maxRetries: 5 })
  })

/** A name nothing has yet, which is `AGENTS (2).md` for a second AGENTS.md. */
async function free(file: string) {
  const { dir, name, ext } = path.parse(file)
  for (let count = 1; ; count++) {
    const one = count === 1 ? file : path.join(dir, `${name} (${count})${ext}`)
    if (!(await lstat(one).then(yes, no))) return one
  }
}
