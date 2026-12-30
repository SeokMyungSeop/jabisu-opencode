export * as SchedulePowerShell from "./powershell.js"

import path from "path"
import type { ScheduleBrought } from "./brought.js"
import { ScheduleParse } from "./parse.js"

type Node = ScheduleParse.Node

// What a PowerShell command may be made of to go on unasked when a schedule runs it. Everything has to be known: each
// piece of the language, command, type and call in it, and that no path in it is put together into another computer's
// folder. What is not on these lists may well be harmless, and is asked about all the same.

/** How a command starts Python. */
export interface Started {
  readonly program: string
  /** What it is given, where a value made while the command runs is nothing. */
  readonly args: readonly (string | undefined)[]
  readonly folder: string
  /** What comes down the pipe. */
  readonly piped?: readonly string[]
  /** A script the same command writes before, which is not in its file yet. */
  readonly script?: { readonly file: string; readonly text: string }
}

export interface Tools {
  /** The folder the command starts in. */
  readonly directory: string
  /** Whether a file may be written to: one in the 작업실, or among the temporary ones. */
  readonly inside: (file: string) => boolean
  /** Whether a path is on another computer that the person has named, from which a run may read. */
  readonly near?: (file: string) => boolean
  /** Whether a file that is only listed in the 작업실 may lead out of it, or not have been kept as it was. */
  readonly loose?: () => boolean
  /**
   * Whether files copied or unpacked into a folder may bring one that steers an AI or a program with them; of files no
   * one can name, nothing is given. `puts` is what the command has put somewhere by then.
   */
  readonly brings?: (
    files: readonly string[] | undefined,
    into: string | undefined,
    unpacks: boolean,
    puts: readonly ScheduleBrought.Put[],
  ) => boolean
  /** Whether a folder is there, so that going to it does not fail. */
  readonly there: (folder: string) => boolean
  /** Looks at a Python program the command starts. */
  readonly python: (started: Started) => Promise<string | undefined>
  /** Looks at a command given to cmd as a text. */
  readonly cmd: (text: string, folder: string) => string | undefined
  /** Looks at a command given to another PowerShell as a text. */
  readonly again: (text: string, folder: string, shell: "powershell" | "pwsh") => Promise<string | undefined>
  /** Whether a file or a folder is a temporary one, or came about in this run, so that nothing is lost with it. */
  readonly spare: (file: string) => Promise<boolean>
}

export const INTERNET = "인터넷으로 내보내거나 받아 올 수 있는 명령이에요."
/** Some of it only looks; which does goes by more than its first word. */
export const GIT = "Git 명령이에요. 저장 기록을 바꾸거나 인터넷으로 내보낼 수 있어요."
export const ELSEWHERE = "다른 컴퓨터의 폴더를 여는 명령이에요."
/** Nothing is kept of what is elsewhere, so the person is told so before letting it be changed. */
export const FINAL = "작업실 밖에 있던 파일은 고치거나 지우면 되돌릴 수 없어요."
export const CHANGES = `파일을 지우거나 옮기거나, 작업실 밖의 파일을 고치는 명령이에요. ${FINAL}`
export const BRINGS =
  "AI나 프로그램이 할 일을 정하는 파일(AGENTS.md, opencode.json, .git 등)까지 함께 들여올 수 있는 명령이에요."
/** Names the piece that is not known, or the command it stands in when the piece is only a sign or two. */
export const unknown = (what: string, whole = what) => {
  const said = (/[\p{L}\p{N}]{3}/u.test(what) ? what : whole).trim().replace(/\s+/g, " ")
  return `무엇을 하는지 미리 알 수 없는 명령이에요: ${said.length > 80 ? `${said.slice(0, 80)}…` : said}`
}

/** What is known to reach the internet, to say so rather than that it is not known. */
export const REACHES =
  /^(?:curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod|start-bitstransfer|send-mailmessage|scp|sftp|ftp|ssh|ncat|nc|telnet|rclone|rsync|bitsadmin|certutil|nslookup|resolve-dnsname|ping|test-connection|test-netconnection|tracert|npm|npx|bun|bunx|pnpm|yarn|uv|uvx|pip3?|pipx|conda|winget|choco|scoop|gh|git|net)$/

const words = (text: string) => new Set(text.trim().split(/\s+/))

// The pieces of the language. `using`, classes and what a program adds to the language are not among them.
const PIECES = words(`
  ScriptBlock NamedBlock StatementBlock Pipeline PipelineChain Command CommandExpression CommandParameter
  StringConstantExpression ConstantExpression ExpandableStringExpression VariableExpression MemberExpression
  InvokeMemberExpression ParenExpression SubExpression ArrayExpression ArrayLiteral Hashtable BinaryExpression
  UnaryExpression IndexExpression ConvertExpression TypeConstraint TypeExpression ScriptBlockExpression
  AssignmentStatement IfStatement ForEachStatement ForStatement WhileStatement DoWhileStatement DoUntilStatement
  SwitchStatement TryStatement CatchClause TrapStatement ThrowStatement ReturnStatement BreakStatement
  ContinueStatement ExitStatement FileRedirection MergingRedirection ParamBlock Parameter FunctionDefinition
  TernaryExpression Attribute NamedAttributeArgument`)

// Commands that sort, count and show what they are given.
const PLAIN = words(`
  select-object select where-object where ? foreach-object foreach % sort-object sort group-object group
  measure-object measure measure-command compare-object compare diff get-unique gu get-date date get-random
  get-culture get-uiculture new-timespan start-sleep sleep format-table ft format-list fl format-wide fw
  out-string oss out-null out-default out-host oh write-output echo write write-host write-error write-warning
  write-verbose write-information write-progress write-debug convertto-json convertfrom-json convertto-csv
  convertfrom-csv convertto-html convertto-xml convertfrom-stringdata get-member gm get-host get-alias
  get-psdrive get-timezone get-history clear-host cls set-strictmode get-error whoami hostname chcp`)
// Commands that read what is at a path.
const READS = words(`
  get-childitem gci dir ls get-item gi get-content gc cat type test-path resolve-path rvpa convert-path cvpa split-path
  join-path select-string sls import-csv ipcsv get-filehash get-itemproperty gp get-itempropertyvalue gpv get-acl
  select-xml get-command gcm format-hex fhx`)
// Commands that write to a path: the one it is told, or the one that comes last.
const WRITES = words(`
  set-content add-content ac out-file tee-object tee new-item ni mkdir md export-csv epcsv copy-item cp copy cpi
  expand-archive compress-archive new-temporaryfile`)
const CHANGING = words(`
  remove-item rm del erase ri rd rmdir move-item mv move mi rename-item ren rni clear-content clc clear-item cli
  clear-recyclebin set-item si set-itemproperty sp remove-itemproperty rp`)
/**
 * What tells of this PC, by the only things it may be told: any other could name another computer, and of these classes
 * none reaches one or changes anything when it is asked.
 */
const TELLS: Readonly<Record<string, RegExp>> = {
  "get-nettcpconnection": /^(?:state|local(?:address|port)|remote(?:address|port)|owningprocess|erroraction|ea)$/i,
  "get-ciminstance": /^(?:classname|filter|property|erroraction|ea)$/i,
}
const CLASSES = words(`
  win32_operatingsystem win32_computersystem win32_processor win32_process win32_logicaldisk win32_diskdrive
  win32_physicalmemory win32_bios win32_videocontroller`)
const MOVES = words("set-location cd chdir sl push-location pushd")
const BACK = words("pop-location popd")
const LISTS = words(`
  get-childitem gci dir ls get-item gi resolve-path rvpa convert-path cvpa get-location gl pwd new-item ni mkdir md
  new-temporaryfile`)
const PASSES = words("select-object select where-object where ? sort-object sort get-unique gu tee-object tee")

// What a command calls its arguments, by whether a path follows, another value, or nothing. PowerShell takes them cut
// short. One that is on none of these, or could be of two, is asked about where a path matters.
const ROLES = {
  path: words(
    "path literalpath lp pspath destination destinationpath filepath name newname childpath additionalchildpath",
  ),
  value: words(`
    encoding value filter include exclude pattern delimiter totalcount head first last tail skip skiplast depth itemtype
    pathtype newerthan olderthan count offset module commandtype type inputobject context separator width header property algorithm compressionlevel readcount attributes stream
    culture xpath content namespace variable erroraction ea errorvariable ev warningaction wa warningvariable wv
    informationaction infa informationvariable iv outvariable ov outbuffer ob pipelinevariable pv`),
  switch: words(`
    force recurse append noclobber nonewline notypeinformation includetypeinformation passthru container raw wait
    directory file hidden readonly system followsymlink leaf leafbase extension isabsolute parent noqualifier qualifier
    resolve relative list quiet simplematch casesensitive allmatches noemphasis all syntax notmatch useculture verbose vb debug db whatif wi
    confirm cf asbytestream update isvalid`),
} as const
type Role = keyof typeof ROLES
const roleOf = (name: string): Role | undefined => {
  const said = name.toLowerCase()
  const fits = (test: (full: string) => boolean) =>
    (Object.keys(ROLES) as Role[]).filter((role) => [...ROLES[role]].some(test))
  const [exact, short] = [fits((full) => full === said), fits((full) => full.startsWith(said))]
  return exact.length === 1 ? exact[0] : exact.length === 0 && short.length === 1 ? short[0] : undefined
}

// Types that keep to values, texts and files here.
const TYPES = words(`
  string char byte sbyte bool boolean switch void object array hashtable ordered guid version regex math int int16 int32
  int64 uint16 uint32 uint64 short long ushort uint ulong single float double decimal bigint numerics.biginteger
  datetime datetimeoffset datetimekind timespan timezoneinfo dateonly timeonly dayofweek convert bitconverter
  environment environment+specialfolder environment.specialfolder psobject pscustomobject management.automation.pscustomobject psnoteproperty
  management.automation.psobject management.automation.psreference ref console consolecolor random exception
  management.automation.itemnotfoundexception management.automation.runtimeexception io.ioexception
  io.filenotfoundexception io.directorynotfoundexception unauthorizedaccessexception formatexception
  argumentexception stringcomparison stringsplitoptions enum nullable stringcomparer math midpointrounding xml
  xmldocument xml.xmldocument xml.xmlnamespacemanager xml.xmlnode xml.xmlelement xml.xmlwritersettings
  text.encoding text.utf8encoding text.unicodeencoding text.asciiencoding text.stringbuilder text.normalizationform
  text.regularexpressions.regex text.regularexpressions.regexoptions text.regularexpressions.match
  text.regularexpressions.matchevaluator globalization.cultureinfo globalization.numberstyles
  globalization.datetimestyles globalization.numberformatinfo globalization.koreancalendar
  globalization.koreanlunisolarcalendar globalization.calendarweekrule globalization.calendar
  globalization.unicodecategory globalization.charunicodeinfo collections.arraylist collections.hashtable
  collections.generic.list collections.generic.dictionary collections.generic.hashset collections.generic.queue
  collections.generic.stack collections.generic.sorteddictionary collections.generic.keyvaluepair collections.queue
  collections.stack collections.specialized.ordereddictionary linq.enumerable io.path io.file io.directory io.fileinfo
  io.directoryinfo io.searchoption io.streamreader io.streamwriter io.memorystream io.stringreader io.stringwriter
  io.filemode io.fileaccess io.fileshare io.fileattributes io.compression.zipfile io.compression.zipfileextensions
  io.compression.ziparchive io.compression.ziparchivemode io.compression.compressionlevel web.httputility
  net.webutility uri security.cryptography.sha256 security.cryptography.md5 diagnostics.stopwatch
  cmdletbinding parameter outputtype allownull allowemptystring allowemptycollection validatenotnull
  validatenotnullorempty validaterange validatecount validatelength validateset validatepattern alias
  management.automation.cmdletbinding`)
/** What New-Object and `::new` make of a path. */
const OPENED = /^io\.(?:streamreader|streamwriter|fileinfo|directoryinfo)$/

// Calls on a value, a text, a list or a stream, whichever of them it is; none starts anything or takes a path.
const CALLS = words(`
  trim trimstart trimend split replace substring tolower toupper tolowerinvariant toupperinvariant startswith endswith
  contains indexof indexofany lastindexof padleft padright insert remove tochararray normalize isnormalized tostring
  equals compareto gethashcode gettype join format concat isnullorempty isnullorwhitespace compare compareordinal
  add addrange clear containskey containsvalue count getenumerator toarray sort reverse removeat removerange peek push
  pop enqueue dequeue trygetvalue where foreach item getrange exists find findall findindex any all distinct first last
  skip take orderby sum average union except intersect tolist unionwith exceptwith issubsetof
  match matches ismatch escape unescape
  round floor ceiling abs max min pow sqrt truncate sign log log10 exp divrem
  adddays addhours addminutes addmonths addyears addseconds addmilliseconds parse parseexact tryparse tryparseexact
  touniversaltime tolocaltime toshortdatestring tolongdatestring toshorttimestring subtract isleapyear daysinmonth
  getweekofyear getdayofweek getdayofmonth getmonth getyear toshortdate fromdays fromhours fromminutes fromseconds
  toint16 toint32 toint64 todouble todecimal tosingle toboolean tochar tobyte todatetime tobase64string
  frombase64string getbytes getstring getencoding getcultureinfo createspecificculture newguid startnew stop append
  appendline appendformat isdigit isletter isletterordigit iswhitespace isupper islower ispunctuation getnumericvalue
  next nextdouble readtoend readline read write writeline flush close dispose getentry computehash
  selectnodes selectsinglenode getelementsbytagname getattribute hasattribute createelement createtextnode
  appendchild setattribute addnamespace
  htmldecode htmlencode urldecode urlencode escapedatastring unescapedatastring
  getfolderpath getenvironmentvariable getvalues getnames isdefined toobject`)
// Calls on types that take a path: which of their arguments say one, and whether they write there.
const FILES: Readonly<
  Record<string, Readonly<Record<string, { readonly at: readonly number[]; readonly writes?: number }>>>
> = {
  "io.path": Object.fromEntries(
    words(`combine join getfilename getfilenamewithoutextension getextension getdirectoryname getfullpath
        changeextension gettempfilename gettemppath getinvalidfilenamechars getinvalidpathchars ispathrooted isrooted
        getrandomfilename hasextension getpathroot`)
      .values()
      .map((name) => [name, { at: [] }]),
  ),
  "io.file": {
    ...Object.fromEntries(
      words(`exists readalltext readalllines readallbytes readlines opentext openread getlastwritetime
          getcreationtime getattributes`)
        .values()
        .map((name) => [name, { at: [0] }]),
    ),
    ...Object.fromEntries(
      words("writealltext writealllines writeallbytes appendalltext appendalllines createtext appendtext")
        .values()
        .map((name) => [name, { at: [0], writes: 0 }]),
    ),
    copy: { at: [0, 1], writes: 1 },
  },
  "io.directory": {
    ...Object.fromEntries(
      words(`exists getfiles getdirectories getfilesystementries enumeratefiles enumeratedirectories
          enumeratefilesystementries getparent getlastwritetime`)
        .values()
        .map((name) => [name, { at: [0] }]),
    ),
    createdirectory: { at: [0], writes: 0 },
    getcurrentdirectory: { at: [] },
  },
  "io.compression.zipfile": {
    openread: { at: [0] },
    extracttodirectory: { at: [0, 1], writes: 1 },
    createfromdirectory: { at: [0, 1], writes: 1 },
  },
  "io.compression.zipfileextensions": { extracttofile: { at: [1], writes: 1 } },
}
// What a file, a match, a group or a line has.
const HAS = words(`
  fullname name basename extension length lastwritetime creationtime lastaccesstime directory directoryname parent root
  line linenumber filename path matches value groups captures index count key keys values group mode exists isreadonly
  attributes psiscontainer year month day hour minute second dayofweek date ticks totaldays totalhours totalminutes
  totalseconds sum average maximum minimum property hash innertext innerxml outerxml localname childnodes firstchild
  source version definition inputobject sideindicator tostring trim tolower toupper trimend trimstart`)

const AUTOMATIC = words("pwd home")
const PLACES = words(`userprofile temp tmp appdata localappdata programdata programfiles programfiles(x86)
  programw6432 commonprogramfiles systemroot windir public onedrive systemdrive homedrive`)
/** Variables PowerShell fills by itself; any other that the command gives nothing is empty. */
const FILLED =
  /^(?:[$?^_]|args|input|matches|error|host|lastexitcode|myinvocation|pid|ps\w*|true|false|null|stacktrace|this|foreach|switch|nestedpromptlevel|outputencoding|\w+preference|ofs|consolefilename|executioncontext|shellid|maximum\w+|formatenumerationlimit|is(?:windows|linux|macos|coreclr)|event\w*|sender|home|pwd|profile)$/
/** What may be set for the programs the command starts. */
const SETS = words("pythonioencoding pythonutf8 pythondontwritebytecode pythonunbuffered lang lc_all no_color")
const HIDDEN = words("executioncontext psdefaultparametervalues profile psmoduleautoloadingpreference pscmdlet")
const PYTHON = /^(?:pythonw?|pyw?)[\d.]*$/
/** Another computer's folder, or a way to the devices of this one. */
export const HOST = /^\s*(?:[\w.\\]+::)?(?:[\\/]{2}[^\\/\s]|[\\/]\?\?[\\/])/
/** What a program such as `cscript //nologo` is told, which is a computer only where a path is meant. */
const SWITCH = /^\/\/[a-z]+(?::\w*)?$/i
/** Where what someone sent is kept, a program among which may be called `python` too. */
const RECEIVED = /[\\/](?:downloads|desktop|documents|onedrive[^\\/]*|다운로드|바탕 화면|문서)[\\/]/i
/** The pieces that run apart from what stands around them: not at all, more than once, or later. */
const BLOCKS = words("StatementBlock ScriptBlockExpression FunctionDefinition")
/** The pieces that are only what stands in them. */
const AROUND = words("ParenExpression SubExpression StatementBlock CommandExpression Pipeline")
/** A type that keeps what a variable is given as it is, and no list others may add to. */
const ONE = /^\[(?:system\.)?(?:string|int|int32|int64|long|double|decimal|bool|datetime)\]$/i

/** A path as PowerShell takes it, whose `~` is the person's own folder. */
const full = (folder: string, said: string) =>
  path.resolve(folder, said.trim().replace(/^~(?=[\\/]|$)/, process.env.USERPROFILE ?? process.env.HOME ?? "~"))
const kind = (node: Node | undefined) => node?.type.replace(/Ast$/, "") ?? ""
const FILLING = new Set([...AROUND, ...words("ConvertExpression AttributedExpression ArrayLiteral ArrayExpression")])
/** Whether a piece is given a value where it stands, also with a type, brackets or others around it. */
function filled(node: Node): boolean {
  const holder = node.parent
  if (!holder) return false
  const type = kind(holder)
  if (type === "AssignmentStatement" || type === "ForEachStatement") return holder.children[0] === node
  if (type === "Parameter") return true
  if (type === "UnaryExpression") return /PlusPlus|MinusMinus/.test(holder.how)
  // What is handed over by reference may be given one there.
  if (type === "ConvertExpression" && /^\[ref\]/i.test(holder.text)) return true
  return FILLING.has(type) && filled(holder)
}
const isText = (node: Node | undefined) => kind(node) === "StringConstantExpression"
const nameOf = (word: string) =>
  word
    .replace(/^.*[\\/]/, "")
    .replace(/\.(?:exe|cmd|bat|com)$/i, "")
    .toLowerCase()
const variable = (node: Node) => node.value.replace(/^(?:script|global|local|private|variable):/i, "").toLowerCase()
/** A type's name, and those in its brackets. */
const typesIn = (name: string) =>
  name
    .toLowerCase()
    .split(/[[\],\s]+/)
    .map((part) => part.replace(/^system\./, "").replace(/`\d+$/, ""))
    .filter(Boolean)

/** Whether pip is only asked what there is; an address among what it is told is one it would go to. */
export const lists = ([what = "", ...more]: readonly (string | undefined)[]) =>
  /^(?:list|show|freeze|check|--version|-V)$/.test(what) &&
  more.every((item) =>
    /^(?:[A-Za-z][\w.-]*|--(?:format(?:=\w+)?|disable-pip-version-check|user|local|not-required|files)|-q)$/.test(
      item ?? "",
    ),
  )

interface Argument {
  /** What the command calls it, when it does. */
  readonly named?: string
  readonly node: Node
  /** Which it is of those it does not name, from 0. */
  readonly at?: number
}

/** A command's arguments: `-Path a` names one, `-Recurse a` leaves it as it was. */
function argumentsOf(command: Node): Argument[] {
  const found: Argument[] = []
  let named: string | undefined
  let at = 0
  for (const node of command.children.slice(1)) {
    const type = kind(node)
    if (type === "FileRedirection" || type === "MergingRedirection") continue
    if (type === "CommandParameter") {
      named = undefined
      if (node.children[0]) found.push({ named: node.value, node: node.children[0] })
      else if (["path", "value"].includes(roleOf(node.value) ?? "")) named = node.value
      continue
    }
    found.push(named === undefined ? { node, at: at++ } : { named, node })
    named = undefined
  }
  return found
}

/** What Join-Path puts together, in the order it does whichever is written first; nothing when it cannot be told. */
function joins(command: Node): readonly [Node, Node] | undefined {
  const named = new Map<string, Node>()
  const plain: Node[] = []
  const items = command.children.slice(1)
  for (let at = 0; at < items.length; at++) {
    const node = items[at]
    if (kind(node) !== "CommandParameter") {
      plain.push(node)
      continue
    }
    const said = node.value.replace(/^-/, "").toLowerCase()
    const role = said && ["path", "childpath"].find((name) => name.startsWith(said))
    const value = node.children[0] ?? items[++at]
    if (!role || !value || kind(value) === "CommandParameter" || named.has(role)) return undefined
    named.set(role, value)
  }
  const [folder, child] = ["path", "childpath"].map((role) => named.get(role) ?? plain.shift())
  return folder && child && !plain.length ? [folder, child] : undefined
}

/** What a program is given of a text with quotes in it: Windows PowerShell hands it over without guarding them. */
const handed = (text: string) =>
  text.replace(/(\\*)"/g, (_, slashes: string) => "\\".repeat(slashes.length >> 1) + (slashes.length % 2 ? '"' : ""))

/** The pieces of a text with variables in it, in their order: what is written, and what is put in. */
function pieces(node: Node): (string | Node)[] {
  const here = node.how.endsWith("HereString")
  const bare = node.how === "BareWord"
  const [from, to] = here
    ? [node.text.indexOf("\n") + 1, node.text.lastIndexOf("\n")]
    : bare
      ? [0, node.text.length]
      : [1, node.text.length - 1]
  const letters: Readonly<Record<string, string>> = {
    n: "\n",
    r: "\r",
    t: "\t",
    "0": "\0",
    a: "\x07",
    b: "\b",
    f: "\f",
    v: "\v",
  }
  const plain = (text: string) =>
    (here || bare ? text : text.replace(/(["“”„]){2}/g, "$1")).replace(
      /`([\s\S])/g,
      (_, letter: string) => letters[letter] ?? letter,
    )
  const found: (string | Node)[] = []
  let at = from
  for (const child of node.children) {
    const start = child.start - node.start
    found.push(plain(node.text.slice(at, start)), child)
    at = start + child.text.length
  }
  return [...found, plain(node.text.slice(at, to))].filter((part) => part !== "")
}

/** Why a command is asked about; nothing when all of it is known. */
export async function look(root: Node, tools: Tools): Promise<string | undefined> {
  const all = [...ScheduleParse.within(root)]
  /** Says that a piece is not known, and of which command it is when the piece alone does not tell. */
  const strange = (what: string) => unknown(what, root.text)
  const order = new Map(all.map((node, index) => [node, index]))
  const within = (inner: Node, outer: Node): boolean =>
    inner === outer || (!!inner.parent && within(inner.parent, outer))
  const blocksOf = (node: Node): Node[] =>
    node.parent ? [...(BLOCKS.has(kind(node.parent)) ? [node.parent] : []), ...blocksOf(node.parent)] : []
  /** Whether one piece has surely been gone through by the time another is. */
  const before = (one: Node, other: Node) =>
    order.get(one)! < order.get(other)! && blocksOf(one).every((block) => within(other, block))

  // What each variable is given anywhere in the command and where, and those given something no one can follow.
  interface Given {
    readonly value: Node
    readonly at: Node
    /** Whether it is put after what was there. */
    readonly more: boolean
  }
  const given = new Map<string, Given[]>()
  const lost = new Set<string>()
  const give = (name: string, value: Node | undefined, at: Node, more = false) =>
    value ? given.set(name, [...(given.get(name) ?? []), { value, at, more }]) : lost.add(name)
  /** What a function's parameter is given wherever the function is called; nothing if that cannot be told. */
  const passed = (parameter: Node): readonly Node[] | undefined => {
    const list = parameter.parent!
    const owner = kind(list) === "ParamBlock" ? list.parent!.parent : list
    if (kind(owner) !== "FunctionDefinition") return undefined
    const place = list.children.filter((item) => kind(item) === "Parameter").indexOf(parameter)
    const found: Node[] = []
    for (const call of all) {
      if (kind(call) !== "Command" || !isText(call.children[0])) continue
      if (call.children[0].value.toLowerCase() !== owner!.value.toLowerCase()) continue
      const items = call.children.slice(1).filter((item) => !kind(item).endsWith("Redirection"))
      if (items.some((item) => item.how === "Splat")) return undefined
      const named = items.findIndex(
        (item) => kind(item) === "CommandParameter" && item.value.toLowerCase() === parameter.value.toLowerCase(),
      )
      const others = items.some((item) => kind(item) === "CommandParameter")
      const value = named >= 0 ? (items[named].children[0] ?? items[named + 1]) : others ? undefined : items[place]
      if (value) found.push(value)
      else if (others || items.length > place) return undefined
    }
    return found
  }
  /** Something is put into a list or a table that may not be a path of this computer. */
  let mixed: Node[] = []
  for (const node of all) {
    const [left, right] = node.children
    if (kind(node) === "AssignmentStatement") {
      const typed = kind(left) === "ConvertExpression"
      const target = typed ? left.children.at(-1)! : left
      const more = node.how !== "Equals"
      if (kind(target) === "VariableExpression")
        give(variable(target), typed && !ONE.test(left.children[0].text) ? undefined : right, node, more)
      if (kind(target) === "ArrayLiteral") for (const item of target.children) give(variable(item), undefined, node)
      if (kind(target) === "IndexExpression") mixed.push(right)
    }
    if (kind(node) === "ForEachStatement") give(variable(left), right, node)
    if (kind(node) === "Parameter") {
      const name = node.value.toLowerCase()
      for (const value of passed(node) ?? [undefined]) give(name, value, node)
      // Its name stands among its pieces, and after that what it is when it is given nothing.
      const usual = node.children[node.children.findIndex((child) => kind(child) === "VariableExpression") + 1]
      if (usual) give(name, usual, node)
    }
    if (kind(node) === "ConvertExpression" && typesIn(left.value).includes("ref")) lost.add(variable(right))
    // `-OutVariable x` and the like give one as well.
    if (
      kind(node) === "CommandParameter" &&
      /^(?:ov|ev|wv|iv|pv|va\w*|v|outv\w*|errorv\w*|warningv\w*|informationv\w*|pipelinev\w*)$/i.test(node.value)
    ) {
      const siblings = node.parent!.children
      const named = node.children[0] ?? siblings[siblings.indexOf(node) + 1]
      if (named && isText(named)) lost.add(named.value.replace(/^\+/, "").toLowerCase())
    }
  }
  const functions = all.filter((node) => kind(node) === "FunctionDefinition")
  /** Whether a command calls a function made before it and not only within some block; otherwise a program answers. */
  const calls = (name: string, node: Node) =>
    functions.some((made) => made.value.toLowerCase() === name.toLowerCase() && before(made, node))
  const own = (name: string) => given.has(name) || lost.has(name)
  const inBlock = (node: Node) => blocksOf(node).some((block) => kind(block) === "ScriptBlockExpression")
  const empty = (name: string) => !own(name) && !FILLED.test(name)

  // Where a command stands is known only while each move to a folder is made once, and nothing that moves or writes is
  // kept to run later.
  const nameFrom = (node: Node) => (isText(node.children[0]) ? nameOf(node.children[0].value) : "")
  const moves = all.filter((node) => kind(node) === "Command" && MOVES.has(nameFrom(node)))
  const later = all.some(
    (node) =>
      kind(node) === "ScriptBlockExpression" &&
      !["Command", "CommandParameter", "InvokeMemberExpression"].includes(kind(node.parent)),
  )
  const tangled = moves.length > 0 && (functions.length > 0 || later || moves.some((move) => blocksOf(move).length > 0))
  let folder: string | undefined = tangled ? undefined : tools.directory
  /** Where it stands instead when a folder it goes to is not there. */
  let strays: readonly string[] = []
  const back: string[] = []
  /** The folders each command may stand in. */
  const where = new Map<Node, readonly (string | undefined)[]>()
  const here = () => [folder, ...strays]
  // What the command takes away itself may be a folder it goes to.
  const there = (to: string) =>
    !all.some((node) => kind(node) === "Command" && CHANGING.has(nameFrom(node))) && tools.there(to)

  /** A path by its full name, as far as the folder it is told from is known. */
  const resolved = (said: string, base: string | undefined) =>
    // `C:a.txt` is told from where the command last stood on that drive.
    /^\s*[A-Za-z]:(?![\\/])/.test(said) || (base === undefined && !path.isAbsolute(said) && !/^~/.test(said))
      ? undefined
      : full(base ?? "", said)
  /** Whether a text begins a path on another computer that may be read from, with all of that one's name in it. */
  const near = (text: string) => /^\s*[\\/]{2}(?![?.][\\/])[^\\/]+[\\/]/.test(text) && !!tools.near?.(text)
  const away = (text: string) => HOST.test(text) && !near(text)
  /** Whether a text a path begins with leads neither to another computer nor out of the files. */
  const begins = (text: string) =>
    near(text) ||
    (text.trim() !== "" &&
      !/^\s*[\\/]\s*$|^\s*[\\/]{2}|^\s*[\\/]\?|::/.test(text) &&
      (!/^\s*[^\\/:]{2,}:/.test(text) || /^\s*env:/i.test(text)))

  /** What a text put together is made of; nothing when a piece is no text put together. */
  const parts = (node: Node): readonly (string | Node)[] | undefined => {
    if (isText(node)) return [node.value]
    if (kind(node) === "ExpandableStringExpression") return pieces(node)
    if (AROUND.has(kind(node)) && node.children.length === 1) return parts(node.children[0])
    if (kind(node) === "Command" && nameFrom(node) === "join-path") {
      const joined = joins(node)
      return joined && [...(parts(joined[0]) ?? [joined[0]]), "\\", ...(parts(joined[1]) ?? [joined[1]])]
    }
    if (kind(node) === "InvokeMemberExpression") {
      const [target, member, first, ...rest] = node.children
      if (node.how !== "Static" || typesIn(target.value)[0] !== "io.path" || !/^(?:combine|join)$/i.test(member.value))
        return undefined
      // A piece that begins at a root throws away what stands before it.
      if (!first || rest.some((item) => isText(item) && /^\s*[\\/]|:/.test(item.value))) return undefined
      return [...(parts(first) ?? [first]), ...rest.flatMap((item) => ["\\", ...(parts(item) ?? [item])])]
    }
    if (kind(node) !== "BinaryExpression") return undefined
    const [left, right] = node.children
    if (node.how === "Plus") return [...(parts(left) ?? [left]), ...(parts(right) ?? [right])]
    const items = (list: Node): readonly Node[] =>
      kind(list) === "ArrayLiteral"
        ? list.children
        : AROUND.has(kind(list)) && list.children.length === 1
          ? items(list.children[0])
          : [list]
    if (node.how === "Join" && isText(right))
      return items(left).flatMap((item, index) => [...(index ? [right.value] : []), ...(parts(item) ?? [item])])
    if (node.how !== "Format" || !isText(left) || /\{\{|\}\}/.test(left.value)) return undefined
    const values = items(right)
    const said = left.value.split(/\{(\d+)[^}]*\}/)
    return said
      .flatMap((text, index) => (index % 2 ? (values[Number(text)] ?? "") : text))
      .filter((part) => part !== "")
  }

  /** Whether a text put together out of pieces is a path of this computer, whatever comes of each piece. */
  const composed = (list: readonly (string | Node)[], seen: ReadonlySet<Node>): boolean => {
    // Whether something surely stands before the next piece; what follows nothing begins the path itself.
    let sure = false
    for (const part of list) {
      if (typeof part !== "string") {
        if (sure ? !names(part, seen) : !stays(part, seen)) return false
        if (solid(part, seen)) sure = true
        continue
      }
      const text = sure ? part : part.trimStart()
      if (!text) continue
      // After a beginning, a colon would make a drive or an address of it.
      if (sure ? /^[^\\/]*:/.test(text) : !near(text) && (/^[\\/]/.test(text) || !begins(text))) return false
      if (/[\\/]/.test(text)) return true
      sure = true
    }
    return sure
  }

  /** Whether a path is one of this computer whatever comes of it, so that none is put together out of pieces. */
  const stays = (node: Node | undefined, seen: ReadonlySet<Node> = new Set()): boolean => {
    if (!node || seen.has(node)) return false
    const here = new Set([...seen, node])
    const of = (inner: Node | undefined) => stays(inner, here)
    if (isText(node)) return begins(node.value)
    if (["ExpandableStringExpression", "BinaryExpression"].includes(kind(node))) {
      const list = parts(node)
      return !!list && composed(list, here)
    }
    switch (kind(node)) {
      case "ConstantExpression":
        return true
      case "VariableExpression": {
        const name = variable(node)
        if (node.how === "Drive") return name.startsWith("env:") && PLACES.has(name.slice(4))
        if (node.how === "Splat" || lost.has(name)) return false
        const values = given.get(name)
        if (!values) return name === "_" || name === "psitem" ? comes(node, here) : AUTOMATIC.has(name)
        // Into a list something else may have been put by another name for it.
        if (mixed.some((item) => !of(item)) && values.some(({ value }) => !parts(value))) return false
        return values.every(({ value }) => of(value))
      }
      case "MemberExpression": {
        const [target, member] = node.children
        if (node.how === "Static")
          return typesIn(target.value)[0] === "environment" && /^currentdirectory$/i.test(member.value)
        return (
          isText(member) &&
          /^(?:fullname|name|basename|directoryname|directory|parent|path|root)$/i.test(member.value) &&
          of(target)
        )
      }
      case "InvokeMemberExpression": {
        const [target, member, ...args] = node.children
        if (node.how !== "Static")
          return isText(member) && /^tostring$/i.test(member.value) && !args.length && of(target)
        const type = typesIn(target.value)[0]
        if (type === "environment") return /^getfolderpath$/i.test(member.value)
        if (type === "io.directory") return args.length === 0 || of(args[0])
        if (type !== "io.path") return false
        const list = parts(node)
        return list
          ? composed(list, here)
          : /^get(?:temp|random)/i.test(member.value) ||
              (!/^(?:combine|join)$/i.test(member.value) && args.length > 0 && args.every(of))
      }
      case "ParenExpression":
      case "SubExpression":
      case "ArrayExpression":
      case "StatementBlock":
      case "NamedBlock":
      case "ScriptBlock":
      case "ScriptBlockExpression":
      case "ArrayLiteral":
      case "CommandExpression":
        return node.children.length > 0 && node.children.every(of)
      case "Pipeline":
        return yields(node, node.children.length, here)
      case "IndexExpression":
        return !mixed.some((item) => !of(item)) && of(node.children[0])
      case "ConvertExpression":
        // `[char]92` is a backslash, half of the way to another computer.
        return (
          /^(?:string|object|array|io\.(?:file|directory)info)$/.test(typesIn(node.children[0].value)[0]) &&
          of(node.children.at(-1))
        )
      case "IfStatement":
        return node.children.filter((child) => kind(child) === "StatementBlock").every(of)
      default:
        return false
    }
  }
  /** Whether a piece surely says something, so that what follows it does not begin the path. */
  const solid = (node: Node, seen: ReadonlySet<Node> = new Set()): boolean => {
    if (seen.has(node)) return false
    const here = new Set([...seen, node])
    const of = (inner: Node | undefined) => !!inner && solid(inner, here)
    if (isText(node)) return node.value.trim() !== ""
    switch (kind(node)) {
      case "ConstantExpression":
        return true
      case "ExpandableStringExpression":
      case "BinaryExpression":
        return parts(node)?.some((part) => (typeof part === "string" ? part.trim() !== "" : of(part))) ?? false
      case "VariableExpression": {
        const name = variable(node)
        if (node.how === "Drive") return name.startsWith("env:") && PLACES.has(name.slice(4))
        if (lost.has(name)) return false
        const values = given.get(name)
        if (!values) return name === "_" || name === "psitem" ? comes(node, new Set()) : AUTOMATIC.has(name)
        return (
          values.every(({ value }) => of(value)) &&
          values.some(
            ({ at }) => at !== node && before(at, node) && (kind(at) !== "ForEachStatement" || within(node, at)),
          )
        )
      }
      case "MemberExpression":
        return (
          node.how !== "Static" &&
          /^(?:fullname|name|directoryname|path)$/i.test(node.children[1].value) &&
          of(node.children[0])
        )
      case "ConvertExpression":
        return typesIn(node.children[0].value)[0] === "string" && of(node.children.at(-1))
      case "ParenExpression":
      case "SubExpression":
      case "StatementBlock":
      case "CommandExpression":
        return node.children.length === 1 && of(node.children[0])
      case "Pipeline": {
        const [only, more] = node.children
        if (more) return false
        return kind(only) === "Command"
          ? /^(?:join-path|get-location|gl|pwd|resolve-path|rvpa|convert-path|cvpa|get-date|date)$/.test(nameFrom(only))
          : of(only)
      }
      default:
        return false
    }
  }
  /** Whether what comes out of the first commands of a pipeline are files of this computer. */
  const yields = (pipeline: Node, count: number, seen: ReadonlySet<Node>): boolean => {
    const last = pipeline.children[count - 1]
    if (!last) return false
    if (kind(last) !== "Command") return stays(last, seen)
    const name = nameFrom(last)
    // What it lists, joins or cuts is looked at where the command itself is.
    if (LISTS.has(name) || name === "join-path" || name === "split-path") return true
    if (name === "get-date" || name === "date")
      return argumentsOf(last).every(({ node }) => isText(node) && !/^\s*[\\/]|::/.test(node.value))
    if (PASSES.has(name)) return yields(pipeline, count - 1, seen)
    if (name !== "foreach-object" && name !== "foreach" && name !== "%") return false
    const [block, ...more] = argumentsOf(last)
    if (!block || more.length) return false
    return isText(block.node)
      ? /^(?:fullname|name|basename|directoryname)$/i.test(block.node.value) && yields(pipeline, count - 1, seen)
      : stays(block.node, seen)
  }
  /** The pipeline a block stands in, and how many of its commands come before the block's own. */
  const stream = (node: Node): readonly [Node, number] | Node | undefined => {
    for (let at = node.parent; at; at = at.parent) {
      if (kind(at) === "CatchClause" || kind(at) === "SwitchStatement") return undefined
      if (kind(at) !== "ScriptBlockExpression") continue
      let holder = at.parent!
      while (
        ["CommandParameter", "ArrayLiteral", "Hashtable", "Pipeline", "CommandExpression"].includes(kind(holder)) &&
        holder.parent
      )
        holder = holder.parent
      if (kind(holder) === "InvokeMemberExpression") return holder.children[0]
      return kind(holder) === "Command" ? [holder.parent!, holder.parent!.children.indexOf(holder)] : undefined
    }
    return undefined
  }
  /** Whether what `$_` stands for in a block is a file of this computer. */
  const comes = (node: Node, seen: ReadonlySet<Node>): boolean => {
    const from = stream(node)
    if (!from) return false
    return Array.isArray(from) ? yields(from[0] as Node, from[1] as number, seen) : stays(from as Node, seen)
  }

  /** What a piece says, when that can be told without running it. */
  const says = (node: Node | undefined, seen: ReadonlySet<Node> = new Set()): string | undefined => {
    if (!node || seen.has(node)) return undefined
    const here = new Set([...seen, node])
    const of = (inner: Node | undefined) => says(inner, here)
    if (isText(node) || kind(node) === "ConstantExpression") return node.value
    if (kind(node) === "VariableExpression") {
      const name = variable(node)
      if (node.how === "Drive")
        return name.startsWith("env:") && PLACES.has(name.slice(4)) ? process.env[name.slice(4)] : undefined
      if (own(name)) {
        const [only, more] = given.get(name) ?? []
        return only &&
          !more &&
          !only.more &&
          !lost.has(name) &&
          kind(only.at) === "AssignmentStatement" &&
          before(only.at, node)
          ? of(only.value)
          : undefined
      }
      if (name === "pwd") return strays.length ? undefined : folder
      if (name === "home") return process.env.USERPROFILE
      // Outside a block there is nothing `$_` stands for, and what is given nothing is empty.
      return name === "null" || empty(name) || (name === "_" && !inBlock(node)) ? "" : undefined
    }
    // What is asked of a variable that is empty is empty too.
    if (kind(node) === "MemberExpression") {
      const [target, member] = node.children
      if (kind(target) === "VariableExpression" && empty(variable(target))) return ""
      return node.how !== "Static" && /^(?:path|fullname|providerpath)$/i.test(member.value) ? of(target) : undefined
    }
    if (
      kind(node) === "InvokeMemberExpression" &&
      node.how === "Static" &&
      /^gettemp(?:path|filename)$/i.test(node.children[1].value)
    )
      return typesIn(node.children[0].value)[0] === "io.path" ? process.env.TEMP : undefined
    if (kind(node) === "Command") {
      const name = nameFrom(node)
      if (["get-location", "gl", "pwd"].includes(name) && node.children.length === 1)
        return strays.length ? undefined : folder
      if (name === "new-temporaryfile") return process.env.TEMP
    }
    if (kind(node) === "ConvertExpression")
      return typesIn(node.children[0].value)[0] === "string" ? of(node.children.at(-1)) : undefined
    if (AROUND.has(kind(node)) && node.children.length === 1) return of(node.children[0])
    const list = parts(node)?.map((part) => (typeof part === "string" ? part : of(part)))
    return list && list.every((part) => part !== undefined) ? list.join("") : undefined
  }
  /** Whether a path that is known is one to write to. `env:PATH` and the like are written to as files are. */
  const place = (said: string, base: string | undefined) => {
    if (/^\s*nul\s*$/i.test(said)) return true
    const file = /^\s*[^\\/:]{2,}:|::/.test(said) || said.trim() === "" ? undefined : resolved(said, base)
    return file !== undefined && tools.inside(file)
  }
  /** Whether a path to write to is in the 작업실; one of a file listed there, or named after one, is. */
  const writable = (node: Node, base: string | undefined, seen: ReadonlySet<Node> = new Set()): boolean => {
    if (seen.has(node)) return false
    const here = new Set([...seen, node])
    const said = says(node)
    if (said !== undefined) return place(said, base) && !(/[*?[]/.test(said) && tools.loose?.())
    const list = parts(node)
    if (list) {
      if (!composed(list, new Set())) return false
      let whole = ""
      let guessed = false
      for (const [index, part] of list.entries()) {
        const known = typeof part === "string" ? part : says(part)
        if (known !== undefined) whole += known
        else if (typeof part !== "string" && names(part)) whole += "x"
        // It begins with a folder of the 작업실.
        else if (typeof part !== "string" && index === 0 && writable(part, base, here))
          whole = path.join(tools.directory, "x")
        else return false
        guessed ||= known === undefined
      }
      // Which folder it goes to is not known, and one of them may lead elsewhere.
      if (guessed && (/(?:^|[\\/])\.\.(?:[\\/]|$)/.test(whole) || tools.loose?.())) return false
      return place(whole, base)
    }
    const of = (inner: Node | undefined) => !!inner && writable(inner, base, here)
    switch (kind(node)) {
      case "VariableExpression": {
        const name = variable(node)
        const values = given.get(name)
        return !lost.has(name) && (values ? values.every(({ value, more }) => !more && of(value)) : listed(node))
      }
      case "ArrayLiteral":
      case "ArrayExpression":
        return node.children.length > 0 && node.children.every(of)
      case "ParenExpression":
      case "SubExpression":
      case "StatementBlock":
      case "CommandExpression":
        return node.children.length === 1 && of(node.children[0])
      case "Pipeline":
        return node.children.length === 1 && kind(node.children[0]) !== "Command" ? of(node.children[0]) : listed(node)
      case "InvokeMemberExpression": {
        const [target, member, first, ...rest] = node.children
        if (node.how !== "Static") return /^tostring$/i.test(member.value) && of(target)
        return (
          typesIn(target.value)[0] === "io.path" &&
          /^changeextension$/i.test(member.value) &&
          of(first) &&
          rest.every((item) => names(item))
        )
      }
      case "MemberExpression":
        return /^(?:fullname|path|directoryname|name)$/i.test(node.children[1].value) && listed(node.children[0])
      default:
        return false
    }
  }
  /** Whether a piece is only a name, which leads to no other folder: a file's own, a number, or a plain text. */
  const names = (node: Node, seen: ReadonlySet<Node> = new Set()): boolean => {
    if (seen.has(node)) return false
    const here = new Set([...seen, node])
    const said = says(node)
    if (said !== undefined) return !/\.\.|[\\/:]/.test(said)
    const list = parts(node)
    if (list) return list.every((part) => (typeof part === "string" ? !/\.\.|[\\/:]/.test(part) : names(part, here)))
    switch (kind(node)) {
      case "MemberExpression":
        return (
          node.how !== "Static" &&
          (/^(?:length|count|year|month|day)$/i.test(node.children[1].value) ||
            (/^(?:name|basename|extension)$/i.test(node.children[1].value) && stays(node.children[0])))
        )
      case "VariableExpression": {
        const name = variable(node)
        return !lost.has(name) && (given.get(name)?.every(({ value }) => names(value, here)) ?? false)
      }
      case "InvokeMemberExpression": {
        const [target, member, form] = node.children
        // A date or a number, by its form, or a name that is one already.
        return (
          node.how !== "Static" &&
          /^tostring$/i.test(member.value) &&
          (form ? isText(form) && !/\.\.|[\\/:]/.test(form.value) : names(target, here))
        )
      }
      case "Pipeline": {
        const [only, more] = node.children
        if (more) return false
        if (kind(only) !== "Command") return names(only, here)
        return (
          /^(?:get-date|date)$/.test(nameFrom(only)) &&
          only.children.length > 1 &&
          argumentsOf(only).every((item) => isText(item.node) && !/\.\.|[\\/:]/.test(item.node.value))
        )
      }
      case "ArrayExpression":
      case "ArrayLiteral":
        return node.children.length > 0 && node.children.every((item) => names(item, here))
      case "ParenExpression":
      case "SubExpression":
      case "StatementBlock":
      case "CommandExpression":
        return node.children.length === 1 && names(node.children[0], here)
      case "BinaryExpression":
        return /^(?:DotDot|Minus|Multiply|Divide|Rem)$/.test(node.how)
      default:
        return false
    }
  }
  /** Whether a piece stands for files listed in the 작업실. */
  const listed = (node: Node): boolean => {
    if (!stays(node)) return false
    const sources = [...reach(node)]
    return (
      sources.length > 0 &&
      sources.every((command) => {
        const told = argumentsOf(command).filter((item) =>
          item.named === undefined ? item.at === 0 : roleOf(item.named) === "path",
        )
        return (where.get(command) ?? here()).every((base) =>
          told.length ? told.every((item) => writable(item.node, base)) : base !== undefined && tools.inside(base),
        )
      }) &&
      !tools.loose?.()
    )
  }
  /** The commands that list the files a piece stands for. */
  function* reach(node: Node, seen: ReadonlySet<Node> = new Set()): Generator<Node> {
    if (seen.has(node)) return
    const here = new Set([...seen, node])
    if (kind(node) === "VariableExpression") {
      const values = given.get(variable(node))
      if (values) for (const { value } of values) yield* reach(value, here)
      if (values || !/^(?:_|psitem)$/.test(variable(node))) return
      const from = stream(node)
      if (from) yield* reach(Array.isArray(from) ? (from[0] as Node).children[0] : (from as Node), here)
      return
    }
    if (kind(node) === "Command") {
      if (LISTS.has(nameFrom(node))) yield node
      return
    }
    if (kind(node) === "Pipeline") return yield* reach(node.children[0], here)
    for (const child of node.children) yield* reach(child, here)
  }
  /** Whether a piece may be a file itself rather than a text, on which `Replace` writes over another. */
  const isFile = (node: Node, seen: ReadonlySet<Node> = new Set()): boolean => {
    if (seen.has(node)) return false
    const here = new Set([...seen, node])
    switch (kind(node)) {
      case "VariableExpression": {
        const name = variable(node)
        const values = given.get(name)
        if (!values && (name === "_" || name === "psitem")) return comes(node, new Set())
        return lost.has(name) || (values ?? []).some(({ value }) => isFile(value, here))
      }
      case "Pipeline": {
        const last = node.children.at(-1)!
        if (kind(last) !== "Command") return isFile(last, here)
        return (
          yields(node, node.children.length, new Set()) &&
          !/^(?:join-path|split-path|get-date|date|convert-path|cvpa)$/.test(nameFrom(last))
        )
      }
      case "ConvertExpression":
        return (
          typesIn(node.children[0].value).some((type) => type.startsWith("io.")) ||
          (typesIn(node.children[0].value)[0] !== "string" && isFile(node.children.at(-1)!, here))
        )
      case "InvokeMemberExpression":
        return (
          node.how === "Static" &&
          typesIn(node.children[0].value).some((type) => /^io\.(?:file|directory)info$/.test(type))
        )
      case "ParenExpression":
      case "SubExpression":
      case "ArrayExpression":
      case "ArrayLiteral":
      case "StatementBlock":
      case "CommandExpression":
      case "IndexExpression":
        return node.children.some((child) => isFile(child, here))
      default:
        return false
    }
  }

  /** What the command has put somewhere so far, as far as that can be told. */
  const puts: ScheduleBrought.Put[] = []
  const put = (how: ScheduleBrought.Put["how"], to: string | undefined, from?: string) =>
    void (to && puts.push({ how, to, ...(from ? { from } : {}) }))

  const written = (node: Node | undefined, base: string | undefined) => {
    const said = says(node)
    return said ? resolved(said, base) : undefined
  }

  const known = (name: string) => typesIn(name).every((type) => TYPES.has(type))
  const typed = (name: string) => (/^(?:system\.)?net\.(?!webutility)/i.test(name) ? INTERNET : strange(`[${name}]`))
  const astray = (node: Node | undefined) => away(says(node) ?? "")
  /** Why a call on a value or a type is asked about. What .NET is told of a file begins where the command did. */
  const call = (node: Node): string | undefined => {
    const [target, member, ...args] = node.children
    if (!isText(member)) return strange(node.text)
    const name = member.value.toLowerCase()
    const said = strange(node.how === "Static" ? `[${target.value}]::${member.value}` : `.${member.value}(…)`)
    if (node.how !== "Static") {
      if (name === "gettype" || name === "open") return args.length ? said : undefined
      // `.ForEach('Delete')` calls what the text names.
      if (name === "foreach" || name === "where") return kind(args[0]) === "ScriptBlockExpression" ? undefined : said
      if (name === "openread" || name === "opentext") return isFile(target) && !args.length ? undefined : said
      if ((name === "replace" || name === "exists") && isFile(target)) return said
      if (CALLS.has(name)) return undefined
      return /^(?:upload|download|send|post|connect|getresponse|getasync)/.test(name) ? INTERNET : said
    }
    if (kind(target) !== "TypeExpression") return said
    const type = typesIn(target.value)[0]
    if (name === "new") return OPENED.test(type) ? opened(type, args[0]) : undefined
    const calls = FILES[type]
    if (!calls) return CALLS.has(name) || (type === "math" && !/invoke/.test(name)) ? undefined : said
    const takes = calls[name]
    if (!takes) return /^(?:delete|move|replace)$/.test(name) ? CHANGES : said
    if (takes.at.some((at) => args[at] !== undefined && !stays(args[at]))) return args.some(astray) ? ELSEWHERE : said
    if (takes.writes === undefined) return undefined
    const [first, second] = [args[0], args[1]].map((arg) => written(arg, tools.directory))
    if (name === "extracttodirectory") {
      if (tools.brings?.(first ? [first] : undefined, second, true, puts)) return BRINGS
      put("unpack", second, first)
    } else put("write", takes.writes ? second : first)
    return args[takes.writes] && writable(args[takes.writes], tools.directory) ? undefined : CHANGES
  }
  /** Whether a piece is what a part of an archive or a file was opened as, and no path. */
  const isStream = (node: Node, seen: ReadonlySet<Node> = new Set()): boolean => {
    if (seen.has(node)) return false
    const here = new Set([...seen, node])
    if (kind(node) === "VariableExpression")
      return (
        !lost.has(variable(node)) && (given.get(variable(node))?.every(({ value }) => isStream(value, here)) ?? false)
      )
    if (kind(node) === "InvokeMemberExpression")
      return node.how === "Static"
        ? /^(?:open|openread|new)$/i.test(node.children[1].value) && typesIn(node.children[0].value)[0] !== "string"
        : /^open(?:read)?$/i.test(node.children[1].value)
    if (kind(node) === "Command")
      return nameFrom(node) === "new-object" && /memorystream$/i.test(node.children[1]?.value ?? "")
    return AROUND.has(kind(node)) && node.children.length === 1 && isStream(node.children[0], here)
  }
  const opened = (type: string, file: Node | undefined) => {
    if (file && isStream(file)) return undefined
    if (!file || !stays(file)) return astray(file) ? ELSEWHERE : strange(`[${type}]`)
    return type === "io.streamwriter" && !writable(file, tools.directory) ? CHANGES : undefined
  }

  // What stands anywhere in the command, whatever it does with it.
  for (const node of all) {
    const type = kind(node)
    if (!PIECES.has(type)) return strange(node.text || type)
    if ((type === "TypeExpression" || type === "TypeConstraint" || type === "Attribute") && !known(node.value))
      return typed(node.value)
    if (
      type === "BinaryExpression" &&
      /^(?:As|Is|IsNot)$/.test(node.how) &&
      kind(node.children[1]) !== "TypeExpression"
    )
      return strange(node.text)
    // `switch -File` reads what it is given the path of.
    if (type === "SwitchStatement" && /File/.test(node.how) && !stays(node.children[0])) return strange(node.text)
    if (type === "VariableExpression") {
      const name = node.value.toLowerCase()
      const holder = node.parent!
      const set = kind(holder) === "AssignmentStatement" && holder.children[0] === node
      if (HIDDEN.has(variable(node))) return strange(node.text)
      if (node.how === "Drive" && (!name.startsWith("env:") || (set ? !SETS.has(name.slice(4)) : filled(node))))
        return strange(node.text)
    }
    // Something else than what is written may be given a value by way of these.
    if (/^(?:Invoke)?MemberExpression$/.test(type)) {
      const member = node.children[1]
      if (isText(member) && /^(?:psobject|innerxml)$/i.test(member.value)) return strange(node.text)
      if (type === "MemberExpression" && filled(node) && kind(node.parent!) !== "AssignmentStatement")
        return strange(node.parent!.text)
    }
    if (type === "AssignmentStatement" && kind(node.children[0]) === "MemberExpression") {
      const [target, member] = node.children[0].children
      const fine =
        node.children[0].how === "Static"
          ? typesIn(target.value)[0] === "console" && /encoding$/i.test(member.value)
          : // What an XML document is given may name an address, which it opens.
            isText(member) && !/^(?:innerxml|xmlresolver)$/i.test(member.value) && !isFile(target)
      if (!fine) return strange(node.text)
    }
    if (type === "ExpandableStringExpression" || isText(node)) {
      const holder = node.parent!
      const pattern =
        (kind(holder) === "BinaryExpression" &&
          /(?:Match|Replace|Split|Like|Contains|In)$/i.test(holder.how) &&
          holder.children[0] !== node) ||
        (kind(holder) === "InvokeMemberExpression" &&
          holder.children[0] !== node &&
          /^(?:split|replace|trim\w*|escape|\w*indexof|contains|startswith|endswith|ismatch|match(?:es)?|select\w*nodes?)$/i.test(
            holder.children[1].value,
          ))
      if (
        !pattern &&
        !/[\r\n]/.test(node.value) &&
        node.value.length < 300 &&
        away(node.value) &&
        !SWITCH.test(node.value)
      )
        return ELSEWHERE
    }
  }

  // Then command after command, in the order they stand, since each may go to another folder.
  /** Whether the command writes a file of this name itself, before or while a program is started from it. */
  const writes = (file: string) =>
    all.some((node) => {
      const type = kind(node)
      const calls =
        type === "InvokeMemberExpression" && node.how === "Static"
          ? FILES[typesIn(node.children[0].value)[0]]
          : undefined
      const to =
        type === "FileRedirection"
          ? [node.children[0]]
          : type === "Command" && WRITES.has(nameFrom(node))
            ? argumentsOf(node).flatMap((item) =>
                item.named === undefined || roleOf(item.named) === "path" ? [item.node] : [],
              )
            : calls?.[node.children[1].value.toLowerCase()]?.writes !== undefined
              ? node.children.slice(2)
              : []
      return to.some((item) => {
        const name = says(item)
        // One put together while it runs may be any, unless how it ends is written.
        if (name !== undefined) return path.basename(name).toLowerCase() === path.basename(file).toLowerCase()
        const last = parts(item)?.at(-1)
        return !(typeof last === "string" && /\.\w+$/.test(last) && !/\.pyw?$/i.test(last)) && !isText(item)
      })
    })

  const command = async (node: Node): Promise<string | undefined> => {
    const said = strange(node.value)
    if (node.how === "Keyword") return said
    // `& { … }` and `. { … }` run what is in the block, each command of which comes after this one.
    if (kind(node.children[0]) === "ScriptBlockExpression") return undefined
    // `& $python a.py` runs what the variable says, when that is one plain text.
    const first = says(node.children[0])
    if (!first || node.how === "Dot") return said
    const name = nameOf(first)
    const args = argumentsOf(node)
    const plain = node.children.slice(1).filter((item) => !kind(item).endsWith("Redirection"))
    if (HOST.test(first)) return ELSEWHERE
    if (/[\\/]/.test(first)) {
      const file = resolved(first, folder)
      // A program by its place is one of the PC's, not one that came with a paper or that a run has made.
      if (!PYTHON.test(name) || !file || RECEIVED.test(file) || tools.inside(file)) return said
    }
    if (calls(first, node) && !PYTHON.test(name)) return undefined
    if (args.some(({ node: item }) => kind(item) === "VariableExpression" && item.how === "Splat")) return said

    /** What a program is given, as far as it can be told. */
    const texts = plain.flatMap((item) => {
      if (kind(item) !== "CommandParameter") return [says(item)]
      return item.children[0] ? [`-${item.value}:${says(item.children[0]) ?? ""}`] : [`-${item.value}`]
    })
    // What comes down the pipe may say the path as well.
    const pipeline = node.parent!
    const place = pipeline.children.indexOf(node)
    const paths = args.filter((item) => (item.named === undefined ? true : roleOf(item.named) === "path"))
    /** Why a path the command reads or writes is asked about. */
    const doubt = (skip: (item: Argument) => boolean = () => false) => {
      // `ls -R` is short for one that takes nothing after it, whichever of them it is.
      const short = (item: Node) => /^(?:get-childitem|gci|dir|ls)$/.test(name) && /^re?$/i.test(item.value)
      if (node.children.some((item) => kind(item) === "CommandParameter" && !roleOf(item.value) && !short(item)))
        return said
      const wrong = paths.find(
        (item) => !skip(item) && kind(item.node) !== "ScriptBlockExpression" && !stays(item.node),
      )
      if (wrong) return astray(wrong.node) ? ELSEWHERE : said
      // A command that moved somewhere no one can tell reads from there.
      return folder === undefined && !paths.every((item) => path.isAbsolute(says(item.node) ?? "")) ? said : undefined
    }
    const fed = place > 0 && !yields(pipeline, place, new Set())

    if (MOVES.has(name)) {
      const why = doubt()
      if (why || fed || paths.length > 1 || (tangled && paths.length)) return why ?? said
      if (name.startsWith("push") && folder !== undefined) back.push(folder)
      const to = says(paths[0]?.node)
      if (paths.length && /^\s*(?:[-+]\s*$|[^\\/:]{2,}:)/.test(to ?? "")) return said
      const goes = (base: string | undefined) => {
        const next = to === undefined ? undefined : resolved(to, base)
        return next === undefined ? [undefined] : there(next) || base === undefined ? [next] : [next, base]
      }
      const every = [...new Set(here().flatMap(goes))]
      const lostNow = every.includes(undefined)
      folder = lostNow ? undefined : every[0]
      strays = lostNow ? [] : every.slice(1).flatMap((item) => item ?? [])
      return undefined
    }
    if (BACK.has(name)) {
      const to = back.pop()
      if (to !== undefined || strays.length) folder = strays.length ? undefined : to
      strays = []
      return undefined
    }
    if (CHANGING.has(name)) {
      // What the run made itself, and what is temporary, it may clear away.
      if (!/^(?:remove-item|rm|del|erase|ri|rd|rmdir)$/.test(name) || doubt() || place > 0) return CHANGES
      const gone = paths.flatMap(({ node: item }) => (kind(item) === "ArrayLiteral" ? item.children : [item]))
      for (const [item, base] of gone.flatMap((item) => here().map((base) => [item, base] as const))) {
        const file = resolved(says(item) ?? "", base)
        if (!says(item) || !file) return CHANGES
        // `*.txt` may take with it what was there, unless the whole folder is the run's own.
        if (!(await tools.spare(/[*?[]/.test(file) ? path.dirname(file) : file))) return CHANGES
      }
      return gone.length ? undefined : CHANGES
    }
    if (name === "get-location" || name === "gl" || name === "pwd") return undefined
    if (READS.has(name)) {
      const pattern = /^(?:select-string|sls)$/.test(name) && !args.some((item) => /^pat/i.test(item.named ?? ""))
      const second =
        /^(?:get-childitem|gci|dir|ls|import-csv|ipcsv|join-path|get-itemproperty(?:value)?|gpv?|select-xml|get-command|gcm)$/.test(
          name,
        )
      const why = doubt((item) => (pattern && item.at === 0) || (second && item.at !== undefined && item.at > 0))
      return (
        why ?? (fed && !/^(?:select-string|sls|join-path|select-xml|format-hex|fhx)$/.test(name) ? said : undefined)
      )
    }
    if (WRITES.has(name)) {
      const kinds = node.children.filter((item) => kind(item) === "CommandParameter").map((item) => item.value)
      if (name === "new-item" || name === "ni") {
        const type = args.find((item) => /^(?:it\w*|t\w*)$/i.test(item.named ?? ""))
        if (type && !/^(?:file|directory|dir|d|f)$/i.test(says(type.node) ?? "")) return said
      }
      const from = args.find(
        (item) => item.named !== undefined && roleOf(item.named) === "path" && !/^d/i.test(item.named),
      )
      const unnamed = args.filter((item) => item.named === undefined)
      if (/^(?:copy-item|cp|copy|cpi|expand-archive|compress-archive)$/.test(name)) {
        const why = doubt()
        if (why || fed) return why ?? said
        const to =
          args.find((item) => /^d/i.test(item.named ?? "") && roleOf(item.named!) === "path") ?? unnamed[from ? 0 : 1]
        if (!name.startsWith("compress")) {
          const taken = (from ? [from] : unnamed.slice(0, 1)).flatMap(({ node: item }) =>
            kind(item) === "ArrayLiteral" ? item.children : [item],
          )
          for (const base of here()) {
            const files = taken.map((item) => says(item) && resolved(says(item)!, base))
            const into = to ? says(to.node) && resolved(says(to.node)!, base) : base
            const named = files.length && files.every((file) => file) ? (files as string[]) : undefined
            const unpacks = name === "expand-archive"
            if (tools.brings?.(named, into || undefined, unpacks, puts)) return BRINGS
            for (const file of named ?? [undefined]) put(unpacks ? "unpack" : "copy", into || undefined, file)
          }
        } else for (const base of here()) put("write", written(to?.node, base))
        // Without a place it goes to the folder the command stands in.
        return here().every((base) => (to ? writable(to.node, base) : base !== undefined && tools.inside(base)))
          ? undefined
          : CHANGES
      }
      if (name === "new-temporaryfile") return undefined
      const every = name === "new-item" || name === "ni" || name === "mkdir" || name === "md"
      const told = every ? paths : from ? [from] : unnamed.slice(0, 1)
      const why = doubt((item) => !told.includes(item))
      if (why) return why
      if (/^tee/.test(name) && !told.length && kinds.some((item) => /^va/i.test(item))) return undefined
      for (const base of here()) for (const { node: item } of told) put("write", written(item, base))
      return told.length && told.every((item) => here().every((base) => writable(item.node, base)))
        ? undefined
        : CHANGES
    }
    if (name === "add-type") {
      const fine = (item: Node): boolean =>
        kind(item) === "ArrayLiteral"
          ? item.children.every(fine)
          : isText(item) && /^(?:System|Microsoft\.VisualBasic|PresentationCore|WindowsBase)[\w.]*$/i.test(item.value)
      const [how, ...more] = plain
      return kind(how) === "CommandParameter" &&
        /^(?:as\w*|an)$/i.test(how.value) &&
        [...how.children, ...more].every(fine)
        ? undefined
        : said
    }
    if (name === "new-object") {
      const type =
        args.find((item) => item.at === 0 || /^t/i.test(item.named ?? ""))?.node ?? plain.find((item) => isText(item))
      if (plain.some((item) => kind(item) === "CommandParameter" && /^c/i.test(item.value)) || !type || !isText(type))
        return said
      if (!known(type.value)) return typed(type.value)
      const [made] = typesIn(type.value)
      // What it is made with may be the address of something to open.
      if (
        plain.some((item) => kind(item) === "CommandParameter" && /^p/i.test(item.value)) &&
        !/(?:^|\.)ps(?:custom)?object$/i.test(type.value)
      )
        return said
      if (!OPENED.test(made)) return undefined
      return opened(made, firstOf(plain.find((item) => item !== type && kind(item) !== "CommandParameter")))
    }
    if (name === "get-process" || name === "gps" || name === "ps")
      return plain.some((item) => kind(item) === "CommandParameter" && /^c/i.test(item.value)) ? said : undefined
    if (/^pip3?$/.test(name)) return lists(texts) ? undefined : INTERNET
    if (Object.hasOwn(TELLS, name)) {
      const told = plain.every((item) => kind(item) !== "CommandParameter" || TELLS[name].test(item.value))
      const [of, more] = args.filter((item) => item.at !== undefined || /^classname$/i.test(item.named ?? ""))
      const known = name !== "get-ciminstance" || (!more && CLASSES.has(says(of?.node)?.toLowerCase() ?? ""))
      return told && known ? undefined : said
    }
    if (name === "findstr") {
      // `/F:`, `/G:` and `/D:` name files and folders to look in; the first word is what is looked for, unless `/C:` is.
      const switches = plain.filter((_, index) => /^[-/]/.test(texts[index] ?? ""))
      const files = plain
        .filter((item) => !switches.includes(item))
        .slice(texts.some((text) => /^\/c:/i.test(text ?? "")) ? 0 : 1)
      return texts.every((text) => text !== undefined && !text.includes('"')) &&
        switches.every((item) => /^[-/](?:[belrsixvnmop]+|c:.*)$/is.test(says(item) ?? `-${item.value}`)) &&
        files.every((item) => stays(item))
        ? undefined
        : said
    }
    if (PLAIN.has(name)) {
      if (!/^(?:foreach-object|foreach|%)$/.test(name)) return undefined
      // `| % Trim` reads what it names or calls it.
      const [what, ...more] = args.filter((item) => item.named === undefined || /^m/i.test(item.named))
      if (!what || !isText(what.node))
        return args.every((item) => ["ScriptBlockExpression", "ArrayLiteral"].includes(kind(item.node)))
          ? undefined
          : said
      const member = what.node.value.toLowerCase()
      return (
        more.length
          ? /^(?:split|trim\w*|padleft|padright|substring|tostring)$/.test(member)
          : HAS.has(member) || /[^\x00-\x7f]/.test(member)
      )
        ? undefined
        : said
    }
    if (PYTHON.test(name)) {
      if (folder === undefined) return said
      const prior = pipeline.children[place - 1]
      const fedText = prior && kind(prior) !== "Command" ? says(prior) : undefined
      const piped = fedText === undefined ? (prior ? ["\u0001"] : []) : [fedText]
      const started = { program: first, args: texts, folder, piped }
      const file = texts.find((item) => item !== undefined && /\.pyw?$/i.test(item))
      if (file !== undefined && writes(file)) {
        const text = contents(file)
        return text === undefined ? said : tools.python({ ...started, script: { file, text } })
      }
      const why = await tools.python(started)
      const code = texts.findIndex((item) => /^-[A-Za-z]*c$/.test(item ?? ""))
      const bare = code < 0 ? undefined : texts[code + 1]
      // The same text without the quotes that are lost on the way may say something else.
      if (why || !bare?.includes('"')) return why
      return tools.python({ ...started, args: texts.map((item, index) => (index === code + 1 ? handed(bare) : item)) })
    }
    if (name === "cmd") {
      if (
        folder === undefined ||
        strays.length ||
        !/^\/[ck]$/i.test(texts[0] ?? "") ||
        texts.some((text) => text === undefined || text.includes('"'))
      )
        return said
      return tools.cmd(texts.slice(1).join(" "), folder)
    }
    if (name === "powershell" || name === "pwsh") {
      const text = plain.findIndex((item) => kind(item) === "CommandParameter" && /^c(?:o\w*)?$/i.test(item.value))
      // What stands before says only how it starts: without a profile, or whatever the PC says of scripts.
      const settles = (item: Node, index: number) =>
        kind(item) === "CommandParameter"
          ? /^(?:nop\w*|noni\w*|nol\w*|ex\w*|ep|w|wi\w*|sta|mta)$/i.test(item.value) && !item.children.length
          : isText(item) && /^(?:ex\w*|ep|w|wi\w*)$/i.test(plain[index - 1]?.value ?? "")
      if (folder === undefined || strays.length || text < 0 || !plain.slice(0, text).every(settles)) return said
      const rest = plain.slice(text + 1)
      if (rest.length === 1 && kind(rest[0]) === "ScriptBlockExpression") return undefined
      const given = rest.map((item) => (kind(item) === "CommandParameter" ? undefined : says(item)))
      const whole = given.join(" ").trim()
      // `-` is what comes down the pipe.
      if (!whole || whole === "-" || given.includes(undefined)) return said
      return (
        (await tools.again(whole, folder, name)) ??
        (whole.includes('"') ? tools.again(handed(whole), folder, name) : undefined)
      )
    }
    // Any program of the PC may say what it is. Without a dash the word may be a file it is to run.
    const about = (item: Node) =>
      kind(item) === "CommandParameter"
        ? !item.children.length && /^(?:v|version|h|help|\?)$/i.test(item.value)
        : /^--?(?:v|version|h|help|\?)$/i.test(says(item) ?? "")
    if (plain.length && plain.every(about)) return undefined
    return name === "git" ? GIT : REACHES.test(name) ? INTERNET : strange(first)
  }
  /** The first thing in brackets or in a list. */
  const firstOf = (node: Node | undefined): Node | undefined =>
    node && node.children[0] && (AROUND.has(kind(node)) || kind(node).startsWith("Array"))
      ? firstOf(node.children[0])
      : node
  /** What the command writes to a file, when it is one plain text. */
  const contents = (file: string) => {
    const same = (item: Node | undefined) =>
      path.basename(says(item) ?? "").toLowerCase() === path.basename(file).toLowerCase()
    const texts = all.flatMap((node): (string | undefined)[] => {
      if (kind(node) === "FileRedirection") return same(node.children[0]) ? [undefined] : []
      if (kind(node) === "InvokeMemberExpression") return node.children.slice(2).some(same) ? [undefined] : []
      if (kind(node) !== "Command" || !WRITES.has(nameFrom(node))) return []
      const args = argumentsOf(node)
      if (!args.some((item) => same(item.node))) return []
      // What is put after what is there leaves that in it, and a copy is of another file.
      if (!/^(?:set-content|out-file|new-item|ni)$/.test(nameFrom(node))) return [undefined]
      if (node.children.some((item) => kind(item) === "CommandParameter" && /^(?:a|noc)/i.test(item.value)))
        return [undefined]
      const value = args.find((item) => (item.named ? /^v/i.test(item.named) : item.at === 1))?.node
      const pipeline = node.parent!
      return [says(value ?? pipeline.children[pipeline.children.indexOf(node) - 1])]
    })
    return texts.length === 1 ? texts[0] : undefined
  }

  for (const node of all) {
    const type = kind(node)
    if (type === "Command") {
      where.set(node, here())
      const reason = await command(node)
      if (reason) return reason
    }
    if (type === "InvokeMemberExpression") {
      const reason = call(node)
      if (reason) return reason
    }
    if (type === "FileRedirection") {
      const [to] = node.children
      if (kind(to) === "VariableExpression" && variable(to) === "null" && !own("null")) continue
      if (!stays(to)) return astray(to) ? ELSEWHERE : strange(node.text)
      if (!here().every((base) => writable(to, base))) return CHANGES
      for (const base of here()) put("write", written(to, base))
    }
  }
  return undefined
}
