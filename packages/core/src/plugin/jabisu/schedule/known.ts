export * as ScheduleKnown from "./known.js"

import path from "path"
import { ScheduleParse } from "./parse.js"
import { BRINGS, CHANGES, ELSEWHERE, HOST, INTERNET, lists, SchedulePowerShell, unknown } from "./powershell.js"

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
  /** Whether a path is on another computer that the person has named, from which a run may read. */
  readonly near?: (file: string) => boolean
  /** Whether a file that is only listed in the 작업실 may lead out of it, or not have been kept as it was. */
  readonly loose?: () => boolean
  /** Whether files copied or unpacked into a folder may bring one that steers an AI or a program with them. */
  readonly brings?: (files: readonly string[] | undefined, into: string | undefined, unpacks: boolean) => boolean
  /** Whether a folder is there. */
  readonly there: (folder: string) => boolean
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
  /** The Pythons it starts, which are held to the 작업실 while they run, each with the version it is told. */
  readonly pythons: readonly (readonly string[])[]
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
/** What Python may be told before the program: nothing that leaves out what holds it, or runs more than the program. */
const FLAGS = /^-(?:[uBObqv]+|X(?:utf8(?:=[01])?|dev)|W(?:ignore|default|error|always|once)|3(?:\.\d+)?(?:-\d+)?)$/
/** Another computer's folder in the text of a program, where `//` also begins a path in a paper. */
const AWAY = /^(?:\\\\|\/\/)(?:[?.][\\/](?![A-Za-z]:|nul\b)|(?![?.][\\/])[\w.$@-]+[\\/])|^[\\/]\?\?[\\/]/i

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
  ...["heapq", "bisect", "array", "pprint", "platform", "stat", "errno", "abc", "configparser", "tomllib"],
  ...[
    "asyncio",
    "pkgutil",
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
  ...["holidays", "korean_lunar_calendar", "tzdata", "scipy", "seaborn", "pypdfium2", "jabisu_python"],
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
const OPENS = new Set(["pandas", "numpy", "lxml", "matplotlib", "seaborn", "reportlab", "scipy"])
/** Addresses that only name a format in a paper. */
const FORMATS =
  /^https?:\/\/(?:schemas\.(?:openxmlformats|microsoft|android)\.(?:org|com)|www\.w3\.org|purl\.(?:org|oclc\.org)|www\.hancom\.co\.kr|www\.idpf\.org|ns\.adobe\.com|(?:www\.)?example\.(?:com|org))\b/i
/** An address, or a piece one could be put together from. */
const ADDRESS = /^\s*(?:https?|ftps?|sftp|s3|gs|smb|file)\s*:|:\/\/|^\s*(?:https?|ftp)\s*$|^\s*tps?:/i
// Names that run something made elsewhere or a text as a program, or reach past what Python tells of itself.
const RUNS = new RegExp(
  [
    String.raw`(?<![.\w])(?:exec|eval|compile|breakpoint|__import__|globals|vars)\b(?!\s*=[^=])`,
    String.raw`\.\s*(?:system|popen|startfile|exec[lv]\w*|spawn\w+|posix_spawn\w*|fork|forkpty|read_pickle|read_parquet|read_feather|read_orc|unsafe_load|import_module|run_module|run_path|load_module|exec_module|module_from_spec|spec_from_\w+|\w+Loader|resolve_name)\b`,
    String.raw`\ballow_pickle\b|\byaml\s*\.\s*load\s*\((?![^)]*Safe)|\bsys\s*\.\s*(?:modules|meta_path|path_hooks|addaudithook|_\w+)\b`,
    String.raw`\b(?:attrgetter|methodcaller|get_type_hints|ForwardRef|FunctionType|CodeType|LambdaType)\b`,
    String.raw`\b(?:ctypes|ctypeslib|windll|cdll|oledll|pydll|WinDLL|CDLL|OleDLL|PyDLL|_?mupdf)\b`,
    String.raw`\b(?:tb_\w+|f_locals|f_globals|f_builtins|f_back|gi_\w+|cr_\w+|ag_\w+|cell_contents)\b`,
    String.raw`\bgetattr\b(?!\s*\()`,
  ].join("|"),
)
/** The names Python gives a meaning that a program may well use; the others lead anywhere. */
const OWN = new Set(
  `__name__ __main__ __file__ __doc__ __version__ __all__ __future__ __annotations__ __slots__ __init__ __new__ __del__
  __repr__ __str__ __len__ __iter__ __next__ __contains__ __getitem__ __setitem__ __delitem__ __enter__ __exit__ __call__
  __hash__ __bool__ __eq__ __ne__ __lt__ __le__ __gt__ __ge__ __add__ __radd__ __sub__ __mul__ __format__
  __post_init__ __qualname__ __path__ __float__ __int__ __index__`.split(/\s+/),
)
const NAMES =
  /^(?:system|popen|startfile|exec[lv]\w*|spawn\w+|posix_spawn\w*|fork|exec|eval|compile|import_module|resolve_name|__\w+|\*)$/
/** Parts of lxml that open a file or an address themselves, of which Python does not tell. */
const LXML =
  /\b(?:parse|iterparse|xmlfile|htmlfile|XSLT\w*|[xX][iI]nclude|XMLSchema|RelaxNG|Schematron|DTD|write_c14n|no_network|load_dtd|resolvers|submit_form|objectify)\b|\bElementTree\s*\([^)]*\bfile\b|\.\s*write\s*\((?!\s*(?:\w+\s*\.\s*)?tostring\b)/

/** What each package 자비수's own helper fetches is for, as the person knows it. */
const PAPERS: Readonly<Record<string, string>> = {
  ...{
    "python-hwpx": "한글",
    pyhwp: "한글",
    olefile: "한글",
    "python-docx": "워드",
    openpyxl: "엑셀",
    xlsxwriter: "엑셀",
  },
  ...{ xlrd: "엑셀", pandas: "엑셀", "python-pptx": "파워포인트", pymupdf: "PDF", pypdf: "PDF", pdfplumber: "PDF" },
  ...{ reportlab: "PDF", lxml: "한글", pillow: "그림", matplotlib: "그림" },
}
/** Says so when 자비수's own helper is told to fetch packages for papers and nothing else. */
const installs = (script: string, [what, ...packages]: readonly (string | undefined)[]) => {
  const kinds = packages.map((name) => PAPERS[(name ?? "").toLowerCase().replace(/==[\d.]+$/, "")])
  if (path.basename(script) !== "jabisu_python.py" || what !== "install" || !kinds.length) return undefined
  return kinds.every((kind) => kind !== undefined)
    ? `${[...new Set(kinds)].join("·")} 파일을 다루는 도구를 인터넷에서 받아 설치하려고 해요.`
    : undefined
}

/** Looks through a command and the scripts it runs. */
export async function look(command: string, reader: Reader): Promise<Found> {
  const scripts: string[] = []
  const seen = new Set<string>()
  const pythons: string[][] = []

  /** Reads a script from its file; nothing when it cannot be read. */
  const load = async (file: string) => {
    const text = await reader.read(file)
    if (text !== undefined && !seen.has(file.toLowerCase())) scripts.push(text)
    return text
  }

  const python = async (text: string, folders: readonly string[], depth = 0): Promise<string | undefined> => {
    if (depth > 6) return unknown("여러 겹으로 부르는 프로그램")
    // A text in letters of its own reads otherwise to Python, and an archive with a script before it is run as one.
    const letters = /^(?:[^\n]*\n)?[ \t\f]*#[^\n]*?coding[:=][ \t]*([-\w.]+)/.exec(text.replace(/\r\n?/g, "\n"))?.[1]
    if (
      text.includes("PK\u0005\u0006") ||
      (letters && !/^(?:utf-?8(?:-sig)?|cp949|euc-?kr|ascii|latin-?1)$/i.test(letters))
    )
      return unknown("파이썬 글이 아닌 파일")
    const { bare, texts } = tokens(text)
    const strange = [...bare.matchAll(/(?<!\w)__\w+__(?!\w)/g)].some(
      ([name], _, all) => !OWN.has(name) && !(name === "__class__" && /\b__class__\s*\.\s*__name__/.test(bare)),
    )
    if (strange || RUNS.test(bare)) return unknown("다른 프로그램이나 글을 프로그램으로 돌리는 파이썬")
    if (
      /\bgetattr\s*\(/.test(bare) &&
      (/\bgetattr\s*\([^,()]+,\s*(?!"\0)/.test(bare) || texts.some((item) => NAMES.test(item)))
    )
      return unknown("이름을 글로 찾아 쓰는 파이썬")
    const used = imports(bare)
    // Folders it adds to where modules are looked for.
    const places = [
      ...folders,
      ...(/\bsys\s*\.\s*path\b/.test(bare)
        ? texts.flatMap((item) => (item.length < 300 && !/[\r\n\0]/.test(item) ? [path.resolve(folders[0], item)] : []))
        : []),
    ]

    for (const { module, names } of used) {
      const [top] = module.split(".")
      if (names.some((name) => NAMES.test(name)) && /^(?:os|sys|shutil|importlib|runpy|builtins|pkgutil)$/.test(top))
        return unknown(`파이썬의 ${top}.${names.find((name) => NAMES.test(name))}`)
      // A file beside the script goes before the module of its name.
      const beside = await first(
        places.flatMap((folder) => [path.join(folder, `${top}.py`), path.join(folder, top, "__init__.py")]),
        async (file) => (reader.ours(file) ? "" : await load(file)),
      )
      if (beside) {
        // The parts of a package would each have to be looked at.
        if (/^__init__\.py$/i.test(path.basename(beside.file)) && !reader.ours(beside.file))
          return unknown(`파이썬 꾸러미 ${top}`)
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
    if ((/\blxml\b|\b(?:xml|html)file\b/.test(bare) || /(?<!\bxml\s*\.\s*)\betree\b/.test(bare)) && LXML.test(bare))
      return unknown("lxml로 파일을 여는 파이썬")
    const reaching = used.some(({ module }) => OPENS.has(module.split(".")[0]))
    if (
      reaching &&
      (texts.some((item) => ADDRESS.test(item) && !FORMATS.test(item)) ||
        /\b(?:chr|fromhex|b64decode|b32decode|b16decode|a85decode|unhexlify|decompress)\s*\(/.test(bare))
    )
      return INTERNET
    if (texts.some((item) => AWAY.test(item) && !inside(item) && !reader.near?.(item))) return ELSEWHERE
    return undefined
  }

  const inside = (file: string) => {
    const relative = path.relative(reader.directory, path.resolve(file))
    return !relative.startsWith("..") && !path.isAbsolute(relative)
  }

  /** What Python is started with. What the shell makes while it runs is nothing here. */
  const runPython = async ({ program, args, folder, piped = [], script: made }: SchedulePowerShell.Started) => {
    /** A program's text by the name of its file; 자비수's own is not looked into. */
    const script = async (name: string | undefined) => {
      if (name === undefined) return { reason: unknown("이름을 셈해 돌리는 파이썬") }
      const file = path.resolve(folder, name)
      if (reader.ours(file)) return { own: true }
      // Python runs a folder and an archive as well, whatever is in them.
      if (!/\.pyw?$/i.test(file)) return { reason: unknown(name) }
      const text = made && path.resolve(folder, made.file) === file ? made.text : await load(file)
      seen.add(file.toLowerCase())
      if (text === undefined) return { reason: unknown(name) }
      // The launcher starts what the first line of a script names.
      if (/^\ufeff?#!(?!\s*(?:(?:\/usr)?(?:\/local)?\/bin\/(?:env[ \t]+)?)?python3?[ \t]*\r?(?:\n|$))/.test(text))
        return { reason: unknown(text.split("\n")[0]) }
      return { text, file }
    }
    const version = args.filter((arg) => /^-3/.test(arg ?? "")) as string[]
    const held = () => pythons.push([/[\\/]/.test(program) ? path.resolve(folder, program) : program, ...version])
    const other = (text: string, folders: readonly string[]) => {
      held()
      return python(text, folders)
    }
    for (let index = 0; index < args.length; index++) {
      const arg = args[index]
      if (arg === undefined) return unknown("이름을 셈해 돌리는 파이썬")
      if (/^(?:-VV?|--version|-h|--help|-0p?|--list(?:-paths)?)$/.test(arg)) return undefined
      if (FLAGS.test(/^-[WX]$/.test(arg) ? `${arg}${args[index + 1]}` : arg)) {
        if (/^-[WX]$/.test(arg)) index++
        continue
      }
      const code = /^-[uBObqv]*c([\s\S]*)$/.exec(arg)
      if (code) {
        const text = code[1] || args[index + 1]
        if (text === undefined) return unknown("글을 셈해 돌리는 파이썬")
        scripts.push(text)
        return other(text, [folder])
      }
      if (/^-[uBObqv]*m$/.test(arg)) {
        const module = args[index + 1] ?? ""
        if (module === "pip") return lists(args.slice(index + 2)) ? undefined : INTERNET
        if (/^(?:json\.tool|tabnanny|calendar)$/.test(module)) return other(`import ${module}`, [folder])
        const found = await script(`${module.replaceAll(".", "/")}.py`)
        if (found.own) return void held()
        return found.text === undefined ? found.reason : other(found.text, [path.dirname(found.file), folder])
      }
      if (arg === "-") break
      if (arg.startsWith("-")) return unknown(`python ${arg}`)
      const found = await script(arg)
      if (found.own) {
        // 자비수's own helper fetches the packages for papers when it is told to.
        const told = args.slice(index + 1)
        if (told.some((item) => item === undefined || item === "install")) return installs(arg, told) ?? INTERNET
        return void held()
      }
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
    shell: "powershell" | "pwsh",
    depth = 0,
  ): Promise<string | undefined> => {
    if (depth > 4) return unknown("여러 겹으로 부르는 명령")
    const root = await ScheduleParse.parse(text, shell)
    // What PowerShell cannot read it does not run any of, and says so to the AI.
    if (root === "unread") return undefined
    if (!root) return unknown(text)
    return SchedulePowerShell.look(root, {
      directory: folder,
      inside: reader.inside,
      near: reader.near,
      loose: reader.loose,
      brings: reader.brings,
      there: reader.there,
      spare: reader.spare,
      python: runPython,
      cmd: (inner, at) => plain(inner, "cmd", at),
      again: (inner, at, other) => powershell(inner, at, other, depth + 1),
    })
  }

  /** A line of cmd or a POSIX shell, of which only the plainest goes unasked: no value made while it runs. */
  const plain = (text: string, kind: "cmd" | "posix", folder: string) => {
    const lines = simple(text, kind)
    if (!lines) return unknown(text)
    let at: string | undefined = folder
    for (const { words, writes } of lines) {
      const [name, ...args] = words
      if (!(kind === "cmd" ? CMD.test(name) : POSIX.has(name))) return unknown(name)
      if ([...args, ...writes].some((word) => HOST.test(word) && !reader.near?.(word))) return ELSEWHERE
      // `C:a.txt` is told from where it last stood on that drive.
      if (kind === "cmd" && [...args, ...writes].some((word) => /^[a-z]:(?![\\/])/i.test(word))) return unknown(text)
      if (at === undefined) return unknown(text)
      const place = at
      if (writes.some((file) => !/^(?:nul|\/dev\/null|&\d)$/i.test(file) && !reader.inside(path.resolve(place, file))))
        return CHANGES
      const files = args.filter((arg) => !(kind === "cmd" ? /^\/\w/ : /^-/).test(arg))
      if (/^(?:cd|chdir)$/i.test(name)) {
        const to: string | undefined =
          files[0] === undefined || files[0] === "-" ? undefined : path.resolve(at, files[0])
        // Where it stands when the folder is not there is not where it was told to go.
        at = to !== undefined && reader.there(to) ? to : undefined
      }
      const made = /^(?:copy|cp)$/i.test(name)
        ? files.slice(1).slice(-1)
        : /^(?:md|mkdir|touch)$/i.test(name)
          ? files
          : []
      if (/^(?:copy|cp)$/i.test(name) && args.some((arg) => arg.startsWith("-t") || arg.startsWith("--target")))
        return unknown(text)
      if (made.some((file) => !reader.inside(path.resolve(place, file)))) return CHANGES
      if (/^(?:copy|cp)$/i.test(name)) {
        const taken = (files.length > 1 ? files.slice(0, -1) : files).map((file) => path.resolve(place, file))
        if (reader.brings?.(taken, path.resolve(place, made[0] ?? "."), false)) return BRINGS
      }
    }
    return undefined
  }
  const posix = async (text: string) => {
    const lines = simple(text, "posix")
    // One program with plain arguments, as it is started where there is no PowerShell.
    if (lines?.length === 1 && PYTHON.test(lines[0].words[0]) && !lines[0].writes.length)
      return runPython({ program: lines[0].words[0], args: lines[0].words.slice(1), folder: reader.directory })
    return plain(text, "posix", reader.directory)
  }

  const reason =
    reader.shell === "powershell" || reader.shell === "pwsh"
      ? await powershell(command, reader.directory, reader.shell)
      : reader.shell === "cmd"
        ? plain(command, "cmd", reader.directory)
        : await posix(command)
  return { ...(reason ? { reason } : {}), scripts, pythons }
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
  const text = source.replace(/\r\n?/g, "\n")
  const texts: string[] = []
  let bare = ""
  let index = 0
  /** One text, if one begins here. What stands in the braces of an f-text is a part of the program. */
  const quoted = () => {
    const open = /^([rbuft]{0,2})('''|"""|'|")/i.exec(text.slice(index, index + 5))
    if (!open || (open[1] && /[\w\u0080-\uffff]/.test(text[index - 1] ?? ""))) return false
    const [all, kind, quote] = open
    const filled = /[ft]/i.test(kind)
    let said = ""
    index += all.length
    while (index < text.length && !text.startsWith(quote, index)) {
      const letter = text[index]
      if (quote.length === 1 && letter === "\n") break
      const next = text[index + 1]
      if (letter === "\\" && !(filled && next === "{")) {
        said += letter + (next ?? "")
        index += 2
      } else if (filled && letter === "{" && next !== "{") {
        index++
        said += "{}"
        inner()
      } else {
        said += letter
        index += filled && (letter === "{" || letter === "}") && next === letter ? 2 : 1
      }
    }
    index += quote.length
    bare += `"\0${texts.push(/r/i.test(kind) ? said : unescaped(said)) - 1}\0"`
    return true
  }
  /** The program in the braces of an f-text, up to the one that closes them. */
  const inner = () => {
    bare += " ("
    let depth = 0
    while (index < text.length && (depth > 0 || !/[}:]/.test(text[index]))) {
      if (/[([{]/.test(text[index])) depth++
      if (/[)\]}]/.test(text[index])) depth--
      step()
    }
    // How it is to be written may have braces of its own.
    if (text[index] === ":") while (index < text.length && text[index] !== "}") if (text[index++] === "{") inner()
    index++
    bare += ") "
  }
  const step = () => {
    if (text[index] === "#") {
      const end = text.indexOf("\n", index)
      index = end === -1 ? text.length : end
    } else if (!quoted()) bare += text[index++]
  }
  while (index < text.length) step()
  // Python takes a letter of another width for the plain one, and a line that ends in a backslash goes on.
  return { bare: bare.normalize("NFKC").replace(/\\\n/g, " "), texts }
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
  const flat = bare.replace(/[ \t]*\.[ \t]*/g, ".")
  const listed = (text: string) =>
    text
      .replace(/[()\n]/g, " ")
      .split(",")
      .map((item) => item.trim().split(/\s+/)[0])
      .filter(Boolean)
  return [
    ...[...flat.matchAll(/(?:^|[\n;:])[ \t]*import\b[ \t]*([^\n;]+)/g)].flatMap(([, names]) =>
      listed(names).map((module) => ({ module, names: [] as string[] })),
    ),
    ...[
      ...flat.matchAll(/(?:^|[\n;:])[ \t]*from(?=[ \t.])[ \t]*([^\s;()]+?)[ \t]*\bimport\b[ \t]*(\([^)]*\)|[^\n;]+)/g),
    ].flatMap(([, module, names]) => {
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
    }),
  ]
}
