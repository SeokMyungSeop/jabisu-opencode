export * as JabisuCommand from "./command.js"

import { FileAccess } from "../../file-access.js"

// Reads a command's text to tell whether it deletes, moves or overwrites files, or writes outside the 작업실. A list of
// text patterns did this first: it missed `rm<tab>a.txt` and `cd 바탕화면; 'x' > a.txt`, asked about `git commit -m "copy
// 문구 수정"`, and grew to over a thousand rules. What a program does by itself, such as `python a.py`, is not known here.

/** `quoted` are the places of the words written with a quoted text in them, and `called` ones PowerShell runs with `&`. */
export type Command = { words: string[]; writes: string[]; quoted: Set<number>; called: boolean }

export type Options = {
  readonly powershell: boolean
  /** The folder the command starts in. */
  readonly directory: string
  /** Whether a file, by its full path, is in the 작업실. */
  readonly inside: (file: string) => boolean
  /** The text is for `cmd`, which is split into words as PowerShell's is: a backslash is only a folder's. */
  readonly cmd?: boolean
  /** Files in the 작업실 are kept as they were, so writing over one there is no loss; deleting and moving still are. */
  readonly kept?: boolean
  /** What a script deletes or moves is held to what is its own while it runs, so only where it writes is looked at. */
  readonly held?: boolean
  /** The texts of the scripts it runs, for one who has read them; without them, what a script does is not known here. */
  readonly scripts?: readonly string[]
}

// Commands that delete, move or rename wherever they point, that write as `Set-Content` does, or that run a hidden text.
const ASKED = new Set([
  ...["remove-item", "rm", "rmdir", "rd", "del", "erase", "ri", "unlink", "shred", "truncate", "remove-itemproperty"],
  ...["rimraf", "del-cli", "trash", "trash-put", "sdelete"],
  ...["move-item", "mv", "move", "mi", "rename-item", "ren", "rename", "rni"],
  ...["clear-content", "clc", "clear-item", "clear-recyclebin"],
  ...["set-content", "add-content", "out-file", "copy-item", "ac"],
  ...["invoke-expression", "iex"],
  ...["format-volume", "clear-disk", "diskpart", "mkfs"],
])
// Those of them that only write: to the first file named, or to the last one when they copy.
const OVERWRITES = new Set(["set-content", "add-content", "out-file", "ac", "copy-item"])
// The switches of those that stand alone.
const ALONE = /^-(?:force|append|noclobber|nonewline|passthru|recurse|container|asbytestream|verbose|debug)$/i
const SERVICES = new Set(["query", "queryex", "start", "stop", "config", "create", "delete", "qc", "failure"])

// Words that stand before a command, as in `do rm …`, `sudo rm …`, `timeout 10 rm …` or `npx rimraf …`.
const BEFORE = new Set([
  ...["do", "then", "else", "elif", "if", "while", "until", "!", "return", "try", "finally", "call"],
  ...["sudo", "gsudo", "doas", "env", "command", "builtin", "nohup", "time", "exec", "busybox", "winpty"],
  ...["timeout", "nice", "ionice", "stdbuf", "setsid", "npx", "bunx", "uvx", "shx"],
])
const RUNS = /^(?:(?:uv|poetry|pipenv|pdm|hatch|conda|mamba) run|(?:npm|pnpm|yarn|bun) (?:exec|dlx|x))$/
// Their switches that take a value.
const VALUED =
  /^(?:-[nupks]|--(?:name|prefix|user|project|with|python|from|package|directory|signal|kill-after|env-file))$/
// Commands that start another one given as their arguments.
const STARTERS = new Set(["xargs", "parallel", "start-process", "saps", "start", "schtasks", "forfiles", "wsl"])
const ALIASES = new Set(["set-alias", "new-alias", "sal", "nal", "alias"])
const SHELLS = new Set(["cmd", "powershell", "pwsh", "bash", "sh", "zsh", "dash"])
const MOVES = new Set(["cd", "chdir", "pushd", "push-location", "set-location", "sl"])
const LANGUAGE = /^(?:pythonw?|pyw?|node|bun|deno|tsx|ts-node|ruby|perl|php)[\d.]*$/
const PROGRAM = /(?<![\w-])(?:python[\d.]*|py|node|bun|deno)(?:\.exe)?(?![\w-])/i
/**
 * A program may name a file by the numbers of its letters, as one model does with Korean ones: `'\uc608\uc0b0.csv'` is
 * no place at the root of a drive.
 */
const spelled = (text: string) =>
  text.replace(/(?<=['"]|\\u[0-9a-f]{4}|[^\s\\/.:'"])\\u([0-9a-f]{4})/gi, (all, code) =>
    Number.parseInt(code, 16) >= 0x80 ? String.fromCharCode(Number.parseInt(code, 16)) : all,
  )

// Commands that write to the last file named, to every file named, or into the folder they run in.
const LAST = new Set([
  ...["cp", "copy", "cpi", "xcopy", "install", "ln", "rsync", "scp", "compress-archive"],
  ...["ffmpeg", "magick", "convert", "ditto"],
])
const EVERY = new Set(["tee", "tee-object", "epcsv", "touch", "mkdir", "md", "set-item", "start-transcript"])
const UNPACK = new Set(["tar", "unzip", "expand-archive"])
const DOWNLOAD = new Set(["invoke-webrequest", "iwr", "curl", "wget", "start-bitstransfer"])
// Commands whose `-o` or `-d` does not name a file to write.
const READERS = new Set(["grep", "egrep", "fgrep", "rg", "ls", "ps", "ssh", "findstr", "select-string", "sls"])
const TARGET =
  /^(?:-[ocd]|--(?:[a-z]+-)?(?:output|out|dest(?:ination)?|target)(?:-?(?:dir|directory|file|document|path))?|--directory|--directory-prefix|-out(?:file|put\w*)|-dest\w*)$/i

const METHODS = [
  /(?:::|\.)\s*\(?\s*(?:Delete(?:File|Folder|Directory)?|Move(?:To|File|Folder|Directory|Here))\s*\)?\s*(?:\(|\.\s*Invoke)/i,
  /::\s*Move\s*\(/i,
  /File\]\s*::\s*Replace\s*\(/i,
  /InvokeVerb\s*\(\s*(?:delete|cut)/i,
  /::\s*Rename(?:File|Directory)\s*\(/i,
]
// A row, a slide or a paragraph deleted in an open document is no file.
const IN_DOCUMENT =
  /\b(?:Rows|Columns|Cells|Range|Sheets|Worksheets|Slides|Shapes|Paragraphs|Tables|Bookmarks|Comments|Hyperlinks|Sections)\b(?:\s*\([^()]*\))?(?:\s*\.\s*\w+(?:\([^()]*\))?){0,3}\s*\.\s*Delete\s*\(/gi
// Text run as a command, read whole when it names one that asks.
const RUNS_TEXT = /&\s*[$(]|InvokeScript\s*\(|\[scriptblock\]\s*::\s*Create\s*\(/i
// Calls that write a file, with which of their arguments name it.
const WRITES: [RegExp, number[]][] = [
  [/(?:File|Directory|FileSystem)\]\s*::\s*Copy\w*\s*\(/gi, [1]],
  [/(?:File|Directory|FileSystem)\]\s*::\s*(?:Create\w*|AppendText|OpenWrite|WriteAll\w*|AppendAll\w*)\s*\(/gi, [0]],
  [/ZipFile\]\s*::\s*(?:ExtractToDirectory|CreateFromDirectory)\s*\(/gi, [1]],
  [/\.\s*(?:CopyFile|CopyFolder|DownloadFile)\s*\(/gi, [1]],
  [/\.\s*(?:CopyTo|Save|SaveAs\w*|SaveCopyAs|SaveToFile|CreateTextFile|CreateFolder|CreateShortcut)\s*\(/gi, [0]],
  [/\.\s*ExportAsFixedFormat\d?\s*\(/gi, [0, 1]],
  [/\$\w+\s*::\s*(?:WriteAll\w*|AppendAll\w*)\s*\(/gi, [0]],
  [/StreamWriter\]?(?:\s*::\s*new)?\s*\(/gi, [0]],
  [/\bNamespace\s*\((?=[^\n]*CopyHere)/gi, [0]],
]
// These read when their third argument says so.
const OPENS = /(?:File\]\s*::\s*Open|FileStream\]?(?:\s*::\s*new)?)\s*\(/gi

// The same in a script given to Python or Node in the command itself.
const SCRIPT = [
  /\bos\s*\.\s*(?:remove|unlink|rmdir|removedirs|rename|renames|replace|truncate)\s*\(/,
  /\bshutil\s*\.\s*(?:rmtree|move)\s*\(/,
  /\bfrom\s+(?:os|shutil)\s+import\s+[^\n;]*\b(?:remove|unlink|rmdir|rename|replace|rmtree|move)\b/,
  /\.\s*(?:unlink|rmdir)(?:Sync)?\s*\(/,
  /\b(?:rm|unlink|rmdir|rename|truncate)Sync\s*\(/,
  /\bfs\b[\w/'")\s-]*(?:\.\s*promises\s*)?\.\s*(?:rm|rename|truncate|remove|move|emptyDir)(?:Sync)?\s*\(/,
  /\bBun\s*\.\s*file\s*\([^)]*\)\s*\.\s*(?:delete|unlink)\s*\(/,
  /\{[^{}]*\b(?:rm|unlink|rmdir|rename|truncate)\b[^{}]*\}\s*(?:=\s*(?:await\s+)?(?:require|import)\s*\(|from)\s*['"](?:node:)?fs\b/,
  /\(\s*['"]os['"]\s*\)\s*\.\s*(?:remove|unlink|rmdir|rename|replace)\s*\(/,
  /\bDeno\s*\.\s*(?:remove|rename)(?:Sync)?\s*\(/,
  /\bFile(?:Utils)?\s*\.\s*(?:delete|unlink|rename|rm\w*|mv|move|remove\w*)\b/,
  /send2trash/,
]
// Perl and PHP call these by name alone.
const PLAIN_SCRIPT = /\b(?:unlink|rmdir|rename|rmtree)\b/
const SCRIPT_RUNS = /\bsubprocess\b|\bos\s*\.\s*(?:system|popen)\b|child_process|\bBun\s*\.\s*(?:\$|spawn)/
// Other names a script gives a module: `import os as o`, `const fsp = require("fs/promises")`, `import("fs").then((m) =>`.
const RENAMED = [
  /\bimport\s+(?<module>os|shutil|pathlib|subprocess)\s+as\s+(?<name>\w+)/g,
  /\b(?:const|let|var)\s+(?<name>\w+)\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*['"](?:node:)?(?<module>fs)\b/g,
  /\bimport\s+(?:\*\s*as\s+)?(?<name>\w+)\s+from\s*['"](?:node:)?(?<module>fs)\b/g,
  /\{\s*promises\s*:\s*(?<name>\w+)\s*\}\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*['"](?:node:)?(?<module>fs)\b/g,
  /\bimport\s*\(\s*['"](?:node:)?(?<module>fs)\b[^)]*\)\s*\.\s*then\s*\(\s*\(?\s*(?<name>\w+)/g,
]
const PATHS = /\bPath\b|\b(?:iterdir|glob|scandir)\s*\(/
const SCRIPT_RENAME = /\.\s*(rename|replace)\s*\(/g
// Calls that write to their first argument, or to the second when the name says they copy.
const SCRIPT_WRITES =
  /(?:\b(open|copy|copy2|copyfile|copytree|cp|cpSync|copyFile(?:Sync)?|urlretrieve|unpack_archive|make_archive|makedirs|mkdir|mkdirSync|savefig|ZipFile|ExcelWriter|Canvas|SaveAs\d?|savetxt|imwrite|imsave|toFile|link|symlink|xlsxwriter\s*\.\s*Workbook|(?:write|append)File(?:Sync)?|createWriteStream|file_put_contents|Bun\s*\.\s*write)|\.\s*(?:save|to_excel|to_csv|to_json|to_html|to_xml|to_markdown|to_parquet|to_pickle|write_html|write_image|output|extractall))\s*\(/g
const SECOND = /^(?:cop|cp|urlretrieve|link|symlink)/
const SCRIPT_PATHS = /\.\s*(write_text|write_bytes|mkdir|touch|open)\s*\(/g
const WRITING = /^(?:mode\s*=\s*)?[a-z]*(['"])[^'"]*[wax+]/i

const HOME = /GetFolderPath|SpecialFolders|expanduser|Path\s*\.\s*home|homedir|USERPROFILE|environ\W+(?:get\W+)?HOME\b/i
// The folder above the one the command runs in.
const ABOVE =
  /(?:\$PWD\b|\bpwd\b|Get-Location|Get-Item\s+\.)[^;\n]{0,80}(?:-Parent\b|\.Parent\b)|dirname\(\s*os\.getcwd|\bcwd\(\)\s*\.\s*parent\b/i
const TEMP = /^(?:\$\{?env:te?mp\b|%te?mp%|\$\{?TMPDIR\b|\/tmp(?:\/|$))/i
const NOWHERE = /^(?:\$null|nul|\/dev\/\w+)$/i
// A file's own name, which says nothing of the folder it is in.
const LEAF =
  /\bSplit-Path\b[^()|;]{0,300}-Leaf\b|\b(?:GetFileName(?:WithoutExtension)?|GetExtension|basename)\s*\((?:[^()]|\([^()]*\))*\)|(?<![$\w.])[$\w]+(?:\.\w+)*\.(?:Name|BaseName|Extension|stem|suffix)\b(?!\s*\()/gi

// What stands in a word for a value in brackets, with the text in them after it.
const VALUE = "\u0001"
// A subshell starts or ends here: going to another folder inside it does not last.
const ENTER = "\u0002"
const LEAVE = "\u0003"

const POWERSHELL_TOKEN =
  /(?<text>@'\r?\n[\s\S]*?\n'@|@"\r?\n[\s\S]*?\n"@|'(?:[^']|'')*'|"(?:[^"`]|`[\s\S]|"")*")|(?<skip><#[\s\S]*?#>|(?<![^\s;|&(){}])#[^\n]*|`\r?\n|[ \t\r]+)|(?<write>(?:(?<![^\s;|&(){}])[\d*])?>{1,2}(?<stream>&\d)?)|(?<end>[;|&(){}\n])|(?<open>['"])|(?<plain>\$\{[^}\n]*\}|`[\s\S]|[^\s;|&(){}'"`>$]+|[\s\S])/g
const POSIX_TOKEN =
  /(?<text>'[^']*'|"(?:[^"\\]|\\[\s\S])*")|(?<skip>(?<![^\s;|&(){}`])#[^\n]*|\\\r?\n|[ \t\r]+)|(?<write>(?:(?<![^\s;|&(){}`])[\d&])?>{1,2}\|?(?<stream>&\d)?)|(?<read><{1,3})|(?<end>[;|&(){}`\n])|(?<open>['"])|(?<plain>\$\{[^}\n]*\}|\\[\s"';&|(){}]|[^\s;|&(){}'"`><\\$]+|[\s\S])/g
const HEREDOC = /<<-?\s*(['"]?)([A-Za-z_][\w.-]*)\1([^\n]*)\n([\s\S]*?)(?:\n[ \t]*\2(?=\s|$)|$)/g

/** A command's name without its folder, `.exe` or the `@` of a batch file, and without a switch written onto it. */
export function nameOf(word: string) {
  const switched = /^@?(del|erase|rd|rmdir|move|ren|copy|xcopy)\//i.exec(word)
  if (switched) return switched[1].toLowerCase()
  return (word.split(VALUE)[0].split(/[\\/]/).at(-1) ?? "")
    .replace(/^@/, "")
    .replace(/\.(?:exe|com|cmd|bat)$/i, "")
    .toLowerCase()
}

/** Whether any word anywhere is a command that asks, for a text whose parts are not known to be commands or data. */
const loose = (text: string) => text.split(/[^\p{L}\p{N}_.\-\\/@]+/u).some((word) => word && ASKED.has(nameOf(word)))

// How far from a call its arguments and what it is called on are read. A name is near; a file's whole text may follow it.
const NEAR = 2_000

/** The arguments of the call whose bracket opens at `open`, each as it is written. */
function argumentsAt(whole: string, open: number) {
  const text = whole.slice(0, open + NEAR)
  const found: string[] = []
  let depth = 0
  let start = open + 1
  for (let index = open; index < text.length; index++) {
    const letter = text[index]
    if (letter === "'" || letter === '"') {
      const close = text.indexOf(letter, index + 1)
      if (close === -1) break
      index = close
    } else if ("([{".includes(letter)) depth++
    else if (")]}".includes(letter)) {
      if (--depth === 0) return [...found, text.slice(start, index).trim()]
    } else if (letter === "," && depth === 1) {
      found.push(text.slice(start, index).trim())
      start = index + 1
    }
  }
  return [...found, text.slice(start).trim()]
}

/** The value given at `start`: to the end of its line, or to where a bracket opened in it closes. */
function valueAt(whole: string, start: number) {
  const text = whole.slice(start, start + NEAR)
  let depth = 0
  for (let index = 0; index < text.length; index++) {
    const letter = text[index]
    if (letter === "'" || letter === '"') {
      const close = text.indexOf(letter, index + 1)
      const line = text.indexOf("\n", index)
      if (close !== -1 && (line === -1 || close < line)) index = close
    } else if ("([{".includes(letter)) depth++
    else if (")]}".includes(letter) && --depth < 0) return text.slice(0, index)
    else if (depth === 0 && (letter === ";" || letter === "\n")) return text.slice(0, index)
  }
  return text
}

/** What a method is called on, for the dot at `dot`: `(desk / "a.txt")` in `(desk / "a.txt").write_text(…)`. */
function receiverAt(text: string, dot: number) {
  let index = dot
  const first = Math.max(0, dot - NEAR)
  while (index > first) {
    const letter = text[index - 1]
    if (/[\w.]/.test(letter)) index--
    else if (letter === ")" || letter === "]") {
      let depth = 0
      do {
        index--
        if (")]".includes(text[index])) depth++
        else if ("([".includes(text[index])) depth--
      } while (index > first && depth > 0)
    } else break
  }
  return text.slice(index, dot)
}

/** A command's text cut into the commands in it, with what stands in brackets as commands of their own. */
export function scan(source: string, options: Pick<Options, "powershell">) {
  const { powershell } = options
  const documents: string[] = []
  const text = powershell
    ? source
    : source.replace(HEREDOC, (_, _quote, _end, line: string, body: string) => {
        documents.push(body)
        return `${line}\n`
      })
  const commands: Command[] = []
  const nested: string[] = []
  // Quoted texts that are more than a word, taken out of `code` so what they say is not read as calls.
  const quoted: string[] = []
  const outer: {
    command: Command
    word: string | undefined
    asText: boolean
    into: typeof into
    start: number
    bracket: string
  }[] = []
  const fresh = (called = false): Command => ({ words: [], writes: [], quoted: new Set(), called })
  let command = fresh()
  let word: string | undefined
  let asText = false
  let into: "words" | "writes" | "nothing" = "words"
  let code = ""
  // The same without what any quoted text says.
  let bare = ""
  let open = false

  const endWord = () => {
    if (word === undefined) return
    if (into === "words" && asText) command.quoted.add(command.words.length)
    if (into !== "nothing") command[into].push(word)
    word = undefined
    asText = false
    into = "words"
  }
  const end = (called = false) => {
    endWord()
    into = "words"
    if (command.words.length > 0 || command.writes.length > 0) commands.push(command)
    command = fresh(called)
  }
  const subshell = (mark: string) => {
    if (!powershell) commands.push({ ...fresh(), words: [mark] })
  }

  for (const { groups, index } of text.matchAll(powershell ? POWERSHELL_TOKEN : POSIX_TOKEN)) {
    if (!groups) continue
    if (groups.text !== undefined) {
      const here = groups.text.startsWith("@")
      const double = groups.text[here ? 1 : 0] === '"'
      const raw = here ? groups.text.slice(2, -2).trim() : groups.text.slice(1, -1)
      const plain = here ? raw : raw.replaceAll(double ? '""' : "''", double ? '"' : "'")
      // PowerShell writes a new line in a quoted text as `n.
      const content =
        powershell && double ? plain.replace(/`([nrt])/g, (_, letter) => (letter === "t" ? "\t" : "\n")) : plain
      if (here || content.includes("\n")) documents.push(content)
      if (double) {
        nested.push(...content.split("$(").slice(1))
        if (!powershell) nested.push(...content.split("`").filter((_, index) => index % 2 === 1))
      }
      word = (word ?? "") + content
      asText = true
      code += /[\s(),]/.test(content) ? `"\0${quoted.push(content) - 1}\0"` : content
      bare += '""'
      continue
    }
    if (groups.skip !== undefined) {
      endWord()
      code += " "
      bare += " "
      continue
    }
    if (groups.write !== undefined || groups.read !== undefined) {
      endWord()
      into = groups.stream ? "words" : groups.read ? "nothing" : "writes"
      code += " "
      bare += " "
      continue
    }
    if (groups.end !== undefined) {
      code += groups.end
      bare += groups.end
      // What is in brackets is read as commands of its own, and stands as one word in the command around it.
      if (groups.end === "(" || groups.end === "{") {
        if (groups.end === "{") endWord()
        outer.push({ command, word, asText, into, start: index + 1, bracket: groups.end })
        asText = false
        command = fresh()
        word = undefined
        into = "words"
        if (groups.end === "(") subshell(ENTER)
        continue
      }
      end(powershell && groups.end === "&")
      const around = outer.at(-1)
      if (around && groups.end === (around.bracket === "(" ? ")" : "}")) {
        outer.pop()
        command = around.command
        into = around.into
        if (around.bracket === "(") {
          subshell(LEAVE)
          word = `${around.word ?? ""}${VALUE}(${text.slice(around.start, index)})`
          asText = around.asText
          // `{ param($p) Remove-Item $p }`: what follows is a command of its own.
          if (powershell && /^param$/i.test(around.word ?? "")) end()
        } else command.words.push("{}")
      }
      continue
    }
    if (groups.open !== undefined) open = true
    const plain = groups.open ?? groups.plain
    word = (word ?? "") + (powershell && plain.length === 2 && plain[0] === "`" ? plain[1] : plain)
    code += plain
    bare += plain
  }
  end()
  for (const around of outer.reverse()) {
    command = around.command
    end()
  }

  return {
    commands,
    nested,
    documents,
    open,
    code,
    bare,
    restore: (value: string) => value.replace(/\0(\d+)\0/g, (_, index) => quoted[Number(index)]),
  }
}

/** Whether a command would delete, move or overwrite files, or write a file outside the 작업실. */
export function changes(written: string, options: Options, left = { readings: 200, letters: 2_000_000 }): boolean {
  const source = PROGRAM.test(written) ? spelled(written) : written
  // Commands within commands are read again for each one around them, so a text made of many is only looked over.
  if (left.readings-- <= 0) return loose(source)
  const { commands, nested, documents, open, code, restore } = scan(source, options)
  let folder = options.directory
  // Set once the command goes to a folder outside whose path only the shell knows.
  let away = false
  // The folders to come back to, by `popd` and at the end of a subshell, and by `cd -`.
  const pushed: { folder: string; away: boolean }[] = []
  let before = { folder, away }

  // What each variable was given, in the shell and in a script inside the command.
  const given = new Map<string, string[]>()
  const give = (name: string, value: string) => {
    const values = given.get(name.toLowerCase())
    if (values) values.push(value)
    else given.set(name.toLowerCase(), [value])
  }
  for (const match of source.matchAll(/(?<![\p{L}\p{N}_])\$?([\p{L}\p{N}_]+)\s*\+?=(?!=)[ \t]*/gu)) {
    // A drawing or a packed script has thousands of these, none of them the shell's.
    if (left.letters <= 0) break
    const value = valueAt(source, match.index + match[0].length)
    left.letters -= value.length
    give(match[1], value)
  }
  for (const [, name, value] of source.matchAll(
    /(?<![\p{L}\p{N}_])\$?([\p{L}\p{N}_]+)\s+in\s+([^;\n{]+?)(?=\s*(?:[;\n{]|:\s|:?$))/gu,
  ))
    give(name, value)
  // `$_` is what came down the pipe.
  for (const { index } of source.matchAll(/\|\s*(?:%|foreach(?:-object)?)(?![\w-])/gi))
    give(
      "_",
      source.slice(
        Math.max(index - NEAR, ...[";", "\n", "{"].map((mark) => source.lastIndexOf(mark, index) + 1)),
        index,
      ),
    )

  // A function's parameters are given what it is called with, wherever each one lands: `function Save($path) { … }`.
  const functions = new Map<string, string[]>()
  for (const [, name, listed, inner] of source.matchAll(
    /\bfunction\s+([\p{L}\p{N}_-]+)\s*(?:\(([^)]*)\))?\s*\{(?:\s*param\s*\(([^)]*)\))?/giu,
  ))
    functions.set(
      name.toLowerCase(),
      [...`${listed ?? ""} ${inner ?? ""}`.matchAll(/\$([\p{L}\p{N}_]+)/gu)].map((item) => item[1]),
    )
  for (const [, name] of options.powershell ? [] : source.matchAll(/(?:^|[\s;&|])([\p{L}\p{N}_-]+)\s*\(\)\s*\{/gu))
    functions.set(name.toLowerCase(), ["1", "2", "3"])
  if (functions.size > 0)
    for (const { words } of commands)
      for (const parameter of functions.get((words[0] ?? "").toLowerCase()) ?? [])
        for (const argument of words.slice(1)) give(parameter, `"${argument.replaceAll('"', "")}"`)

  // Variables known to hold no place outside, while the folder stays the same.
  let settled = new Set<string>()
  const go = (to: { folder: string; away: boolean }) => {
    before = { folder, away }
    folder = to.folder
    away = to.away
    settled = new Set()
  }
  const abroad = () => away || !options.inside(FileAccess.resolvePath(folder, "x"))

  /** Whether a value names a place outside. */
  const outside = (value: string, plain = false): boolean => {
    // Each variable is followed once, however many times it is given a value made from itself.
    const seen = new Set<string>()
    const found = place(value, { seen, plain })
    if (!found) for (const name of seen) settled.add(name)
    return found
  }
  type Search = { readonly seen: Set<string>; readonly plain: boolean }
  const place = (written: string, search: Search): boolean => {
    const value = written.replace(/^\$(?:PWD\b|\{PWD\}|\((?:pwd|Get-Location)\))[\\/]?/i, "./")
    if (NOWHERE.test(value) || TEMP.test(value) || /^[a-z][a-z+.-]+:\/\//i.test(value)) return false
    if (value.includes(VALUE) || value.includes("$("))
      return names(value.replaceAll(VALUE, " "), search) || (abroad() && !/^(?:[a-z]:)?[\\/]/i.test(value))
    if (HOME.test(value) || /^(?:\$\{?(?:HOME\b|env:)|%\w+%)/i.test(value)) return true
    const variable = /^[$@]\{?([\p{L}\p{N}_]+)\}?(?:\.([\p{L}\p{N}_]+))?/u.exec(value)
    if (variable) return !isNameOnly(variable[1], variable[2]) && holds(variable[1], search)
    const file = FileAccess.resolvePath(folder, value)
    if (away && file !== FileAccess.resolvePath("/", value)) return true
    return !options.inside(file)
  }
  /** Whether a variable's property is no place: a file's own name, or anything of `$_` but its path. */
  const isNameOnly = (name: string, property: string | undefined) =>
    property !== undefined &&
    (name === "_"
      ? !/^(?:FullName|Directory\w*|\w*Path|ToString)$/i.test(property)
      : /^(?:Name|BaseName|Extension)$/i.test(property))
  /** Whether a variable was given a place outside, itself or through another variable. */
  const holds = (name: string, search: Search): boolean => {
    const key = name.toLowerCase()
    if (settled.has(key) || search.seen.has(key)) return false
    search.seen.add(key)
    return (given.get(key) ?? []).some((value) => names(value, search))
  }
  /** Whether an expression, such as a call's argument, names a place outside. A script's variables have no `$`. */
  const names = (written: string, search: Search): boolean => {
    // Too much to follow in the moment a person waits, so the person is asked.
    left.letters -= written.length + 20
    if (left.letters < -2_000_000) return true
    const expression = written.replace(LEAF, " ")
    if (HOME.test(expression) || ABOVE.test(expression)) return true
    const literals: string[] = []
    const bare = expression.replace(/(?:\b[rfbu]{1,2})?(["'])(.*?)\1/gi, (_, _quote, value: string) => {
      literals.push(value)
      return ` ${Array.from(value.matchAll(/\{([\p{L}\p{N}_]+)|\$\{?([\p{L}\p{N}_]+)/gu), (match) => (match[1] ? match[1] : `$${match[2]}`)).join(" ")} `
    })
    return (
      literals.some((value) => !/^[$%]/.test(value) && place(value.split("$(")[0], search)) ||
      literals.some((value) => /^[$%]/.test(value) && !value.startsWith("$(") && place(value, search)) ||
      bare.split(/[\s,+()[\]{}]+/).some((value) => {
        if (/^(?:\$\{?(?:HOME\b|env:)|%\w+%|~|[a-z]:[\\/]|[\\/]{2}|\.\.(?:[\\/]|$))/i.test(value))
          return place(value, search)
        const name = (
          search.plain
            ? /^\$?([\p{L}_][\p{L}\p{N}_]*)(?:\.([\p{L}\p{N}_]+))?/u
            : /^[$@]([\p{L}\p{N}_]+)(?:\.([\p{L}\p{N}_]+))?/u
        ).exec(value)
        return name !== null && !isNameOnly(name[1], name[2]) && holds(name[1], search)
      })
    )
  }

  const script = (written: string, plain: boolean): boolean => {
    const renamed = new Map(
      RENAMED.flatMap((pattern) =>
        Array.from(written.matchAll(pattern), ({ groups }) => [groups!.name, groups!.module]),
      ),
    )
    const text = Array.from(renamed).reduce(
      (all, [name, module]) => all.replace(new RegExp(`\\b${name}\\s*\\.`, "g"), `${module}.`),
      written.replaceAll(VALUE, ""),
    )
    if (!options.held && (SCRIPT.some((pattern) => pattern.test(text)) || (plain && PLAIN_SCRIPT.test(text))))
      return true
    if (SCRIPT_RUNS.test(text) && loose(text)) return true
    const calls = (pattern: RegExp) =>
      Array.from(text.matchAll(pattern), (match) => ({
        name: match[1] as string | undefined,
        at: match.index,
        args: argumentsAt(text, match.index + match[0].length - 1),
      }))
    // `def save(path, text)` and `function save(path)` are given what they are called with, in order.
    for (const { groups } of [
      ...text.matchAll(/\b(?:def|function)\s+(?<name>[\p{L}\p{N}_]+)\s*\((?<listed>[^)]*)\)/gu),
    ].slice(0, 50)) {
      const parameters = groups!.listed.split(",").map((item) => /[\p{L}\p{N}_]+/u.exec(item)?.[0])
      for (const { args } of calls(new RegExp(`(?<![\\p{L}\\p{N}_.])(${groups!.name})\\s*\\(`, "gu")))
        parameters.forEach((parameter, index) => parameter && args[index] && give(parameter, args[index]))
      settled = new Set()
    }
    // A text's `replace` takes two values and a table's `rename` takes names of columns; a file's takes one name.
    if (
      !options.held &&
      PATHS.test(text) &&
      calls(SCRIPT_RENAME).some(({ args }) => args.length === 1 && !/^(?:$|\{|\w+\s*=|lambda\b)/.test(args[0]))
    )
      return true
    const moved = calls(/\b(chdir)\s*\(/g).some(({ args }) => outside(`${VALUE}${args[0]}`, true))
    const writesTo = (value: string) => moved || outside(`${VALUE}${value}`, true)
    return (
      calls(SCRIPT_WRITES).some(({ name, args }) => {
        if ((name === "open" || name === "ZipFile") && !args.slice(1).some((arg) => WRITING.test(arg))) return false
        return writesTo(args[name && SECOND.test(name) ? 1 : 0] ?? "")
      }) ||
      calls(SCRIPT_PATHS).some(
        ({ name, at, args }) => (name !== "open" || WRITING.test(args[0])) && writesTo(receiverAt(text, at)),
      )
    )
  }

  const within = (text: string, shell: "powershell" | "cmd" | "posix") =>
    changes(
      text,
      {
        ...options,
        powershell: shell !== "posix",
        cmd: shell === "cmd",
        directory: away ? "//outside/folder" : folder,
      },
      left,
    )

  // The folders the last `find` looked in, whose files come down the pipe to `xargs`.
  let found: string[] = []

  /** The command after the switches of one such as `sudo -u me`, `timeout 10` or `uv run --with x`. */
  const program = (args: string[]) => {
    const start = args.findIndex(
      (arg, index) => !/^(?:-.*|\{\}|\d+[smhd]?)$/s.test(arg) && !VALUED.test(args[index - 1] ?? ""),
    )
    return start === -1 ? [] : args.slice(start)
  }

  const judge = (all: string[]): boolean => {
    // `$x = Remove-Item …`, `$x=…` and `x=1 rm …` run the command after them.
    const words = all[0]?.startsWith("$") && /^[+]?=$/.test(all[1] ?? "") ? all.slice(2) : all
    const assigned = /^\$?[\w:]+\+?=(.*)$/s.exec(words[0] ?? "")
    if (assigned) return judge([...(options.powershell && assigned[1] ? [assigned[1]] : []), ...words.slice(1)])
    if (words.length === 0) return false
    if (words[0] === ENTER) {
      pushed.push({ folder, away })
      return false
    }

    const name = nameOf(words[0])
    const args = words.slice(1)
    if (words[0] === LEAVE || name === "popd" || name === "pop-location") {
      const back = pushed.pop()
      if (back) go(back)
      return false
    }
    // `cmd` has no word between a test and the command: `if exist a.txt del a.txt`.
    if (options.cmd && name === "if") return args.some((arg, index) => nameOf(arg) !== "if" && judge(args.slice(index)))
    if (name === "for") return args.includes("do") && judge(args.slice(args.indexOf("do") + 1))
    if (BEFORE.has(name)) return judge(program(args))
    if (RUNS.test(`${name} ${args[0]}`)) return judge(program(args.slice(1)))
    const has = (pattern: RegExp) => args.some((arg) => pattern.test(arg))
    if (options.kept && OVERWRITES.has(name)) {
      const after = (names: RegExp) => args.flatMap((arg, index) => (names.test(args[index - 1] ?? "") ? [arg] : []))
      // What follows a switch is its value, but for those that take none.
      const plain = args.filter((arg, index) => {
        const before = args[index - 1] ?? ""
        return !arg.startsWith("-") && (!/^-[a-z]+$/i.test(before) || ALONE.test(before))
      })
      const from = after(/^-(?:literal|file)?path$/i)
      const to = name === "copy-item" ? (after(/^-dest\w*$/i)[0] ?? plain[from.length ? 0 : 1]) : (from[0] ?? plain[0])
      // It says where to in a way not known here, so the person is asked, as without what is kept.
      return to === undefined || outside(to)
    }
    if (ASKED.has(name) || name.startsWith("mkfs.")) return !(options.powershell && has(/^-whatif$/i))
    if (ALIASES.has(name) || ((name === "source" || name === ".") && args.length === 0))
      return loose(name === "source" || name === "." ? source : args.join(" "))
    if (name === "trap") return within(args[0] ?? "", "posix")
    if (name === "eval") return loose(args.join(" ")) || within(args.join(" "), "posix")
    // `x=rm; $x a.txt`
    if (!options.powershell && words[0].startsWith("$") && !words[0].includes(VALUE)) return loose(source)

    if (name === "sc") return !/\.exe$/i.test(words[0]) && !SERVICES.has((args[0] ?? "").toLowerCase())
    if (name === "format") return has(/^[a-z]:/i)
    if (name === "reg" || name === "vssadmin") return /^delete$/i.test(args[0] ?? "")
    if (name === "wmic") return has(/^delete$/i)
    if (name === "svn" || name === "hg") return args[0] === "revert"
    if (name === "cipher") return has(/^\/w/i)
    if (name === "fsutil") return has(/^(?:setzerodata|delete\w*)$/i)
    if (/^(?:invoke-(?:cim|wmi)method|icim|iwmi)$/.test(name)) return has(/^delete$/i)

    const windows = /^\/[a-z]+(?::\S*)?$/i
    const files = args.filter((arg) => !arg.startsWith("-") && (name === "cp" || !windows.test(arg)))
    // What `-o file`, `-Lo file`, `--output=file` and `-oC:\folder` name.
    const targets = args.flatMap((arg, index) => {
      const previous = args[index - 1] ?? ""
      // `-c` and `-d` name a folder only to the commands known here.
      if (/^-[cd]$/i.test(previous) && !UNPACK.has(name) && !LAST.has(name)) return []
      if (TARGET.test(previous) || (DOWNLOAD.has(name) && /^-(?:[a-z]*o|P)$/i.test(previous))) return [arg]
      const joined = /^(-{1,2}[\w-]+)[=:](.+)$/s.exec(arg)
      if (joined && TARGET.test(joined[1])) return [joined[2]]
      const attached = /^-o((?:[a-z]:|[\\/~$%.]).*)$/is.exec(arg)
      return attached ? [attached[1]] : []
    })
    const any = (values: string[]) => values.some((value) => outside(value))

    if (name === "git") {
      const verb = args.findIndex((arg, index) => !arg.startsWith("-") && !/^-[cC]$/.test(args[index - 1] ?? ""))
      const rest = args.slice(verb + 1)
      const given = (...flags: string[]) => rest.some((arg) => flags.includes(arg))
      const named = rest.filter(
        (arg, index) => !arg.startsWith("-") && !/^(?:-[bBco]|--(?:branch|depth|origin|config))$/.test(rest[index - 1]),
      )
      if (["clean", "rm", "mv"].includes(args[verb])) return !given("-n", "--dry-run", "--cached")
      if (args[verb] === "restore") return !given("--staged", "-S") || given("--worktree", "-W")
      if (args[verb] === "reset") return given("--hard", "--merge", "--keep")
      if (args[verb] === "switch") return given("--discard-changes", "-f", "--force")
      // `git checkout a.txt` puts a file back as it was; `git checkout main` goes to a branch.
      if (args[verb] === "checkout")
        return (
          given("--", ".", "-f", "--force") ||
          (!given("-b", "-B", "--orphan", "-t", "--track") &&
            (named.length > 1 || named.some((arg) => /[*?]|[\\/]$|\.[a-z]\w{0,4}$/i.test(arg))))
        )
      if (args[verb] === "worktree") return named[0] === "remove" || (named[0] === "add" && any(named.slice(1, 2)))
      if (args[verb] === "clone") return outside(named[1] ?? ".")
      if (args[verb] === "stash") return given("drop", "clear")
      return any(targets)
    }
    if (name === "find" && has(/^-delete$/)) return true
    if (name === "find") {
      const end = args.findIndex((arg) => arg.startsWith("-"))
      found = args.slice(0, end === -1 ? args.length : end)
      const roots = found.length > 0 ? found : ["."]
      for (let index = 0; index < args.length; index++) {
        if (!/^-(?:exec|ok)/.test(args[index])) continue
        // Each command runs to its own `\;` or `+`.
        const last = args.findIndex((arg, at) => at > index && /^(?:\\?;|\+)$/.test(arg))
        const run = args.slice(index + 1, last === -1 ? args.length : last)
        if (roots.some((root) => judge(run.map((item) => (/^\\?\{\\?\}$/.test(item) ? root : item))))) return true
        if (last === -1) break
        index = last
      }
      return false
    }
    if (["%", "foreach", "foreach-object"].includes(name) && has(/^(?:Delete|MoveTo)$/i)) return true
    if (name === "xargs" && !has(/^\{\}$/) && judge([...program(args), ...found])) return true
    if (STARTERS.has(name)) return loose(args.join(" ")) || (name === "xargs" && judge(program(args)))
    if (SHELLS.has(name)) {
      const powershell = name === "powershell" || name === "pwsh"
      const shell = powershell ? "powershell" : name === "cmd" ? "cmd" : "posix"
      if (powershell && has(/^-e(?:c|nc\w*)?$/i)) return true
      const flag = args.findIndex((arg) =>
        name === "cmd" ? /^\/[ckr]$/i.test(arg) : powershell ? /^-c(?:o\w*)?$/i.test(arg) : /^-\w*c$/.test(arg),
      )
      const rest = args.slice(flag + 1).map((arg) => arg.replaceAll(VALUE, ""))
      // `cmd` takes a quote right after a command too, as in `del"a.txt"`. A name with a space gets its quotes back.
      if (flag >= 0 && shell === "cmd")
        return within(
          rest
            .map((arg) => (rest.length > 1 && /\s/.test(arg) && !arg.includes('"') ? `"${arg}"` : arg))
            .join(" ")
            .replace(/\b(del|erase|rd|rmdir)(?=")/gi, "$1 "),
          shell,
        )
      if (flag >= 0) return within(rest.join(" "), shell)
      if (powershell && !has(/^-f/i)) return within(args.filter((arg) => !arg.startsWith("-")).join(" "), shell)
      // `… | bash` runs what comes down the pipe.
      if (args.length === 0 && documents.length === 0 && shell === "posix") return true
      return documents.some((text) => within(text, shell))
    }

    if (MOVES.has(name)) {
      if (name.startsWith("push")) pushed.push({ folder, away })
      const to = args.find((arg) => (arg === "-" || !arg.startsWith("-")) && !/^\/d$/i.test(arg))
      if (to === undefined) return false
      if (to === "-") go(before)
      else if (/^[$%]/.test(to) || to.includes(VALUE)) go({ folder, away: outside(to) })
      else go({ away: outside(to) && away, folder: FileAccess.resolvePath(folder, to) })
      return false
    }

    if (name === "robocopy") return !has(/^\/L$/i) && (has(/^\/(?:mir|purge|mov|move)$/i) || outside(files[1] ?? "."))
    if (name === "new-item" || name === "ni")
      return (!options.kept && has(/^-f(?:orce)?$/i) && !has(/^(?:directory|container)$/i)) || any(files)
    if (name === "new-object")
      return /StreamWriter$/i.test(files[0] ?? "")
        ? any(files.slice(1, 2))
        : /FileStream$/i.test(files[0] ?? "") && opens(files.slice(1).join(" ").split(","))
    if (name === "rsync" && has(/^--(?:delete|remove-source-files)/)) return true
    if (name === "dd") return args.some((arg) => arg.startsWith("of=") && outside(arg.slice(3)))
    if ((name === "sed" || name === "perl") && has(/^(?:-\w*i|--in-place)/)) return any(files)
    if (/^g?awk$/.test(name))
      return Array.from(args.join("\n").matchAll(/>\s*"([^"]+)"/g)).some(([, file]) => outside(file))
    if (name === "mklink") return any(files.slice(0, 1))
    if (name === "esentutl") return any(args.filter((_, index) => /^\/d$/i.test(args[index - 1] ?? "")))
    if (name === "docker") return args[0] === "cp" && outside(files.at(-1) ?? "")
    if (name === "zip") return has(/^-\w*m/) || any(files.slice(0, 1))
    if (/^7za?$/.test(name)) {
      if (/^d$/i.test(args[0] ?? "") || has(/^-sdel$/i)) return true
      if (/^[xe]$/i.test(args[0] ?? "")) return any(targets.length > 0 ? targets : ["."])
      return /^[au]$/i.test(args[0] ?? "") && any(files.slice(1, 2))
    }
    if (LAST.has(name)) return any(targets.length > 0 ? targets : [files.length > 1 ? files.at(-1)! : "."])
    if (EVERY.has(name) || name.startsWith("export-")) return any(files)
    if (name === "tar" && has(/^--remove-files$/)) return true
    if (name === "tar" && /^-{0,2}[a-z]*c/.test(args[0] ?? ""))
      return any(args.slice(args.findIndex((arg) => /^-?\w*f$/.test(arg)) + 1).slice(0, 1))
    if ((name === "tar" && /^-{0,2}[a-z]*t/.test(args[0] ?? "")) || (name === "unzip" && has(/^-[lvtpZ]/))) return false
    if (UNPACK.has(name))
      return any(targets.length > 0 ? targets : name === "expand-archive" && files.length > 1 ? [files[1]] : ["."])
    if (DOWNLOAD.has(name))
      return any([
        ...targets,
        ...(name === "start-bitstransfer" && targets.length === 0 ? files.slice(1, 2) : []),
        ...((name === "curl" && has(/^-\w*O/)) || name === "wget" ? ["."] : []),
      ])
    if (
      LANGUAGE.test(name) &&
      [args.join("\n"), ...documents, ...(options.scripts ?? [])].some((text) =>
        script(spelled(text), /^p(?:erl|hp)/.test(name)),
      )
    )
      return true
    return !READERS.has(name) && any(targets)
  }

  /** Whether the arguments of an open call write to a place outside. */
  const opens = (args: string[]) => !/(?:^|[\s:.'"])Read['"]?$/i.test((args[2] ?? "").trim()) && writes(args[0])
  // An argument in `code` has lost its quotes when it has no space, so a lone word is read as it is.
  const writes = (arg: string | undefined) => {
    const value = (arg ?? "").trim()
    const text = /^(["'])([^"']*)\1$/.exec(value)
    if (value === "") return false
    return outside(text ? text[2] : /[\s()+[\]]/.test(value) ? `${VALUE}${value}` : value)
  }
  const callsIn = (pattern: RegExp) =>
    Array.from(code.matchAll(pattern), (match) => argumentsAt(code, match.index + match[0].length - 1).map(restore))

  return (
    commands.some((command) => judge(command.words) || command.writes.some((file) => outside(file))) ||
    nested.some((text) => within(text, options.cmd ? "cmd" : options.powershell ? "powershell" : "posix")) ||
    METHODS.some((pattern) => pattern.test(code.replace(IN_DOCUMENT, ""))) ||
    WRITES.some(([pattern, which]) => callsIn(pattern).some((args) => which.some((index) => writes(args[index])))) ||
    callsIn(OPENS).some(opens) ||
    // `& $name …` and `& (Get-Command …)` run a command the text names elsewhere, and a text whose quotes do not close
    // was not read right.
    ((open || RUNS_TEXT.test(code)) && loose(source))
  )
}
