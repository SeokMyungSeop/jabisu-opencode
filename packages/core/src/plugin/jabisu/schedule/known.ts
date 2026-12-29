export * as ScheduleKnown from "./known.js"

import path from "path"
import { JabisuCommand } from "../command.js"

// Whether a command a schedule runs is known to stay on this PC. No one may be watching, and a paper it reads may tell it
// to send others on. A list of the ways to the internet came first, and an independent check got past it with 13 of 16
// commands: there is always one more way. So it goes the other way round. What is known to work with the files here,
// which is nearly all that papers take, goes on unasked, and anything else is asked about.

export type Shell = "powershell" | "cmd" | "posix"

export interface Reader {
  readonly shell: Shell
  /** The folder the command starts in. */
  readonly directory: string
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
}

const INTERNET = "인터넷으로 내보내거나 받아 올 수 있는 명령이에요."
const ELSEWHERE = "다른 컴퓨터의 폴더를 여는 명령이에요."
const unknown = (what: string) => `무엇을 하는지 미리 알 수 없는 명령이에요: ${what.replace(/\s+/g, " ").slice(0, 80)}`

// What is known to reach the internet, to say so rather than that it is not known.
const REACHES =
  /^(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|send-mailmessage|scp|sftp|ftp|ssh|ncat|nc|telnet|rclone|rsync|bitsadmin|certutil|nslookup|resolve-dnsname|ping|test-connection|test-netconnection|tracert|npm|npx|bun|bunx|pnpm|yarn|uv|uvx|pip3?|pipx|conda|winget|choco|scoop|gh|git|net)$/

// Commands that read, count, sort, show or write files here, by PowerShell's, cmd's and a POSIX shell's names.
const QUIET = new Set([
  ...["get-childitem", "gci", "dir", "ls", "get-item", "gi", "get-content", "gc", "cat", "type", "get-date", "date"],
  ...["select-string", "sls", "select-object", "select", "where-object", "where", "?", "foreach-object", "%"],
  ...["sort-object", "sort", "group-object", "group", "measure-object", "measure", "measure-command", "compare-object"],
  ...[
    "format-table",
    "ft",
    "format-list",
    "fl",
    "format-wide",
    "fw",
    "format-hex",
    "format-custom",
    "get-member",
    "gm",
  ],
  ...["out-string", "out-file", "out-null", "out-default", "out-host", "tee-object", "tee", "write-output", "echo"],
  ...["write-host", "write-error", "write-warning", "write-verbose", "write-information", "write-progress"],
  ...["set-content", "add-content", "ac", "clear-content", "new-item", "ni", "mkdir", "md", "copy-item", "cp", "copy"],
  ...["cpi", "remove-item", "rm", "del", "erase", "ri", "rd", "rmdir", "move-item", "mv", "move", "mi", "rename-item"],
  ...["ren", "rni", "test-path", "resolve-path", "rvpa", "split-path", "join-path", "convert-path", "convertto-json"],
  ...["convertfrom-json", "convertto-csv", "convertfrom-csv", "convertto-html", "convertto-xml", "import-csv", "ipcsv"],
  ...["export-csv", "epcsv", "import-clixml", "export-clixml", "select-xml", "get-location", "gl", "pwd"],
  ...["get-filehash", "get-random", "get-culture", "get-uiculture", "get-host", "get-command", "gcm", "get-alias"],
  ...["get-process", "ps", "get-service", "get-psdrive", "get-variable", "gv", "set-variable", "sv", "new-variable"],
  ...[
    "clear-variable",
    "remove-variable",
    "rv",
    "get-unique",
    "new-timespan",
    "start-sleep",
    "sleep",
    "set-strictmode",
  ],
  ...["get-itemproperty", "get-itempropertyvalue", "get-acl", "get-help", "get-timezone", "get-pssnapin"],
  ...["expand-archive", "compress-archive", "new-temporaryfile", "get-error", "get-history", "clear-host", "cls"],
  ...["more", "find", "findstr", "fc", "comp", "tree", "chcp", "ver", "vol", "rem", "set", "setlocal", "endlocal"],
  ...["xcopy", "robocopy", "attrib", "title", "path", "pause", "exit", "goto", "assoc", "ftype"],
  ...["head", "tail", "wc", "grep", "egrep", "fgrep", "rg", "uniq", "cut", "tr", "printf", "touch", "test", "[", "[["],
  ...["true", "false", ":", "basename", "dirname", "realpath", "readlink", "diff", "cmp", "file", "stat", "du", "df"],
  ...["paste", "join", "comm", "nl", "tac", "rev", "fold", "expand", "column", "seq", "od", "xxd", "strings", "iconv"],
  ...["dos2unix", "unix2dos", "md5sum", "sha256sum", "sha1sum", "b2sum", "cksum", "zip", "unzip", "zipinfo", "gzip"],
  ...["gunzip", "export", "local", "read", "shift", "unset", "which", "whoami", "hostname", "uname", "locale", "jq"],
  ...["((", "wait", "trap", "declare", "typeset", "readonly", "return", "break", "continue"],
  ...["get-ciminstance", "gcim", "get-wmiobject", "gwmi", "get-nettcpconnection", "get-computerinfo"],
  ...["pdftotext", "pdftoppm", "pdftocairo", "pdfinfo", "pdfimages", "pdffonts", "tesseract"],
])
// Words that begin a sentence of the shell and not a command, by PowerShell and by the others.
const KEYWORDS = new Set([
  ...[
    "if",
    "elseif",
    "else",
    "foreach",
    "for",
    "while",
    "do",
    "until",
    "switch",
    "try",
    "catch",
    "finally",
    "function",
  ],
  ...[
    "filter",
    "param",
    "break",
    "continue",
    "begin",
    "process",
    "end",
    "in",
    "exit",
    "trap",
    "default",
    "enum",
    "class",
  ],
])
const SENTENCES = new Set(["done", "fi", "esac", "case", "for", "in", "select", "function", "}", "{", "]]", "))"])
// Words that stand before the command they run.
const BEFORE = new Set([
  ...["do", "then", "else", "elif", "if", "while", "until", "!", "time", "nice", "nohup", "command", "builtin", "call"],
  ...["timeout", "env"],
])
const SHELLS = new Set(["cmd", "powershell", "pwsh", "bash", "sh", "zsh", "dash"])
const MOVES = new Set(["cd", "chdir", "pushd", "push-location", "set-location", "sl"])
const BACK = new Set(["popd", "pop-location"])
const PYTHON = /^(?:pythonw?|pyw?)[\d.]*$/
const GIT = new Set([
  ...["status", "log", "diff", "show", "branch", "ls-files", "ls-tree", "rev-parse", "blame", "describe", "tag"],
  ...[
    "shortlog",
    "cat-file",
    "check-ignore",
    "config",
    "init",
    "add",
    "commit",
    "stash",
    "restore",
    "reset",
    "rm",
    "mv",
  ],
])
const PACKAGES = /^(?:list|show|freeze|check|--version|-V|config|debug)$/
/** The file types that start a program of their own, whatever they are called. */
const PROGRAM = /\.(?:bat|cmd|com|vbs|vbe|js|jse|wsf|wsh|hta|jar|msi|lnk|scr|pif|reg|cpl)$/i

// PowerShell's types that keep to values, files and pictures here.
const TYPES = [
  /^(?:string|char|byte|sbyte|bool|boolean|switch|void|object|array|hashtable|ordered|guid|uri|version|regex|math)$/,
  /^(?:u?int(?:16|32|64)?|u?short|u?long|single|float|double|decimal|bigint|numerics\.biginteger|intptr)$/,
  /^(?:datetime(?:offset|kind)?|timespan|timezoneinfo|dateonly|timeonly|dayofweek|convert|bitconverter|environment\w*)$/,
  /^(?:psobject|pscustomobject|psnoteproperty|console\w*|random|gc|exception|stringcomparison|stringsplitoptions|enum|nullable)$/,
  /^(?:xml|xmldocument|xml\.[\w.]+|text\.[\w.]+|globalization\.[\w.]+|collections\.[\w.]+|linq\.enumerable)$/,
  /^io\.(?:file|path|directory|fileinfo|directoryinfo|\w*stream|\w*reader|\w*writer|searchoption|file(?:mode|access|share|attributes)|seekorigin|compression\.[\w.]+)$/,
  /^(?:drawing\.[\w.]+|windows\.media\.\w+|windows\.media\.imaging\.\w+|web\.httputility|security\.cryptography\.\w+)$/,
  /^windows\.(?:media\.ocr|graphics\.imaging|storage|foundation|globalization|data\.pdf)(?:\.\w+)*$/,
  /^(?:threading\.(?:thread|tasks\.task)|diagnostics\.stopwatch|windowsruntimesystemextensions|midpointrounding)$/,
  /^(?:cmdletbinding|parameter|alias|validate\w+|allow\w+|outputtype|supportswildcards)$/,
  /^(?:management\.automation\.\w*(?:exception|preference|psobject|errorrecord)|\w*exception)$/,
]
/** Ways to a type or a method by its name in a text. */
const REFLECTS =
  /\.\s*(?:Assembly|GetMethods?|GetConstructors?|GetRuntimeMethods?|InvokeMember|CreateInstance|DynamicInvoke|DefineDynamic\w+)\b|\.\s*GetType\s*\(\s*[^)\s]/i
const COMPUTER =
  /^-(?:computername|cn|cimsession|session|uri|connectionuri|asjob|vmname|containerid|tosession|fromsession)$/i
const HOST = /^(?:\\\\|\/\/)(?![.?][\\/])[\w.$-]+[\\/]/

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
  ...["codecs", "mimetypes", "queue", "weakref", "zoneinfo", "gettext", "quopri", "filecmp", "fileinput", "linecache"],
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

  const shell = async (
    source: string,
    kind: Shell,
    start: string | undefined,
    depth = 0,
  ): Promise<string | undefined> => {
    if (depth > 8) return unknown("여러 겹으로 부르는 명령")
    const { commands, nested, documents, open, bare } = JabisuCommand.scan(source, { powershell: kind !== "posix" })
    if (open) return unknown("따옴표가 닫히지 않은 명령")
    if (kind === "powershell") {
      for (const [, name] of bare.matchAll(/\[\s*([A-Za-z_][\w.]*)/g)) {
        const type = name.toLowerCase().replace(/^system\./, "")
        if (!TYPES.some((known) => known.test(type))) return /^net\b/.test(type) ? INTERNET : unknown(`[${name}]`)
      }
      if (REFLECTS.test(bare)) return unknown("이름을 글로 찾아 쓰는 명령")
      // An XML document is read from an address as well as from a file.
      if (
        /\bxml\b|\bXmlDocument\b/i.test(bare) &&
        commands.some(({ words }) => words.some((word) => /^https?:/i.test(word) && !FORMATS.test(word)))
      )
        return INTERNET
    }
    const functions = new Set(
      [...source.matchAll(/(?:\bfunction\s+|(?:^|[\s;])(?=[\p{L}\w-]+\s*\(\)\s*\{))([\p{L}\w-]+)/gu)].map((match) =>
        match[1].toLowerCase(),
      ),
    )
    // What a variable was given, when it is one plain text given once.
    const given = new Map<string, string | undefined>()
    for (const { words, quoted } of commands) {
      const joined = /^\$([\p{L}\w]+)=(.*)$/su.exec(words[0] ?? "")
      const name = joined?.[1] ?? /^\$([\p{L}\w]+)$/u.exec(words[1] === "=" ? words[0] : "")?.[1]
      if (!name) continue
      const value = joined ? joined[2] : words[2]
      const plain = words.length === (joined ? 1 : 3) && quoted.has(joined ? 0 : 2) && !/[$\u0001]/.test(value ?? "")
      given.set(name.toLowerCase(), plain && !given.has(name.toLowerCase()) ? value : undefined)
    }
    const filled = (word: string) =>
      word.replace(/\$\{?([\p{L}\w]+)\}?/gu, (all, name: string) => given.get(name.toLowerCase()) ?? all)
    // A script written by the same command is not in its file yet.
    const written = new Set(
      commands.flatMap(({ words, writes }) =>
        [
          ...writes,
          ...(/^(?:set-content|out-file|add-content|tee-object|tee|copy-item|cp|copy|new-item|ni)$/i.test(
            words[0] ?? "",
          )
            ? words.slice(1)
            : []),
        ].map((file) => path.basename(filled(file)).toLowerCase()),
      ),
    )
    let folder = start

    /** A script's text by the name the command gives it, or why it cannot be told what it does. */
    const script = async (name: string): Promise<{ text: string; file: string } | { reason: string } | "ours"> => {
      const said = filled(name)
      const named = path.basename(said).toLowerCase()
      if (written.has(named) && !/[$\u0001%*]/.test(named)) {
        if (!documents.length) return { reason: unknown(said) }
        const text = documents.join("\n")
        scripts.push(text)
        return { text, file: path.resolve(folder ?? reader.directory, path.basename(said)) }
      }
      if (/[$\u0001%*]/.test(said)) return { reason: unknown(name.replaceAll("\u0001", "")) }
      if (folder === undefined && !path.isAbsolute(said)) return { reason: unknown(said) }
      const file = path.resolve(folder ?? reader.directory, said)
      if (reader.ours(file)) return "ours"
      const text = await load(file)
      seen.add(file.toLowerCase())
      return text === undefined ? { reason: unknown(said) } : { text, file }
    }

    const runPython = async (args: readonly string[]): Promise<string | undefined> => {
      const here = folder === undefined ? [] : [folder]
      for (let index = 0; index < args.length; index++) {
        const arg = args[index]
        if (/^(?:-V|--version|-h|--help)$/.test(arg)) return undefined
        if (/^-[WX]$/.test(arg)) {
          index++
          continue
        }
        const code = /^-[A-Za-z]*c([\s\S]*)$/.exec(arg)
        if (code && !arg.startsWith("--")) {
          const text = code[1] || (args[index + 1] ?? "")
          // What the shell puts into it is a value, not a part of the program.
          return python(filled(text).replaceAll("\u0001", ""), here)
        }
        if (arg === "-m") {
          const module = args[index + 1] ?? ""
          if (module === "pip") return PACKAGES.test(args[index + 2] ?? "") ? undefined : INTERNET
          if (/^(?:json\.tool|py_compile|compileall|tabnanny|calendar|base64|zipfile|venv)$/.test(module))
            return undefined
          const found = await script(`${module.replaceAll(".", "/")}.py`)
          if (found === "ours") return undefined
          return "reason" in found ? found.reason : python(found.text, [path.dirname(found.file), ...here])
        }
        if (arg === "-") break
        if (arg.startsWith("-")) continue
        const found = await script(arg)
        // 자비수's own helper fetches the packages for papers when it is told to.
        if (found === "ours") return args.slice(index + 1).some((item) => item === "install") ? INTERNET : undefined
        return "reason" in found ? found.reason : python(found.text, [path.dirname(found.file), ...here])
      }
      // Its program comes down the pipe or stands in the command.
      if (!documents.length) return unknown("흘려 넣은 글을 돌리는 파이썬")
      return python(documents.join("\n"), here)
    }

    const run = async (
      words: readonly string[],
      quoted: ReadonlySet<number>,
      called: boolean,
    ): Promise<string | undefined> => {
      const [head] = words
      if (head === undefined || /^[\u0002\u0003]$/.test(head)) return undefined
      const rest = (count: number, first?: string) =>
        run(
          [...(first === undefined ? [] : [first]), ...words.slice(count)],
          new Set([...quoted].map((at) => at - count + (first === undefined ? 0 : 1)).filter((at) => at >= 0)),
          false,
        )
      if (kind === "posix") {
        if (/^[A-Za-z_]\w*\+?=/.test(head)) return rest(1)
      } else if (!called) {
        // `$x = …`, `$x=…` and `Name = …` in a table: what is given is looked at.
        if (/^[-+*/%?]{0,2}=$/.test(words[1] ?? "")) return rest(2)
        const joined = /^(?:(?:\[[^\]=]*\])*\$[^=\u0001]*?|[\p{L}\w.-]+)[-+*/%]?=(?!=)([\s\S]*)$/u.exec(head)
        if (joined && !(kind === "cmd" && !head.startsWith("$"))) {
          if (quoted.has(0)) return undefined
          return joined[1] ? rest(1, joined[1]) : rest(1)
        }
        // A text, a value or a sum stands for itself.
        if (kind === "powershell" && quoted.has(0)) return undefined
        if (
          /^(?:[$@[(,!+\u0001]|\{\}|-(?:$|[\w($])|[-+]?(?:0x[\da-f]+|\d[\d.]*(?:e[+-]?\d+|[kmgt]b|[dl])?)(?:$|\.\.|[-+*/%,)\u0001]))/i.test(
            head,
          )
        )
          return undefined
      }
      const said = filled(head)
      if (/^[$\u0001]/.test(said)) return unknown(words.join(" ").replaceAll("\u0001", ""))
      if (said === "{}") return undefined
      if (said === "." || said === "source") return rest(1).then((reason) => reason)
      const name = JabisuCommand.nameOf(said)
      const args = words.slice(1)
      if (functions.has(name)) return undefined
      if (MOVES.has(name)) {
        const to = args.find((arg) => !arg.startsWith("-") && !/^\/d$/i.test(arg))
        if (to === undefined) return undefined
        const target = filled(to)
        folder =
          folder === undefined && !path.isAbsolute(target)
            ? undefined
            : /[$%\u0001]/.test(target)
              ? undefined
              : path.resolve(folder ?? "", target)
        return undefined
      }
      if (BACK.has(name)) {
        folder = start
        return undefined
      }
      if (kind === "powershell" && name === "return") return rest(1)
      if (kind === "powershell" && name === "throw") return undefined
      if (kind === "powershell" ? KEYWORDS.has(name) : kind === "posix" && SENTENCES.has(name)) return undefined
      if (kind === "cmd" && (name === "if" || name === "for" || name === "else")) return branch(name, args, rest)
      if (BEFORE.has(name)) {
        const at = args.findIndex((arg) => !/^(?:-.*|\d+[smhd]?|[A-Za-z_]\w*=.*)$/s.test(arg))
        return at === -1 ? undefined : rest(at + 1)
      }
      if (SHELLS.has(name)) return other(name, args)
      if (PYTHON.test(name) && !elsewhere(said)) return runPython(args.map(filled))
      if (/\.ps1$/i.test(said) || /\.(?:ba)?sh$/i.test(said)) {
        const found = await script(said)
        if (found === "ours") return undefined
        return "reason" in found
          ? found.reason
          : shell(found.text, /\.ps1$/i.test(said) ? "powershell" : "posix", folder, depth + 1)
      }
      if (PROGRAM.test(said) || elsewhere(said)) return unknown(said)
      if (args.some((arg) => COMPUTER.test(arg))) return INTERNET
      if (name === "git") {
        const verb = args.find((arg, index) => !arg.startsWith("-") && !/^-[cC]$/.test(args[index - 1] ?? ""))
        return verb === undefined || GIT.has(verb) ? undefined : INTERNET
      }
      if (/^pip3?$/.test(name)) return PACKAGES.test(args[0] ?? "") ? undefined : INTERNET
      // It loads a part of Windows by name; what is used of it is a type like any other.
      if (name === "add-type")
        return args.some((arg) => /^-(?:assemblyname|an?|as\w*)$/i.test(arg)) ? undefined : unknown("Add-Type")
      if (name === "new-object") {
        const type = filled(
          args.find((arg, index) => !arg.startsWith("-") && !/^-(?!typename)/i.test(args[index - 1] ?? "")) ?? "",
        )
        const known = type
          .toLowerCase()
          .replace(/^system\./, "")
          .replace(/[[\u0001(].*$/s, "")
        if (args.some((arg) => /^-com/i.test(arg)) || !TYPES.some((item) => item.test(known)))
          return /^net\./.test(known) ? INTERNET : unknown(`New-Object ${type}`)
        return undefined
      }
      if (QUIET.has(name)) return undefined
      // Any program of the PC may say what it is.
      if (args.length && !/[\\/]/.test(said) && args.every((arg) => /^--?(?:v|version|h|help|\?)$/i.test(arg)))
        return undefined
      return REACHES.test(name) ? INTERNET : unknown(said)
    }

    /** Whether a program is one in the 작업실 itself, which a paper may have come with, and not one of the PC's. */
    const elsewhere = (said: string) =>
      /[\\/]/.test(said) &&
      !/\.(?:ps1|py|(?:ba)?sh)$/i.test(said) &&
      inside(path.resolve(folder ?? reader.directory, said)) &&
      !reader.ours(path.resolve(folder ?? reader.directory, said))

    /** cmd has no word between a test and the command: `if exist a.txt type a.txt`, `for %f in (…) do type %f`. */
    const branch = (name: string, args: readonly string[], rest: (count: number) => Promise<string | undefined>) => {
      if (name === "else") return rest(1)
      if (name === "for") return args.includes("do") ? rest(args.indexOf("do") + 2) : Promise.resolve(undefined)
      let at = 0
      while (/^(?:\/i|not)$/i.test(args[at] ?? "")) at++
      at += /^(?:exist|defined|errorlevel|cmdextversion)$/i.test(args[at] ?? "") ? 2 : /==/.test(args[at] ?? "") ? 1 : 3
      return at >= args.length ? Promise.resolve(undefined) : rest(at + 1)
    }

    /** A shell in the shell. */
    const other = async (name: string, args: readonly string[]): Promise<string | undefined> => {
      const powershell = name === "powershell" || name === "pwsh"
      const into: Shell = powershell ? "powershell" : name === "cmd" ? "cmd" : "posix"
      if (powershell && args.some((arg) => /^-e(?:c|nc\w*)?$/i.test(arg))) return unknown("글자를 바꿔 숨긴 명령")
      const flag = args.findIndex((arg) =>
        name === "cmd" ? /^\/[ckr]$/i.test(arg) : powershell ? /^-c(?:o\w*)?$/i.test(arg) : /^-\w*c$/.test(arg),
      )
      if (flag >= 0) {
        const text = args
          .slice(flag + 1)
          .map((arg) => (args.length > flag + 2 && /\s/.test(arg) ? `"${arg}"` : arg))
          .join(" ")
        return shell(text.replaceAll("\u0001", ""), into, folder, depth + 1)
      }
      const file = args.findIndex((arg) => /^-f(?:ile)?$/i.test(arg))
      const named =
        file >= 0
          ? args[file + 1]
          : args.find((arg) => !arg.startsWith("-") && !/^(?:bypass|unrestricted|remotesigned|hidden)$/i.test(arg))
      if (named === undefined)
        return documents.length ? shell(documents.join("\n"), into, folder, depth + 1) : unknown(name)
      if (powershell && file < 0 && !/\.ps1$/i.test(named))
        return shell(
          args
            .filter((arg) => !arg.startsWith("-"))
            .join(" ")
            .replaceAll("\u0001", ""),
          into,
          folder,
          depth + 1,
        )
      const found = await script(named)
      if (found === "ours") return undefined
      return "reason" in found ? found.reason : shell(found.text, into, folder, depth + 1)
    }

    for (const { words, writes, quoted, called } of commands) {
      // What follows `-match` and the like is a pattern, in which a backslash is written twice.
      const pattern = (at: number) =>
        /^-[ci]?(?:not)?(?:match|like|replace|split|contains)$|^-pattern$/i.test(words[at - 1] ?? "")
      if ([...words.filter((_, at) => !pattern(at)), ...writes].some((word) => HOST.test(word) && !inside(word)))
        return ELSEWHERE
      const reason = await run(words, quoted, called)
      if (reason) return reason
    }
    for (const text of nested) {
      const reason = await shell(closed(text), kind === "cmd" ? "powershell" : kind, folder, depth + 1)
      if (reason) return reason
    }
    return undefined
  }

  const reason = await shell(command, reader.shell, reader.directory)
  return { ...(reason ? { reason } : {}), scripts }
}

/** What stands before the bracket that closes one opened before the text. */
function closed(text: string) {
  let depth = 0
  for (let index = 0; index < text.length; index++) {
    if (text[index] === "(") depth++
    if (text[index] === ")" && depth-- === 0) return text.slice(0, index)
  }
  return text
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
