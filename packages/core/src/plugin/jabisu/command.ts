export * as JabisuCommand from "./command.js"

import { FileAccess } from "../../file-access.js"

// Reads a command's text to tell whether it deletes, moves or overwrites files, or writes outside the 작업실. A list of
// text patterns did this first: it missed `rm<tab>a.txt` and `cd 바탕화면; 'x' > a.txt`, asked about `git commit -m "copy
// 문구 수정"`, and grew to over a thousand rules. What a program does by itself, such as `python a.py`, is not known here.

type Command = { words: string[]; writes: string[] }

export type Options = {
  readonly powershell: boolean
  /** The folder the command starts in. */
  readonly directory: string
  /** Whether a file, by its full path, is in the 작업실. */
  readonly inside: (file: string) => boolean
}

// Commands that delete, move or rename wherever they point, that write as `Set-Content` does, or that run a hidden text.
const ASKED = new Set([
  ...["remove-item", "rm", "rmdir", "rd", "del", "erase", "ri", "unlink", "shred", "truncate", "remove-itemproperty"],
  ...["move-item", "mv", "move", "mi", "rename-item", "ren", "rni"],
  ...["clear-content", "clc", "clear-item", "clear-recyclebin"],
  ...["set-content", "add-content", "out-file", "copy-item", "ac"],
  ...["invoke-expression", "iex"],
  ...["format-volume", "clear-disk", "diskpart", "mkfs"],
])
const SERVICES = new Set(["query", "queryex", "start", "stop", "config", "create", "delete", "qc", "failure"])

// Words that stand before a command, as in `do rm …` or `sudo rm …`.
const BEFORE = new Set([
  ...["do", "then", "else", "elif", "if", "while", "until", "!", "return", "try", "finally", "call"],
  ...["sudo", "env", "command", "builtin", "nohup", "time", "exec", "busybox", "winpty"],
])
// Commands that start another one given as their arguments.
const STARTERS = new Set(["xargs", "parallel", "start-process", "saps", "start", "schtasks", "forfiles", "wsl"])
const SHELLS = new Set(["cmd", "powershell", "pwsh", "bash", "sh", "zsh", "dash"])
const MOVES = new Set(["cd", "chdir", "pushd", "push-location", "set-location", "sl"])
const LANGUAGE = /^(?:python|py|node|bun|deno|ruby|perl|php)[\d.]*$/

// Commands that write to the last file named, to every file named, or into the folder they run in.
const LAST = new Set(["cp", "copy", "cpi", "xcopy", "install", "ln", "rsync", "scp", "compress-archive"])
const EVERY = new Set(["tee", "tee-object", "export-csv", "epcsv", "export-clixml", "touch", "mkdir", "md", "set-item"])
const UNPACK = new Set(["tar", "unzip", "expand-archive", "7z"])
const DOWNLOAD = new Set(["invoke-webrequest", "iwr", "curl", "wget", "start-bitstransfer"])
const TARGET = /^(?:-o|-c|-d|--output|--output-dir|--directory|--output-document|-outfile|-dest\w*)$/i

const METHODS = [
  /(?:::|\.)\s*\(?\s*(?:Delete(?:File|Folder|Directory)?|Move(?:To|File|Folder|Directory|Here))\s*\)?\s*(?:\(|\.\s*Invoke)/i,
  /::\s*Move\s*\(/i,
  /File\]\s*::\s*Replace\s*\(/i,
  /InvokeVerb\s*\(\s*(?:delete|cut)/i,
]
// Calls that write a file, with the arguments that may name it.
const WRITES = [
  /(?:File|Directory|FileSystem)\]\s*::\s*(?:Copy\w*|Create\w*|AppendText|OpenWrite|Open|WriteAll\w*|AppendAll\w*)\s*\(([^)]*)/gi,
  /(?:StreamWriter|FileStream)\]?(?:\s*::\s*new)?\s*\(?([^)]*)/gi,
  /\.\s*(?:CopyTo|CopyFile|CopyFolder|SaveAs\w*|SaveCopyAs|ExportAsFixedFormat)\s*\(([^)]*)/gi,
  /Namespace\s*\(([^)]*)\)\s*\.\s*CopyHere/gi,
]

// The same in a script given to Python or Node in the command itself.
const SCRIPT = [
  /\bos\s*\.\s*(?:remove|unlink|rmdir|removedirs|rename|renames|replace|truncate)\s*\(/,
  /\bshutil\s*\.\s*(?:rmtree|move)\s*\(/,
  /\bfrom\s+(?:os|shutil)\s+import\s+[^\n;]*\b(?:remove|unlink|rmdir|rename|replace|rmtree|move)\b/,
  /\.\s*(?:unlink|rmdir)(?:Sync)?\s*\(/,
  /\bPath\([^)]*\)\s*\.\s*(?:rename|replace)\s*\(/,
  /\b(?:rm|unlink|rmdir|rename|truncate)Sync\s*\(/,
  /\bfs\b[\w/'")\s]*(?:\.\s*promises\s*)?\.\s*(?:rm|rename|truncate)\s*\(/,
  /\(\s*['"]os['"]\s*\)\s*\.\s*(?:remove|unlink|rmdir|rename|replace)\s*\(/,
  /send2trash/,
]
const SCRIPT_RUNS = /\bsubprocess\b|\bos\s*\.\s*(?:system|popen)\b|child_process|\bBun\s*\.\s*(?:\$|spawn)/
const SCRIPT_WRITES =
  /(?:\b(open|copy|copy2|copyfile|copytree|unpack_archive|makedirs|savefig|(?:write|append|copy)File(?:Sync)?|mkdirSync)|\.\s*(?:save|to_excel|to_csv|to_json|to_html|extractall))\s*\(([^)]*)/g
const SCRIPT_PATHS = /(?:\bPath\(([^)]*)\)|\b(\w+))\s*\.\s*(?:write_text|write_bytes|mkdir|touch)\s*\(/g
const HOME = /GetFolderPath|expanduser|Path\s*\.\s*home|homedir|USERPROFILE/i
const TEMP = /^(?:\$\{?env:te?mp\b|%te?mp%|\$\{?TMPDIR\b|\/tmp(?:\/|$))/i
const NOWHERE = /^(?:\$null|nul|\/dev\/\w+)$/i

const POWERSHELL_TOKEN =
  /(?<text>@'\r?\n[\s\S]*?\n'@|@"\r?\n[\s\S]*?\n"@|'(?:[^']|'')*'|"(?:[^"`]|`[\s\S]|"")*")|(?<skip><#[\s\S]*?#>|(?<![^\s;|&(){}])#[^\n]*|`\r?\n|[ \t\r]+)|(?<write>(?:(?<![^\s;|&(){}])[\d*])?>{1,2}(?<stream>&\d)?)|(?<end>[;|&(){}\n])|(?<open>['"])|(?<plain>`[\s\S]|[^\s;|&(){}'"`>]+|[\s\S])/g
const POSIX_TOKEN =
  /(?<text>'[^']*'|"(?:[^"\\]|\\[\s\S])*")|(?<skip>(?<![^\s;|&(){}`])#[^\n]*|\\\r?\n|[ \t\r]+)|(?<write>(?:(?<![^\s;|&(){}`])[\d&])?>{1,2}\|?(?<stream>&\d)?)|(?<read><{1,3})|(?<end>[;|&(){}`\n])|(?<open>['"])|(?<plain>\\[\s"']|[^\s;|&(){}'"`><\\]+|[\s\S])/g
const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_][\w.-]*)\1([^\n]*)\n([\s\S]*?)(?:\n[ \t]*\2(?=\s|$)|$)/g

/** A command's name without its folder, `.exe` or the `@` of a batch file, and without a switch written onto it. */
function nameOf(word: string) {
  const switched = /^@?(del|erase|rd|rmdir|move|ren|copy|xcopy)\//i.exec(word)
  if (switched) return switched[1].toLowerCase()
  return (word.split(/[\\/]/).at(-1) ?? "")
    .replace(/^@/, "")
    .replace(/\.(?:exe|com|cmd|bat)$/i, "")
    .toLowerCase()
}

/** Whether any word anywhere is a command that asks, for a text whose parts are not known to be commands or data. */
const loose = (text: string) => text.split(/[^\p{L}\p{N}_.\-\\/@]+/u).some((word) => word && ASKED.has(nameOf(word)))

function scan(source: string, powershell: boolean) {
  const documents: string[] = []
  const text = powershell
    ? source
    : source.replace(HEREDOC, (_, _quote, _end, line: string, body: string) => {
        documents.push(body)
        return `${line}\n`
      })
  const commands: Command[] = []
  const nested: string[] = []
  // Quoted texts with a space in them, taken out of `code` so what they say is not read as calls.
  const quoted: string[] = []
  let command: Command = { words: [], writes: [] }
  let word: string | undefined
  let into: "words" | "writes" | "nothing" = "words"
  let code = ""
  let open = false

  const endWord = () => {
    if (word === undefined) return
    if (into !== "nothing") command[into].push(word)
    word = undefined
    into = "words"
  }
  const end = () => {
    endWord()
    into = "words"
    if (command.words.length > 0 || command.writes.length > 0) commands.push(command)
    command = { words: [], writes: [] }
  }

  for (const { groups } of text.matchAll(powershell ? POWERSHELL_TOKEN : POSIX_TOKEN)) {
    if (!groups) continue
    if (groups.text !== undefined) {
      const here = groups.text.startsWith("@")
      const double = groups.text[here ? 1 : 0] === '"'
      const raw = here ? groups.text.slice(2, -2).trim() : groups.text.slice(1, -1)
      const content = here ? raw : raw.replaceAll(double ? '""' : "''", double ? '"' : "'")
      if (here || content.includes("\n")) documents.push(content)
      if (double) {
        nested.push(...content.split("$(").slice(1))
        if (!powershell) nested.push(...content.split("`").filter((_, index) => index % 2 === 1))
      }
      word = (word ?? "") + content
      code += /\s/.test(content) ? `"\0${quoted.push(content) - 1}\0"` : content
      continue
    }
    if (groups.skip !== undefined) {
      endWord()
      code += " "
      continue
    }
    if (groups.write !== undefined || groups.read !== undefined) {
      endWord()
      into = groups.stream ? "words" : groups.read ? "nothing" : "writes"
      code += " "
      continue
    }
    if (groups.end !== undefined) {
      end()
      code += groups.end
      continue
    }
    if (groups.open !== undefined) open = true
    const plain = groups.open ?? groups.plain
    word = (word ?? "") + (powershell && plain.length === 2 && plain[0] === "`" ? plain[1] : plain)
    code += plain
  }
  end()

  return {
    commands,
    nested,
    documents,
    open,
    code,
    restore: (value: string) => value.replace(/\0(\d+)\0/g, (_, index) => quoted[Number(index)]),
  }
}

/** Whether a command would delete, move or overwrite files, or write a file outside the 작업실. */
export function changes(source: string, options: Options): boolean {
  const { commands, nested, documents, open, code, restore } = scan(source, options.powershell)
  let folder = options.directory
  // Set once the command goes to a folder outside whose path only the shell knows.
  let away = false

  // What each variable was given, in the shell and in a script inside the command.
  const given = new Map<string, string[]>()
  for (const [, name, value] of source.matchAll(/(?:\$|\b)(\w+)\s*=(?!=)\s*([^;\n]+)/g))
    given.set(name.toLowerCase(), [...(given.get(name.toLowerCase()) ?? []), value])

  const outside = (value: string, depth = 0): boolean => {
    if (NOWHERE.test(value) || TEMP.test(value) || /^[a-z][a-z+.-]+:\/\//i.test(value)) return false
    if (HOME.test(value) || /^(?:\$\{?(?:HOME\b|env:)|%\w+%)/i.test(value)) return true
    const here = value.replace(/^\$(?:PWD\b|\{PWD\}|\(pwd\))[\\/]?/i, "./")
    const variable = /^\$\{?(\w+)/.exec(here)
    if (variable) return holds(variable[1], depth)
    const file = FileAccess.resolvePath(folder, here)
    if (away && file !== FileAccess.resolvePath("/", here)) return true
    return !options.inside(file)
  }
  // Whether a variable was given a place outside, itself or through another variable.
  const holds = (name: string, depth: number): boolean =>
    depth < 5 && (given.get(name.toLowerCase()) ?? []).some((value) => names(value, depth + 1))
  // Whether an expression, such as a call's arguments, names a place outside.
  const names = (expression: string, depth = 0): boolean => {
    if (HOME.test(expression)) return true
    const literals = Array.from(expression.matchAll(/(["'])(.*?)\1/g), (match) => match[2])
    const bare = expression.replace(/(["'])(.*?)\1/g, (_, _quote, value: string) =>
      Array.from(value.matchAll(/\{(\w+)|\$(\w+)/g), (match) => match[1] ?? match[2]).join(" "),
    )
    return (
      literals.some((value) => outside(value, depth)) ||
      bare.split(/[\s,+()[\]]+/).some((value) => {
        if (/^(?:\$\{?(?:HOME\b|env:)|~|[a-z]:[\\/]|[\\/]{2}|\.\.[\\/])/i.test(value)) return outside(value, depth)
        const name = /^\$?([a-z_]\w*)/i.exec(value)
        return name !== null && holds(name[1], depth)
      })
    )
  }

  const script = (text: string): boolean => {
    if (SCRIPT.some((pattern) => pattern.test(text))) return true
    if (SCRIPT_RUNS.test(text) && loose(text)) return true
    const moved = Array.from(text.matchAll(/\bchdir\s*\(([^)]*)/g)).some((match) => names(match[1]))
    return (
      Array.from(text.matchAll(SCRIPT_WRITES)).some(([, call, args]) => {
        if (call === "open" && !/,\s*(?:mode\s*=\s*)?['"][^'"]*[wax+]/.test(args)) return false
        const parts = args.split(",")
        return moved || names(call && /^copy/.test(call) ? (parts[1] ?? "") : parts[0])
      }) || Array.from(text.matchAll(SCRIPT_PATHS)).some(([, file, name]) => moved || names(file ?? name))
    )
  }

  const within = (text: string, powershell: boolean) =>
    changes(text, { ...options, powershell, directory: away ? "//outside/folder" : folder })

  const judge = (all: string[]): boolean => {
    // `$x = Remove-Item …`, `$x=…` and `x=1 rm …` run the command after them.
    const words = all[0]?.startsWith("$") && /^[+]?=$/.test(all[1] ?? "") ? all.slice(2) : all
    const assigned = /^\$?[\w:]+\+?=(.*)$/.exec(words[0] ?? "")
    if (assigned) return judge([...(options.powershell && assigned[1] ? [assigned[1]] : []), ...words.slice(1)])
    if (words.length === 0) return false

    const name = nameOf(words[0])
    const args = words.slice(1)
    if (BEFORE.has(name))
      return judge(
        args.slice(
          Math.max(
            0,
            args.findIndex((arg) => !arg.startsWith("-")),
          ),
        ),
      )
    if (ASKED.has(name) || name.startsWith("mkfs.")) return true

    const has = (pattern: RegExp) => args.some((arg) => pattern.test(arg))
    if (name === "sc") return !/\.exe$/i.test(words[0]) && !SERVICES.has((args[0] ?? "").toLowerCase())
    if (name === "format") return has(/^[a-z]:/i)
    if (name === "reg" || name === "vssadmin") return /^delete$/i.test(args[0] ?? "")
    if (name === "cipher") return has(/^\/w/i)
    if (name === "fsutil") return has(/^(?:setzerodata|delete\w*)$/i)
    if (name === "git") {
      const verb = args.findIndex((arg, index) => !arg.startsWith("-") && !/^-[cC]$/.test(args[index - 1] ?? ""))
      const rest = args.slice(verb + 1)
      const given = (...flags: string[]) => rest.some((arg) => flags.includes(arg))
      if (["clean", "rm", "mv"].includes(args[verb])) return !given("-n", "--dry-run", "--cached")
      if (args[verb] === "restore") return !given("--staged", "-S") || given("--worktree", "-W")
      if (args[verb] === "reset") return given("--hard")
      if (args[verb] === "checkout") return given("--", ".", "-f", "--force")
      return args[verb] === "stash" && given("drop", "clear")
    }
    if (name === "find" && has(/^-delete$/)) return true
    if (name === "find") return args.some((arg, index) => /^-(?:exec|ok)/.test(arg) && judge(args.slice(index + 1)))
    if (["%", "foreach", "foreach-object"].includes(name) && has(/^(?:Delete|MoveTo)$/i)) return true
    if (STARTERS.has(name)) return loose(args.join(" "))
    if (SHELLS.has(name)) {
      const powershell = name === "powershell" || name === "pwsh"
      if (powershell && has(/^-e(?:c|nc\w*)?$/i)) return true
      const flag = args.findIndex((arg) =>
        name === "cmd" ? /^\/[ckr]$/i.test(arg) : powershell ? /^-c(?:o\w*)?$/i.test(arg) : /^-\w*c$/.test(arg),
      )
      // `cmd` takes a quote right after a command too, as in `del"a.txt"`.
      if (flag >= 0)
        return within(
          args
            .slice(flag + 1)
            .join(" ")
            .replace(/\b(del|erase|rd|rmdir)(?=")/gi, "$1 "),
          powershell,
        )
      if (powershell && !has(/^-f/i)) return within(args.filter((arg) => !arg.startsWith("-")).join(" "), true)
      return documents.some((text) => within(text, powershell))
    }

    if (MOVES.has(name)) {
      const to = args.find((arg) => !arg.startsWith("-") && !/^\/d$/i.test(arg))
      if (to === undefined) return false
      const left = outside(to)
      if (/^[$%]/.test(to)) away = left
      else {
        away = left && away
        folder = FileAccess.resolvePath(folder, to)
      }
      return false
    }

    const windows = /^\/[a-z]+(?::\S*)?$/i
    const files = args.filter((arg) => !arg.startsWith("-") && (name === "cp" || !windows.test(arg)))
    const targets = args.filter((_, index) => TARGET.test(args[index - 1] ?? ""))
    if (name === "robocopy") return !has(/^\/L$/i) && (has(/^\/(?:mir|purge|mov|move)$/i) || outside(files[1] ?? "."))
    if (name === "new-item" || name === "ni")
      return (has(/^-f(?:orce)?$/i) && !has(/^(?:directory|container)$/i)) || files.some((file) => outside(file))
    if (name === "rsync" && has(/^--(?:delete|remove-source-files)/)) return true
    if (name === "dd") return args.some((arg) => arg.startsWith("of=") && outside(arg.slice(3)))
    if ((name === "sed" || name === "perl") && has(/^-\w*i/)) return files.some((file) => outside(file))
    if (LAST.has(name))
      return [...targets, ...(targets.length === 0 ? [files.length > 1 ? files.at(-1)! : "."] : [])].some((file) =>
        outside(file),
      )
    if (EVERY.has(name)) return files.some((file) => outside(file))
    if (name === "tar" && /^-?-?c/.test(args[0] ?? "")) return files.some((file) => outside(file))
    if (UNPACK.has(name)) {
      const to = targets.length > 0 ? targets : name === "expand-archive" && files.length > 1 ? [files[1]] : ["."]
      return to.some((file) => outside(file))
    }
    if (DOWNLOAD.has(name)) return targets.some((file) => outside(file))
    if (LANGUAGE.test(name)) return [args.join("\n"), ...documents].some(script)
    return false
  }

  return (
    commands.some((command) => judge(command.words) || command.writes.some((file) => outside(file))) ||
    nested.some((text) => within(text, options.powershell)) ||
    METHODS.some((pattern) => pattern.test(code)) ||
    WRITES.some((pattern) => Array.from(code.matchAll(pattern)).some((match) => writesOutside(restore(match[1])))) ||
    // `& $name …` and `& (Get-Command …)` run a command the text names elsewhere, and a text whose quotes do not close
    // was not read right.
    ((open || /&\s*[$(]/.test(code)) && loose(source))
  )

  // An argument in `code` has lost its quotes when it has no space, so it is read as a word and as an expression.
  function writesOutside(args: string) {
    return args.split(",").some((arg) => {
      const word = arg.trim().replace(/^["'](.*)["']$/, "$1")
      return word !== "" && (HOME.test(word) || outside(word))
    })
  }
}
