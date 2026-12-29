export * as ScheduleKnown from "./known.js"

import path from "path"
import { ScheduleParse } from "./parse.js"
import { CHANGES, ELSEWHERE, INTERNET, SchedulePowerShell, unknown } from "./powershell.js"

// Whether a command a schedule runs is known to stay on this PC. No one may be watching, and a paper it reads may tell it
// to send others on. A list of the ways to the internet came first, and an independent check got past it with 13 of 16
// commands: there is always one more way. So it goes the other way round. What is known to work with the files here,
// which is nearly all that papers take, goes on unasked, and anything else is asked about.

export type Shell = "powershell" | "pwsh" | "cmd" | "posix"

export interface Reader {
  readonly shell: Shell
  /** The folder the command starts in. */
  readonly directory: string
  /** Whether a file is in the 작업실 or among the temporary ones, where a run may write. */
  readonly inside: (file: string) => boolean
  /** Whether a file or a folder is a temporary one, or came about in this run, so that nothing is lost with it. */
  readonly spare: (file: string) => Promise<boolean>
  /** A file's text, or nothing when it cannot be read. */
  readonly read: (file: string) => Promise<string | undefined>
  /** Whether a file is one of 자비수's own scripts, which do what they say. */
  readonly ours: (file: string) => boolean
  /** The names those are imported by. */
  readonly modules: ReadonlySet<string>
}

export interface Found {
  /** Why it is asked about, for the person to read; nothing when all of it is known. */
  readonly reason?: string
  /** The texts of the scripts it runs, for what they delete or write elsewhere. */
  readonly scripts: readonly string[]
  /** Whether it starts a Python program that is not 자비수's own, which is held to the 작업실 while it runs. */
  readonly python: boolean
}

// What cmd does itself; a program's name could be that of a file in the 작업실, which it looks for first.
const CMD = /^(?:dir|type|echo\.?|copy|md|mkdir|cd|chdir|ver|vol|cls|date|time|title|rem|exit)$/i
// What a POSIX shell's commands do with files here.
const POSIX = new Set(
  `ls cat head tail wc grep egrep fgrep sort uniq cut tr echo printf pwd cd mkdir touch cp date file stat du df diff cmp
  basename dirname realpath nl tac paste join comm fold column seq md5sum sha256sum true false test which uname whoami
  hostname sleep`.split(/\s+/),
)
const PYTHON = /^(?:python|py)[\d.]*$/
const PACKAGES = /^(?:list|show|freeze|check|--version|-V|config|debug)$/
const HOST = /^(?:\\\\|\/\/)(?![.?][\\/])[\w.$@-]+[\\/]/

// Python's own modules and the packages for papers that work with files here.
const MODULES = new Set([
  ...["os", "sys", "re", "json", "csv", "math", "cmath", "statistics", "datetime", "time", "calendar", "collections"],
  ...["itertools", "functools", "operator", "pathlib", "shutil", "glob", "fnmatch", "io", "string", "textwrap"],
  ...["unicodedata", "random", "secrets", "decimal", "fractions", "numbers", "hashlib", "hmac", "base64", "binascii"],
  ...[
    "zipfile",
    "tarfile",
    "gzip",
    "bz2",
    "lzma",
    "zlib",
    "tempfile",
    "copy",
    "typing",
    "types",
    "dataclasses",
    "enum",
  ],
  ...["contextlib", "traceback", "warnings", "argparse", "getopt", "locale", "struct", "uuid", "html", "difflib"],
  ...["heapq", "bisect", "array", "pprint", "platform", "stat", "errno", "abc", "sqlite3", "configparser", "tomllib"],
  ...[
    "asyncio",
    "pkgutil",
    "timeit",
    "codecs",
    "mimetypes",
    "queue",
    "weakref",
    "zoneinfo",
    "gettext",
    "quopri",
    "filecmp",
    "fileinput",
    "linecache",
  ],
  ...["__future__", "typing_extensions", "colorsys", "keyword", "token", "tokenize", "ast", "graphlib", "reprlib"],
  ...["docx", "openpyxl", "pptx", "hwpx", "hwp5", "olefile", "xlsxwriter", "xlrd", "xlwt", "pandas", "numpy", "PIL"],
  ...["matplotlib", "fitz", "pymupdf", "pypdf", "PyPDF2", "pdfplumber", "pdfminer", "reportlab", "lxml", "bs4"],
  ...["markdown", "tabulate", "chardet", "charset_normalizer", "dateutil", "pytz", "yaml", "docx2txt", "msoffcrypto"],
  ...[
    "holidays",
    "korean_lunar_calendar",
    "tzdata",
    "scipy",
    "seaborn",
    "cv2",
    "pytesseract",
    "pypdfium2",
    "jabisu_python",
  ],
])
// Parts of the modules above that do more, and parts of others that do not.
const PARTS = new Map([
  ["logging", /^logging$/],
  ["urllib", /^urllib\.parse$/],
  ["xml", /^xml(?:\.etree(?:\.\w+)?|\.dom(?:\.minidom)?)?$/],
  ["email", /^email(?:\.\w+)*$/],
  ["concurrent", /^concurrent\.futures$/],
  ["importlib", /^importlib(?:\.(?:metadata|resources|util))?$/],
  ["threading", /^threading$/],
])
// The packages that open an address wherever they take a file.
const OPENS = new Set(["pandas", "numpy", "lxml", "matplotlib", "seaborn", "reportlab", "scipy", "cv2"])
/** Addresses that only name a format in a paper. */
const FORMATS =
  /^https?:\/\/(?:schemas\.(?:openxmlformats|microsoft|android)\.(?:org|com)|www\.w3\.org|purl\.(?:org|oclc\.org)|www\.hancom\.co\.kr|www\.idpf\.org|ns\.adobe\.com|(?:www\.)?example\.(?:com|org))\b/i
/** An address, or a piece one could be put together from. */
const ADDRESS = /^\s*(?:https?|ftps?|sftp|s3|gs|smb|file)\s*:|:\/\/|^\s*(?:https?|ftp)\s*$|^\s*tps?:/i
// Names that run something made elsewhere, or a text as a program.
const RUNS =
  /(?<![.\w])(?:exec|eval|compile|breakpoint|__import__|globals|vars)\s*\(|\.\s*(?:system|popen|startfile|exec[lv]\w*|spawn\w+|posix_spawn\w*|fork|forkpty|read_pickle|unsafe_load|import_module|run_module|run_path|load_module|exec_module|module_from_spec|spec_from_\w+|\w+Loader)\b|\ballow_pickle\b|\byaml\s*\.\s*load\s*\((?![^)]*Safe)|\bsys\s*\.\s*(?:modules|meta_path|path_hooks)\b|__(?:builtins|subclasses|globals|bases|mro|dict|getattribute|loader|spec|code|closure|reduce\w*)__|\b__class__\b(?!\s*\.\s*__name__)/
const NAMES = /^(?:system|popen|startfile|exec[lv]\w*|spawn\w+|posix_spawn\w*|fork|exec|eval|compile|import_module|\*)$/

/** Looks through a command and the scripts it runs. */
export async function look(command: string, reader: Reader): Promise<Found> {
  const scripts: string[] = []
  const seen = new Set<string>()
  let others = false

  /** Reads a script from its file; nothing when it cannot be read. */
  const load = async (file: string) => {
    const text = await reader.read(file)
    if (text !== undefined && !seen.has(file.toLowerCase())) scripts.push(text)
    return text
  }

  const python = async (text: string, folders: readonly string[], depth = 0): Promise<string | undefined> => {
    if (depth > 6) return unknown("여러 겹으로 부르는 프로그램")
    const { bare, texts } = tokens(text)
    if (RUNS.test(bare)) return unknown("다른 프로그램이나 글을 프로그램으로 돌리는 파이썬")
    if (
      /\bgetattr\s*\(/.test(bare) &&
      (/\bgetattr\s*\([^,()]+,\s*(?!"\0)/.test(bare) || texts.some((item) => NAMES.test(item)))
    )
      return unknown("이름을 글로 찾아 쓰는 파이썬")
    const used = imports(bare)
    // Folders it adds to where modules are looked for.
    const places = [
      ...folders,
      ...(/\bsys\s*\.\s*path\b/.test(bare) ? texts.filter((item) => path.isAbsolute(item)) : []),
    ]

    for (const { module, names } of used) {
      const [top] = module.split(".")
      if (names.some((name) => NAMES.test(name)) && /^(?:os|sys|shutil|importlib|runpy|builtins)$/.test(top))
        return unknown(`파이썬의 ${top}.${names.find((name) => NAMES.test(name))}`)
      // A file beside the script goes before the module of its name.
      const beside = await first(
        places.flatMap((folder) => [path.join(folder, `${top}.py`), path.join(folder, top, "__init__.py")]),
        async (file) => (reader.ours(file) ? "" : await load(file)),
      )
      if (beside) {
        if (beside.found === "" || seen.has(beside.file.toLowerCase())) continue
        seen.add(beside.file.toLowerCase())
        const reason = await python(beside.found, [path.dirname(beside.file), ...folders], depth + 1)
        if (reason) return reason
        continue
      }
      if (MODULES.has(top) || reader.modules.has(top) || PARTS.get(top)?.test(module)) continue
      return /^(?:requests|httpx|urllib3?|aiohttp|smtplib|ftplib|paramiko|http|socket|ssl|websockets?|webbrowser|selenium|playwright|telnetlib|imaplib|poplib|xmlrpc)$/.test(
        top,
      )
        ? INTERNET
        : unknown(`파이썬 꾸러미 ${top}`)
    }
    const reaching = used.some(({ module }) => OPENS.has(module.split(".")[0]))
    if (
      reaching &&
      (texts.some((item) => ADDRESS.test(item) && !FORMATS.test(item)) ||
        /\b(?:chr|fromhex|b64decode|b32decode|b16decode|a85decode|unhexlify|decompress)\s*\(/.test(bare))
    )
      return INTERNET
    if (texts.some((item) => HOST.test(item) && !inside(item))) return ELSEWHERE
    return undefined
  }

  const inside = (file: string) => {
    const relative = path.relative(reader.directory, path.resolve(file))
    return !relative.startsWith("..") && !path.isAbsolute(relative)
  }

  /** What Python is started with. What the shell makes while it runs is nothing here. */
  const runPython = async (
    args: readonly (string | undefined)[],
    folder: string,
    piped: readonly string[],
  ): Promise<string | undefined> => {
    /** A program's text by the name of its file; 자비수's own is not looked into. */
    const script = async (name: string | undefined) => {
      if (name === undefined) return { reason: unknown("이름을 셈해 돌리는 파이썬") }
      const file = path.resolve(folder, name)
      if (reader.ours(file)) return { own: true }
      const text = await load(file)
      seen.add(file.toLowerCase())
      return text === undefined ? { reason: unknown(name) } : { text, file }
    }
    const other = (text: string, folders: readonly string[]) => {
      others = true
      return python(text, folders)
    }
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]
      if (arg !== undefined && /^(?:-V|--version|-h|--help)$/.test(arg)) return undefined
      if (arg !== undefined && /^-[WX]$/.test(arg)) {
        index++
        continue
      }
      // These leave out what holds a program to the 작업실 while it runs.
      if (arg !== undefined && /^-[A-Za-z]*[EIS]/.test(arg)) return unknown(`python ${arg}`)
      const code = arg === undefined || arg.startsWith("--") ? null : /^-[A-Za-z]*c([\s\S]*)$/.exec(arg)
      if (code) {
        const text = code[1] || args[index + 1]
        if (text === undefined) return unknown("글을 셈해 돌리는 파이썬")
        scripts.push(text)
        return other(text, [folder])
      }
      if (arg === "-m") {
        const module = args[index + 1] ?? ""
        if (module === "pip") return PACKAGES.test(args[index + 2] ?? "") ? undefined : INTERNET
        if (/^(?:json\.tool|tabnanny|calendar)$/.test(module)) return undefined
        const found = await script(`${module.replaceAll(".", "/")}.py`)
        if (found.own) return undefined
        return found.text === undefined ? found.reason : other(found.text, [path.dirname(found.file), folder])
      }
      if (arg === "-") break
      // The launcher's own, such as `py -3`, and what does not take a value.
      if (arg?.startsWith("-")) continue
      const found = await script(arg)
      // 자비수's own helper fetches the packages for papers when it is told to.
      if (found.own) return args.slice(index + 1).some((item) => item === "install") ? INTERNET : undefined
      return found.text === undefined ? found.reason : other(found.text, [path.dirname(found.file), folder])
    }
    // Its program comes down the pipe or stands in the command.
    const text = piped.length === 1 && !piped[0].includes("\u0001") ? piped[0] : undefined
    if (text === undefined) return unknown("흘려 넣은 글을 돌리는 파이썬")
    scripts.push(text)
    return other(text, [folder])
  }

  const powershell = async (
    text: string,
    folder: string,
    script?: { readonly folder: string; readonly args: readonly ScheduleParse.Node[] },
    depth = 0,
  ): Promise<string | undefined> => {
    if (depth > 4) return unknown("여러 겹으로 부르는 명령")
    const root = await ScheduleParse.parse(text, depth === 0 && reader.shell === "pwsh" ? "pwsh" : "powershell")
    // What PowerShell cannot read it does not run any of, and says so to the AI.
    if (root === "unread") return undefined
    if (!root) return unknown(text)
    return SchedulePowerShell.look(
      root,
      {
        directory: folder,
        inside: reader.inside,
        spare: reader.spare,
        python: runPython,
        cmd: (inner) => plain(inner, "cmd", folder),
        again: async (inner, at) => {
          if (typeof inner === "string") return powershell(inner, at, undefined, depth + 1)
          if (reader.ours(inner.file)) return undefined
          const text = await load(inner.file)
          if (text === undefined) return unknown(inner.file)
          return powershell(text, at, { folder: path.dirname(inner.file), args: inner.args }, depth + 1)
        },
      },
      script,
    )
  }

  /** A line of cmd or a POSIX shell, of which only the plainest goes unasked: no value made while it runs. */
  const plain = (text: string, kind: "cmd" | "posix", folder: string) => {
    const lines = simple(text, kind)
    if (!lines) return unknown(text)
    let at: string | undefined = folder
    for (const { words, writes } of lines) {
      const [name, ...args] = words
      if ([...args, ...writes].some((word) => HOST.test(word))) return ELSEWHERE
      if (!(kind === "cmd" ? CMD.test(name) : POSIX.has(name))) return unknown(name)
      if (at === undefined) return unknown(text)
      const place = at
      if (writes.some((file) => !/^(?:nul|\/dev\/null|&\d)$/i.test(file) && !reader.inside(path.resolve(place, file))))
        return CHANGES
      const files = args.filter((arg) => !(kind === "cmd" ? /^\/\w/ : /^-/).test(arg))
      if (/^(?:cd|chdir)$/i.test(name))
        at = files[0] === undefined || files[0] === "-" ? undefined : path.resolve(at, files[0])
      const made = /^(?:copy|cp)$/i.test(name)
        ? files.slice(1).slice(-1)
        : /^(?:md|mkdir|touch)$/i.test(name)
          ? files
          : []
      if (/^(?:copy|cp)$/i.test(name) && args.some((arg) => arg.startsWith("-t") || arg.startsWith("--target")))
        return unknown(text)
      if (made.some((file) => !reader.inside(path.resolve(place, file)))) return CHANGES
    }
    return undefined
  }
  const posix = async (text: string) => {
    const lines = simple(text, "posix")
    // One program with plain arguments, as it is started where there is no PowerShell.
    if (lines?.length === 1 && PYTHON.test(lines[0].words[0]) && !lines[0].writes.length)
      return runPython(lines[0].words.slice(1), reader.directory, [])
    return plain(text, "posix", reader.directory)
  }

  const reason =
    reader.shell === "powershell" || reader.shell === "pwsh"
      ? await powershell(command, reader.directory)
      : reader.shell === "cmd"
        ? plain(command, "cmd", reader.directory)
        : await posix(command)
  return { ...(reason ? { reason } : {}), scripts, python: others }
}

/** The commands of a line with nothing in it but words, quotes and what stands between two commands. */
function simple(text: string, kind: "cmd" | "posix") {
  const lines: { words: string[]; writes: string[] }[] = [{ words: [], writes: [] }]
  const token =
    kind === "cmd"
      ? /\s*(?:(&&|\|\||[&|\r\n]+)|(?:\d?>>?|<)\s*(&\d|"[^"%!^]*"|[^\s"&|<>()%!^]+)|((?:"[^"%!^\r\n]*"|[^\s"&|<>()%!^])+))/y
      : /[ \t]*(?:(&&|\|\||[;|\r\n]+)|(?:\d?>>?|<)[ \t]*(&\d|'[^']*'|"[^"$`\\!]*"|[^\s'"&|<>()$`\\!;#]+)|((?:'[^']*'|"[^"$`\\!]*"|[^\s'"&|<>()$`\\!;#])+))/y
  const bare = (word: string) => word.replace(/'([^']*)'|"([^"]*)"/g, (_, one, two) => one ?? two)
  while (token.lastIndex < text.trimEnd().length) {
    const found = token.exec(text)
    if (!found) return undefined
    const [, between, file, word] = found
    if (between) lines.push({ words: [], writes: [] })
    else if (file) lines.at(-1)!.writes.push(bare(file))
    else lines.at(-1)!.words.push(bare(word))
  }
  const said = lines.filter((line) => line.words.length || line.writes.length)
  return said.length && said.every((line) => line.words.length && !/^\w+=/.test(line.words[0])) ? said : undefined
}

async function first(files: readonly string[], read: (file: string) => Promise<string | undefined>) {
  for (const file of files) {
    const found = await read(file)
    if (found !== undefined) return { file, found }
  }
  return undefined
}

/** A Python program without its remarks and with a number for each text in it, and those texts as they read. */
export function tokens(source: string) {
  const texts: string[] = []
  let bare = ""
  let index = 0
  while (index < source.length) {
    if (source[index] === "#") {
      const end = source.indexOf("\n", index)
      index = end === -1 ? source.length : end
      continue
    }
    const open = /^([rbuf]{0,2})('''|"""|'|")/i.exec(source.slice(index, index + 5))
    if (!open || (open[1] && /\w/.test(source[index - 1] ?? ""))) {
      bare += source[index++]
      continue
    }
    const [all, kind, quote] = open
    let end = index + all.length
    while (end < source.length && !source.startsWith(quote, end)) {
      if (quote.length === 1 && source[end] === "\n") break
      end += source[end] === "\\" ? 2 : 1
    }
    const body = source.slice(index + all.length, end)
    const text = /r/i.test(kind) ? body : unescaped(body)
    bare += `"\0${texts.push(text) - 1}\0"`
    // What stands in the braces of an f-text is a part of the program.
    if (/f/i.test(kind))
      for (const [, inner] of body
        .replaceAll("{{", "")
        .replaceAll("}}", "")
        .matchAll(/\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g))
        bare += ` (${inner}) `
    index = end + quote.length
  }
  return { bare, texts }
}

const LETTERS: Readonly<Record<string, string>> = {
  n: "\n",
  r: "\r",
  t: "\t",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "\n": "",
}

const unescaped = (text: string) =>
  text.replace(
    /\\(?:x([0-9a-f]{2})|u([0-9a-f]{4})|U([0-9a-f]{8})|([0-7]{1,3})|([\s\S]))/gi,
    (all, x, u, long, octal, letter) => {
      const code = x ?? u ?? long
      if (code) return Number.parseInt(code, 16) <= 0x10ffff ? String.fromCodePoint(Number.parseInt(code, 16)) : all
      return octal ? String.fromCharCode(Number.parseInt(octal, 8)) : (LETTERS[letter] ?? all)
    },
  )

/** The modules a program takes in, and the names it takes out of each. */
function imports(bare: string) {
  const listed = (text: string) =>
    text
      .replace(/[()\\\n]/g, " ")
      .split(",")
      .map((item) => item.trim().split(/\s+/)[0])
      .filter(Boolean)
  return [
    ...[...bare.matchAll(/(?:^|[\n;:])[ \t]*import[ \t]+([^\n;]+)/g)].flatMap(([, names]) =>
      listed(names).map((module) => ({ module, names: [] as string[] })),
    ),
    ...[...bare.matchAll(/(?:^|[\n;:])[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n;]+)/g)].flatMap(
      ([, module, names]) => {
        const taken = listed(names)
        // `from . import b` takes in the file `b.py`; `from urllib import request` a part of the module.
        return module.startsWith(".")
          ? (module.replace(/^\.+/, "") ? [module.replace(/^\.+/, "")] : taken).map((name) => ({
              module: name,
              names: taken,
            }))
          : PARTS.has(module)
            ? taken.map((name) => ({
                module: PARTS.get(module)!.test(`${module}.${name}`) ? `${module}.${name}` : module,
                names: taken,
              }))
            : [{ module, names: taken }]
      },
    ),
  ]
}
