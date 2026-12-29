export * as SchedulePowerShell from "./powershell.js"

import path from "path"
import { ScheduleParse } from "./parse.js"

type Node = ScheduleParse.Node

// What a PowerShell command may be made of to go on unasked when a schedule runs it. Everything has to be known: each
// piece of the language, command, type and call in it, and that no path in it is put together into another computer's
// folder. What is not on these lists may well be harmless, and is asked about all the same.

export interface Tools {
  /** The folder the command starts in. */
  readonly directory: string
  /** Whether a file may be written to: one in the 작업실, or among the temporary ones. */
  readonly inside: (file: string) => boolean
  /**
   * Looks at a Python program the command starts: its arguments, where a value made while it runs is nothing, the
   * folder it starts in, and what comes down the pipe.
   */
  readonly python: (
    args: readonly (string | undefined)[],
    folder: string,
    piped: readonly string[],
  ) => Promise<string | undefined>
  /** Looks at a command given to cmd as a text. */
  readonly cmd: (text: string) => string | undefined
  /** Looks at a command given to another PowerShell as a text, or as a file with what it is given. */
  readonly again: (
    text: string | { readonly file: string; readonly args: readonly ScheduleParse.Node[] },
    folder: string,
  ) => Promise<string | undefined>
  /** Whether a file or a folder is a temporary one, or came about in this run, so that nothing is lost with it. */
  readonly spare: (file: string) => Promise<boolean>
}

export const INTERNET = "인터넷으로 내보내거나 받아 올 수 있는 명령이에요."
export const ELSEWHERE = "다른 컴퓨터의 폴더를 여는 명령이에요."
export const CHANGES = "파일을 지우거나 옮기거나, 작업실 밖의 파일을 고치는 명령이에요."
export const unknown = (what: string) =>
  `무엇을 하는지 미리 알 수 없는 명령이에요: ${what.replace(/\s+/g, " ").slice(0, 80)}`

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
  get-culture get-uiculture new-timespan start-sleep sleep format-table ft format-list fl format-wide fw format-hex
  out-string oss out-null out-default out-host oh write-output echo write write-host write-error write-warning
  write-verbose write-information write-progress write-debug convertto-json convertfrom-json convertto-csv
  convertfrom-csv convertto-html convertto-xml convertfrom-stringdata get-member gm get-host get-command gcm get-alias
  get-psdrive get-timezone get-history clear-host cls get-variable gv set-strictmode get-error
  get-process gps ps whoami hostname chcp`)
// Commands that read what is at a path.
const READS = words(`
  get-childitem gci dir ls get-item gi get-content gc cat type test-path resolve-path rvpa convert-path cvpa split-path
  join-path select-string sls import-csv ipcsv get-filehash get-itemproperty gp get-itempropertyvalue gpv get-acl
  select-xml findstr tree`)
// Commands that write to a path: the one it is told, or the one that comes last.
const WRITES = words(`
  set-content add-content ac out-file tee-object tee new-item ni mkdir md export-csv epcsv copy-item cp copy cpi
  expand-archive compress-archive new-temporaryfile`)
const CHANGING = words(`
  remove-item rm del erase ri rd rmdir move-item mv move mi rename-item ren rni clear-content clc clear-item cli
  clear-recyclebin set-item si set-itemproperty sp remove-itemproperty rp`)
const MOVES = words("set-location cd chdir sl push-location pushd")
const BACK = words("pop-location popd")
const LISTS = words(`
  get-childitem gci dir ls get-item gi resolve-path rvpa convert-path cvpa get-location gl pwd new-item ni mkdir md
  new-temporaryfile`)
const PASSES = words("select-object select where-object where ? sort-object sort get-unique gu tee-object tee")

// What follows these is a value and not a path, by PowerShell's names, which may be cut short.
const VALUED = `
  encoding value filter include exclude pattern delimiter totalcount head first last tail skip skiplast depth itemtype
  type inputobject context separator width header erroraction ea errorvariable outbuffer property expandproperty
  algorithm compressionlevel readcount attributes stream unique culture xpath namespace`
  .trim()
  .split(/\s+/)
const PATHS =
  `path literalpath lp pspath destination destinationpath filepath name newname childpath additionalchildpath
  outputpath target`
    .trim()
    .split(/\s+/)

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
  selectnodes selectsinglenode getelementsbytagname getattribute hasattribute loadxml createelement createtextnode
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
const HOST = /^\s*(?:[\w.\\]+::)?[\\/]{2}[^\\/\s]/

/** A path as PowerShell takes it, whose `~` is the person's own folder. */
const full = (folder: string, said: string) =>
  path.resolve(folder, said.trim().replace(/^~(?=[\\/]|$)/, process.env.USERPROFILE ?? process.env.HOME ?? "~"))
const kind = (node: Node | undefined) => node?.type.replace(/Ast$/, "") ?? ""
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
const cutShort = (name: string, all: readonly string[]) => all.some((full) => full.startsWith(name.toLowerCase()))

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
      else if (cutShort(node.value, PATHS) || cutShort(node.value, VALUED)) named = node.value
      continue
    }
    found.push(named === undefined ? { node, at: at++ } : { named, node })
    named = undefined
  }
  return found
}

/** Why a command is asked about; nothing when all of it is known. */
export async function look(
  root: Node,
  tools: Tools,
  script?: { readonly folder: string; readonly args: readonly Node[] },
): Promise<string | undefined> {
  const args = script?.args ?? []
  const all = [...ScheduleParse.within(root)]

  // What each variable is given anywhere in the command, and those given something no one can follow.
  const given = new Map<string, Node[]>()
  const lost = new Set<string>()
  const give = (name: string, node: Node | undefined) =>
    node ? given.set(name, [...(given.get(name) ?? []), node]) : lost.add(name)
  /** What a function's parameter is given wherever the function is called, or the script's own; nothing if unknown. */
  const passed = (parameter: Node): readonly Node[] | undefined => {
    const list = parameter.parent!
    const block = kind(list) === "ParamBlock" ? list.parent! : undefined
    const owner = block ? block.parent : list
    const place = list.children.filter((item) => kind(item) === "Parameter").indexOf(parameter)
    const taken = (items: readonly Node[]) => {
      const named = items.findIndex(
        (item) => kind(item) === "CommandParameter" && item.value.toLowerCase() === parameter.value.toLowerCase(),
      )
      if (named >= 0) return items[named].children[0] ?? items[named + 1]
      return items.some((item) => kind(item) === "CommandParameter") ? undefined : items[place]
    }
    if (!owner) return args[place] || args.length ? [taken(args)].flatMap((item) => item ?? []) : []
    if (kind(owner) !== "FunctionDefinition") return undefined
    const found: Node[] = []
    for (const call of all) {
      if (
        kind(call) !== "Command" ||
        !isText(call.children[0]) ||
        call.children[0].value.toLowerCase() !== owner.value.toLowerCase()
      )
        continue
      if (call.children.some((item) => item.how === "Splat")) return undefined
      const value = taken(call.children.slice(1))
      if (value) found.push(value)
      else if (call.children.length > place + 1) return undefined
    }
    return found
  }
  for (const node of all) {
    const [left, right] = node.children
    if (kind(node) === "AssignmentStatement") {
      const target = kind(left) === "ConvertExpression" ? left.children.at(-1)! : left
      if (kind(target) === "VariableExpression") give(variable(target), right)
      if (kind(target) === "ArrayLiteral") for (const item of target.children) give(variable(item), undefined)
    }
    if (kind(node) === "ForEachStatement") give(variable(left), right)
    if (kind(node) === "Parameter") {
      const name = node.value.toLowerCase()
      for (const value of passed(node) ?? [undefined]) give(name, value)
      // Its name stands among its pieces, and after that what it is when it is given nothing.
      const usual = node.children[node.children.findIndex((child) => kind(child) === "VariableExpression") + 1]
      if (usual) give(name, usual)
    }
    if (kind(node) === "ConvertExpression" && typesIn(left.value).includes("ref")) lost.add(variable(right))
    // `-OutVariable x` and the like give one as well.
    if (kind(node) === "CommandParameter" && /^(?:\w*v|\w+va\w*)$/i.test(node.value)) {
      const siblings = node.parent!.children
      const named = node.children[0] ?? siblings[siblings.indexOf(node) + 1]
      if (named && isText(named)) lost.add(named.value.replace(/^\+/, "").toLowerCase())
    }
  }
  const functions = new Set(
    all.flatMap((node) => (kind(node) === "FunctionDefinition" ? node.value.toLowerCase() : [])),
  )

  /** Whether a text a path begins with leads neither to another computer nor out of the files. */
  const begins = (text: string) =>
    text !== "" && !/^\s*[\\/]\s*$|^\s*[\\/]{2}|::/.test(text) && (!/^[^\\/:]{2,}:/.test(text) || /^env:/i.test(text))

  /** Whether a path is one of this computer whatever comes of it, so that none is put together out of pieces. */
  const stays = (node: Node | undefined, seen: ReadonlySet<Node> = new Set()): boolean => {
    if (!node || seen.has(node)) return false
    const here = new Set([...seen, node])
    const of = (inner: Node | undefined) => stays(inner, here)
    switch (kind(node)) {
      case "ConstantExpression":
        return true
      case "StringConstantExpression":
        return begins(node.value)
      case "ExpandableStringExpression": {
        const lead = /^[^$]*/.exec(node.value)![0]
        if (/[\\/]{2}/.test(node.value) || /^\s*[\\/]/.test(lead) || (lead && !begins(lead))) return false
        // Once a folder is named, what follows leads only into it; before that, each piece may be the beginning.
        return /[\\/]/.test(lead) || node.children.every(of)
      }
      case "VariableExpression": {
        const name = variable(node)
        if (node.how === "Drive") return PLACES.has(name.replace(/^env:/, "")) && name.startsWith("env:")
        if (name === "_" || name === "psitem") return comes(node, here)
        if (name === "psscriptroot") return script !== undefined
        if (lost.has(name) || node.how === "Splat") return false
        return given.get(name)?.every(of) ?? AUTOMATIC.has(name)
      }
      case "MemberExpression": {
        const [target, member] = node.children
        if (node.how === "Static")
          return typesIn(target.value)[0] === "environment" && /^currentdirectory$/i.test(member.value)
        return (
          isText(member) &&
          /^(?:fullname|name|basename|directoryname|directory|parent|path|root|value)$/i.test(member.value) &&
          of(target)
        )
      }
      case "InvokeMemberExpression": {
        const [target, member, ...args] = node.children
        if (node.how !== "Static") return isText(member) && /^tostring$/i.test(member.value) && of(target)
        const type = typesIn(target.value)[0]
        if (type === "environment") return /^getfolderpath$/i.test(member.value)
        if (type === "io.path") return /^get(?:temp|random)/i.test(member.value) || (args.length > 0 && args.every(of))
        return type === "io.directory" && (args.length === 0 || of(args[0]))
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
        return of(node.children[0])
      case "ConvertExpression":
        // `[char]92` is a backslash, half of the way to another computer.
        return (
          typesIn(node.children[0].value).every((type) =>
            /^(?:string|object|array|io\.(?:file|directory)info)$/.test(type),
          ) && of(node.children.at(-1))
        )
      case "IfStatement":
        return node.children.filter((child) => kind(child) === "StatementBlock").every(of)
      case "BinaryExpression": {
        const [left, right] = node.children
        if (node.how === "Plus")
          return (
            of(left) &&
            (isText(right)
              ? !/^[\\/]{2}/.test(right.value) &&
                (!right.value.includes(":") || (isText(left) && /[\\/]/.test(left.value)))
              : of(right))
          )
        if (node.how === "Join") return of(left) && isText(right) && !/[\\/]{2}/.test(right.value)
        if (node.how !== "Format" || !isText(left) || /[\\/]{2}/.test(left.value)) return false
        const lead = /^[^{]*/.exec(left.value)![0]
        return lead !== "" && begins(lead) && !/^\s*[\\/]/.test(lead) && (/[\\/]/.test(lead) || of(right))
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
    const name = isText(last.children[0]) ? nameOf(last.children[0].value) : ""
    if (LISTS.has(name) || name === "join-path" || name === "split-path") return true
    if (name === "get-date" || name === "date")
      return argumentsOf(last).every(({ node }) => isText(node) && !/^[\\/]/.test(node.value))
    if (PASSES.has(name)) return yields(pipeline, count - 1, seen)
    if (name !== "foreach-object" && name !== "foreach" && name !== "%") return false
    const [block, ...more] = argumentsOf(last)
    if (!block || more.length) return false
    return isText(block.node)
      ? /^(?:fullname|name|basename|directoryname)$/i.test(block.node.value) && yields(pipeline, count - 1, seen)
      : stays(block.node, seen)
  }
  /** Whether what `$_` stands for in a block is a file of this computer. */
  const comes = (node: Node, seen: ReadonlySet<Node>): boolean => {
    for (let at = node.parent; at; at = at.parent) {
      if (kind(at) !== "ScriptBlockExpression") continue
      let holder = at.parent!
      while (
        ["CommandParameter", "ArrayLiteral", "Hashtable", "Pipeline", "CommandExpression"].includes(kind(holder)) &&
        holder.parent
      )
        holder = holder.parent
      if (kind(holder) === "InvokeMemberExpression") return stays(holder.children[0], seen)
      if (kind(holder) !== "Command") return false
      const pipeline = holder.parent!
      return yields(pipeline, pipeline.children.indexOf(holder), seen)
    }
    return false
  }

  const blocks = (node: Node): boolean =>
    !!node.parent && (kind(node.parent) === "ScriptBlockExpression" || blocks(node.parent))
  const empty = (name: string) => !given.has(name) && !lost.has(name) && !FILLED.test(name)

  /** What a piece says, when that can be told without running it. */
  const says = (node: Node | undefined, folder: string, seen: ReadonlySet<Node> = new Set()): string | undefined => {
    if (!node || seen.has(node)) return undefined
    const here = new Set([...seen, node])
    const of = (inner: Node | undefined) => says(inner, folder, here)
    switch (kind(node)) {
      case "ConstantExpression":
      case "StringConstantExpression":
        return node.value
      case "ExpandableStringExpression": {
        let at = 0
        let whole: string | undefined = ""
        for (const child of node.children) {
          const said = of(child)
          const mark =
            kind(child) === "VariableExpression" &&
            [`\${${child.value}}`, `$${child.value}`].find((text) => node.value.indexOf(text, at) >= 0)
          if (said === undefined || !mark || whole === undefined) return undefined
          const place = node.value.indexOf(mark, at)
          whole += node.value.slice(at, place) + said
          at = place + mark.length
        }
        return whole === undefined ? undefined : whole + node.value.slice(at)
      }
      case "VariableExpression": {
        const name = variable(node)
        if (node.how === "Drive")
          return PLACES.has(name.slice(4)) && name.startsWith("env:") ? process.env[name.slice(4)] : undefined
        if (name === "pwd") return folder
        if (name === "psscriptroot") return script?.folder ?? ""
        // Outside a block there is nothing it stands for.
        if (name === "_" && !blocks(node)) return ""
        if (name === "home") return process.env.USERPROFILE
        if (name === "null" || empty(name)) return ""
        const values = given.get(name)
        return values?.length === 1 && !lost.has(name) ? of(values[0]) : undefined
      }
      case "MemberExpression":
        // What is asked of a variable that is empty is empty too.
        if (kind(node.children[0]) === "VariableExpression" && empty(variable(node.children[0]))) return ""
        return kind(node.children[0]) !== "TypeExpression" &&
          /^(?:path|fullname|providerpath)$/i.test(node.children[1].value)
          ? of(node.children[0])
          : undefined
      case "InvokeMemberExpression": {
        const [target, member, ...args] = node.children
        if (node.how !== "Static" || typesIn(target.value)[0] !== "io.path") return undefined
        if (/^gettemp(?:path|filename)$/i.test(member.value)) return process.env.TEMP
        const parts = args.map(of)
        return /^(?:combine|join)$/i.test(member.value) && parts.every((part) => part !== undefined)
          ? parts.join("\\")
          : undefined
      }
      case "BinaryExpression": {
        const [left, right] = [of(node.children[0]), of(node.children[1])]
        return node.how === "Plus" && left !== undefined && right !== undefined ? left + right : undefined
      }
      case "Pipeline": {
        const [only, more] = node.children
        if (more) return undefined
        if (kind(only) !== "Command") return of(only)
        const name = isText(only.children[0]) ? nameOf(only.children[0].value) : ""
        if (["get-location", "gl", "pwd"].includes(name)) return folder
        if (name === "new-temporaryfile") return process.env.TEMP
        const parts = argumentsOf(only).map((item) => of(item.node))
        return name === "join-path" && parts.length === 2 && parts.every((part) => part !== undefined)
          ? parts.join("\\")
          : undefined
      }
      case "ParenExpression":
      case "SubExpression":
      case "StatementBlock":
      case "CommandExpression":
      case "ConvertExpression":
        return node.children.length === (kind(node) === "ConvertExpression" ? 2 : 1)
          ? of(node.children.at(-1))
          : undefined
      default:
        return undefined
    }
  }
  /** Whether a path to write to is in the 작업실; one of a file listed there, or named after one, is. */
  const writable = (node: Node, folder: string): boolean => {
    const said = says(node, folder)
    // `env:PATH` and the like are written to as files are.
    if (said !== undefined)
      return /^nul$/i.test(said) || (!/^\s*[^\\/:]{2,}:/.test(said) && tools.inside(full(folder, said)))
    if (kind(node) === "ExpandableStringExpression") {
      const lead = /^[^$]*/.exec(node.value)![0]
      const [first, ...rest] = node.children
      if (/\.\.[\\/]/.test(node.value)) return false
      const said = lead || says(first, folder)
      if (said === undefined) return names(node, folder)
      return (
        tools.inside(full(folder, `${said}\\x`)) && (lead ? node.children : rest).every((child) => names(child, folder))
      )
    }
    if (kind(node) === "MemberExpression" && /^(?:fullname|path|directoryname)$/i.test(node.children[1].value))
      return listed(node.children[0], folder)
    if (kind(node) === "BinaryExpression" && node.how === "Plus") {
      const [left, right] = node.children
      const said = says(right, folder)
      return writable(left, folder) && (said === undefined ? names(right, folder) : !/\.\.[\\/]/.test(said))
    }
    if (
      kind(node) === "InvokeMemberExpression" &&
      node.how === "Static" &&
      typesIn(node.children[0].value)[0] === "io.path"
    ) {
      const [, member, first, ...more] = node.children
      return (
        /^(?:combine|join|changeextension)$/i.test(member.value) &&
        !!first &&
        writable(first, folder) &&
        more.every((item) => names(item, folder))
      )
    }
    if (kind(node) === "VariableExpression") {
      const name = variable(node)
      if (name === "_" || name === "psitem") return listed(node, folder)
      return !lost.has(name) && (given.get(name)?.every((value) => writable(value, folder)) ?? false)
    }
    if (kind(node) === "Pipeline" && node.children.length === 1 && kind(node.children[0]) === "Command") {
      const command = node.children[0]
      if (!isText(command.children[0]) || nameOf(command.children[0].value) !== "join-path") return listed(node, folder)
      const [first, ...more] = argumentsOf(command)
      return !!first && writable(first.node, folder) && more.every((item) => names(item.node, folder))
    }
    if (
      ["ParenExpression", "SubExpression", "CommandExpression", "ConvertExpression"].includes(kind(node)) &&
      node.children.length
    )
      return writable(node.children.at(-1)!, folder)
    return listed(node, folder)
  }
  /** Whether a piece is only a name, which leads to no other folder: a file's own, a number, or a plain text. */
  const names = (node: Node, folder: string, seen: ReadonlySet<Node> = new Set()): boolean => {
    if (seen.has(node)) return false
    const here = new Set([...seen, node])
    const said = says(node, folder)
    if (said !== undefined) return !/\.\.(?:[\\/]|$)|^[\\/]|:/.test(said)
    if (kind(node) === "MemberExpression")
      return (
        /^(?:name|basename|extension|length|count|year|month|day)$/i.test(node.children[1].value) &&
        (stays(node.children[0]) || /^(?:length|count|year|month|day)$/i.test(node.children[1].value))
      )
    if (kind(node) === "VariableExpression")
      return (
        !lost.has(variable(node)) && (given.get(variable(node))?.every((value) => names(value, folder, here)) ?? false)
      )
    if (kind(node) === "InvokeMemberExpression")
      return node.how !== "Static" && /^tostring$/i.test(node.children[1].value)
    if (kind(node) === "Pipeline" && node.children.length === 1) {
      const [command] = node.children
      if (kind(command) !== "Command") return names(command, folder, here)
      return (
        isText(command.children[0]) &&
        /^(?:get-date|date)$/i.test(command.children[0].value) &&
        yields(node, 1, new Set())
      )
    }
    if (
      [
        "ExpandableStringExpression",
        "BinaryExpression",
        "ParenExpression",
        "SubExpression",
        "StatementBlock",
        "CommandExpression",
        "ForEachStatement",
      ].includes(kind(node))
    )
      return (
        !/\.\.|[\\/:]/.test(
          kind(node) === "ExpandableStringExpression" ? node.value.replace(/\$\([^)]*\)/g, "") : "",
        ) &&
        node.children.length > 0 &&
        node.children.every((child) => (isText(child) ? !/\.\.|[\\/:]/.test(child.value) : names(child, folder, here)))
      )
    return false
  }
  /** Whether a piece stands for files listed in the 작업실. */
  const listed = (node: Node, folder: string): boolean => {
    if (!stays(node)) return false
    const sources = [...reach(node)]
    return (
      sources.length > 0 &&
      sources.every((command) => {
        const paths = argumentsOf(command).filter((item) =>
          item.named === undefined ? item.at === 0 : cutShort(item.named, PATHS),
        )
        return paths.every((item) => {
          const said = says(item.node, folder)
          return said === undefined ? writable(item.node, folder) : tools.inside(full(folder, said))
        })
      })
    )
  }
  /** The commands that list the files a piece stands for. */
  function* reach(node: Node, seen: ReadonlySet<Node> = new Set()): Generator<Node> {
    if (seen.has(node)) return
    const here = new Set([...seen, node])
    if (kind(node) === "VariableExpression") {
      const name = variable(node)
      if (name === "_" || name === "psitem") {
        for (let at = node.parent; at; at = at.parent)
          if (kind(at) === "Pipeline" && at.children.length > 1) return yield* reach(at.children[0], here)
        return
      }
      for (const value of given.get(name) ?? []) yield* reach(value, here)
      return
    }
    if (kind(node) === "Command") {
      if (isText(node.children[0]) && LISTS.has(nameOf(node.children[0].value))) yield node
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
        if (name === "_" || name === "psitem") return comes(node, new Set())
        return lost.has(name) || (given.get(name) ?? []).some((value) => isFile(value, here))
      }
      case "Pipeline": {
        const last = node.children.at(-1)!
        if (kind(last) !== "Command") return isFile(last, here)
        return (
          yields(node, node.children.length, new Set()) &&
          !/^(?:join-path|split-path|get-date|date|convert-path|cvpa)$/i.test(last.children[0].value)
        )
      }
      case "ConvertExpression":
      case "TypeExpression":
        return (
          typesIn(node.children[0]?.value ?? node.value).some((type) => type.startsWith("io.")) ||
          (kind(node) === "ConvertExpression" &&
            !typesIn(node.children[0].value).includes("string") &&
            isFile(node.children.at(-1)!, here))
        )
      case "InvokeMemberExpression":
        return (
          node.how === "Static" &&
          typesIn(node.children[0].value).some((type) => /^io\.(?:file|directory)info$/.test(type))
        )
      case "ParenExpression":
      case "SubExpression":
      case "ArrayExpression":
      case "CommandExpression":
      case "IndexExpression":
        return node.children.some((child) => isFile(child, here))
      default:
        return false
    }
  }

  const known = (name: string) => typesIn(name).every((type) => TYPES.has(type))
  const typed = (name: string) => (/^(?:system\.)?net\.(?!webutility)/i.test(name) ? INTERNET : unknown(`[${name}]`))
  /** Why a call on a value or a type is asked about. */
  const call = (node: Node, folder: string): string | undefined => {
    const [target, member, ...args] = node.children
    const said = unknown(`.${member?.value ?? ""}(…)`)
    if (!isText(member)) return said
    const name = member.value.toLowerCase()
    if (node.how !== "Static") {
      if (name === "gettype" && args.length) return said
      if (name === "open") return args.length ? said : undefined
      if (name === "load" || name === "save")
        return args.length === 1 && stays(args[0]) && (name === "load" || writable(args[0], folder))
          ? undefined
          : args.some((arg) => /^https?:/i.test(says(arg, folder) ?? ""))
            ? INTERNET
            : said
      // `.ForEach('Delete')` calls what the text names.
      if (name === "foreach" || name === "where") return kind(args[0]) === "ScriptBlockExpression" ? undefined : said
      if (/^(?:replace|exists|openread|opentext)$/.test(name) && isFile(target))
        return /^open/.test(name) ? undefined : said
      return CALLS.has(name)
        ? undefined
        : /^(?:upload|download|send|post|connect|getresponse|getasync)/.test(name)
          ? INTERNET
          : said
    }
    if (kind(target) !== "TypeExpression") return said
    const type = typesIn(target.value)[0]
    if (name === "new") return OPENED.test(type) ? opened(type, args[0], folder) : undefined
    const calls = FILES[type]
    if (!calls)
      return CALLS.has(name) || (type === "math" && !/invoke/.test(name))
        ? undefined
        : unknown(`[${target.value}]::${member.value}`)
    const takes = calls[name]
    if (!takes) return /^(?:delete|move|replace)$/.test(name) ? CHANGES : unknown(`[${target.value}]::${member.value}`)
    if (takes.at.some((at) => args[at] !== undefined && !stays(args[at])))
      return args.some((arg) => HOST.test(says(arg, folder) ?? ""))
        ? ELSEWHERE
        : unknown(`[${target.value}]::${member.value}`)
    return takes.writes !== undefined && (!args[takes.writes] || !writable(args[takes.writes], folder))
      ? CHANGES
      : undefined
  }
  /** Whether a piece is what a part of an archive or a file was opened as, and no path. */
  const isStream = (node: Node, seen: ReadonlySet<Node> = new Set()): boolean => {
    if (seen.has(node)) return false
    const here = new Set([...seen, node])
    if (kind(node) === "VariableExpression")
      return !lost.has(variable(node)) && (given.get(variable(node))?.every((value) => isStream(value, here)) ?? false)
    if (kind(node) === "InvokeMemberExpression")
      return node.how === "Static"
        ? /^(?:open|openread|new)$/i.test(node.children[1].value) && typesIn(node.children[0].value)[0] !== "string"
        : /^open(?:read)?$/i.test(node.children[1].value)
    if (kind(node) === "Command")
      return /^new-object$/i.test(node.children[0].value) && /memorystream$/i.test(node.children[1]?.value ?? "")
    return (
      ["ParenExpression", "CommandExpression", "Pipeline"].includes(kind(node)) &&
      node.children.length === 1 &&
      isStream(node.children[0], here)
    )
  }
  const opened = (type: string, file: Node | undefined, folder: string) =>
    file && isStream(file)
      ? undefined
      : !file || !stays(file)
        ? unknown(`[${type}]`)
        : type === "io.streamwriter" && !writable(file, folder)
          ? CHANGES
          : undefined

  // What stands anywhere in the command, whatever it does with it.
  for (const node of all) {
    const type = kind(node)
    if (!PIECES.has(type)) return unknown(node.value || type)
    if ((type === "TypeExpression" || type === "TypeConstraint" || type === "Attribute") && !known(node.value))
      return typed(node.value)
    if (
      type === "BinaryExpression" &&
      /^(?:As|Is|IsNot)$/.test(node.how) &&
      kind(node.children[1]) !== "TypeExpression"
    )
      return unknown("-as")
    if (type === "VariableExpression") {
      const name = node.value.toLowerCase()
      if (HIDDEN.has(variable(node))) return unknown(`$${node.value}`)
      const holder = node.parent!
      const set = kind(holder) === "AssignmentStatement" && holder.children[0] === node
      if (node.how === "Drive" && (!name.startsWith("env:") || (set && !SETS.has(name.slice(4)))))
        return unknown(`$${node.value}`)
    }
    if (type === "AssignmentStatement") {
      const [left] = node.children
      if (
        kind(left) === "MemberExpression" &&
        (left.how === "Static"
          ? !/^console$/.test(typesIn(left.children[0].value)[0]) || !/encoding$/i.test(left.children[1].value)
          : isFile(left.children[0]))
      )
        return unknown(`${left.children[1].value} =`)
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
      if (!pattern && !/[\r\n]/.test(node.value) && node.value.length < 300 && HOST.test(node.value)) return ELSEWHERE
    }
  }

  // Then command after command, in the order they stand, since each may go to another folder.
  let folder: string | undefined = tools.directory
  const back: (string | undefined)[] = []
  /** Whether the command writes files itself, one of which may be a program it starts after. */
  let wrote: string[] = []

  const command = async (node: Node): Promise<string | undefined> => {
    const said = node.value
    if (node.how === "Keyword") return unknown(said)
    // `& { … }` and `. { … }` run what is in the block, each command of which comes after this one.
    if (kind(node.children[0]) === "ScriptBlockExpression") return undefined
    const at = folder ?? ""
    // `& $python a.py` runs what the variable says, when that is one plain text.
    const first = isText(node.children[0]) ? node.children[0] : { value: says(node.children[0], at) ?? "" }
    if (!first.value) return unknown(said)
    const name = nameOf(first.value)
    const args = argumentsOf(node)
    const plain = node.children.slice(1).filter((item) => !kind(item).endsWith("Redirection"))
    if (/\.ps1$/i.test(first.value)) {
      if (node.how === "Dot" || folder === undefined || wrote.length || !stays(node.children[0])) return unknown(said)
      return tools.again({ file: full(folder, first.value), args: plain }, folder)
    }
    if (
      /[\\/]/.test(first.value) &&
      !(PYTHON.test(name) && /\.exe$|python[\w.]*$/i.test(first.value) && !tools.inside(full(at, first.value)))
    )
      return unknown(said)
    if (node.how === "Dot") return unknown(said)
    if (functions.has(name) && !PYTHON.test(name)) return undefined
    if (args.some(({ node: item }) => kind(item) === "VariableExpression" && item.how === "Splat")) return unknown(said)

    // What comes down the pipe may say the path as well.
    const pipeline = node.parent!
    const place = pipeline.children.indexOf(node)
    const fed =
      place > 0 &&
      !/^(?:set-content|add-content|ac|out-file|tee-object|tee|export-csv|epcsv|select-string|sls|findstr|join-path|select-xml|new-item|ni|mkdir|md)$/.test(
        name,
      ) &&
      !yields(pipeline, place, new Set())
    /** Why a path the command reads or writes is asked about. */
    const paths = (skip: (item: Argument) => boolean = () => false) => {
      if (fed) return unknown(said)
      for (const item of args) {
        if (item.named !== undefined && !cutShort(item.named, PATHS)) continue
        if (skip(item) || kind(item.node) === "ScriptBlockExpression") continue
        if (!stays(item.node)) return HOST.test(says(item.node, at) ?? "") ? ELSEWHERE : unknown(said)
      }
      // A command that moved somewhere no one can tell reads from there.
      return folder === undefined ? unknown(said) : undefined
    }

    if (MOVES.has(name)) {
      if (name.startsWith("push")) back.push(folder)
      const to = args.find((item) => item.named === undefined || cutShort(item.named, PATHS))
      if (!to) return undefined
      if (!stays(to.node)) return unknown(said)
      const place = says(to.node, at)
      if (place !== undefined && /^\s*[^\\/:]{2,}:/.test(place)) return unknown(said)
      folder = place === undefined ? undefined : full(at, place)
      return undefined
    }
    if (BACK.has(name)) {
      folder = back.pop() ?? tools.directory
      return undefined
    }
    if (CHANGING.has(name)) {
      // What the run made itself, and what is temporary, it may clear away.
      if (!/^(?:remove-item|rm|del|erase|ri|rd|rmdir)$/.test(name) || folder === undefined) return CHANGES
      const gone = args
        .filter((item) => item.named === undefined || cutShort(item.named, PATHS))
        .flatMap(({ node: item }) => (kind(item) === "ArrayLiteral" ? item.children : [item]))
      for (const item of gone) {
        const file = says(item, at)
        if (!file) return CHANGES
        // `*.txt` may take with it what was there, unless the whole folder is the run's own.
        const lost = /[*?[]/.test(file) ? path.dirname(full(at, file)) : full(at, file)
        if (!(await tools.spare(lost))) return CHANGES
      }
      return gone.length ? undefined : CHANGES
    }
    if (name === "get-location" || name === "gl" || name === "pwd") return undefined
    if (READS.has(name)) {
      const pattern =
        /^(?:select-string|sls|findstr)$/.test(name) &&
        !args.some((item) => item.named && cutShort(item.named, ["pattern"]))
      const second =
        /^(?:get-childitem|gci|dir|ls|import-csv|ipcsv|join-path|get-itemproperty(?:value)?|gpv?|select-xml)$/.test(
          name,
        )
      const reason = paths((item) => (pattern && item.at === 0) || (second && item.at !== undefined && item.at > 0))
      // What a path is joined to may lead elsewhere only from its beginning, which is looked at.
      return reason
    }
    if (WRITES.has(name)) {
      const value = /^(?:set-content|add-content|ac)$/.test(name)
      const encoding = /^(?:out-file|export-csv|epcsv)$/.test(name)
      const skip = (item: Argument) => (value || encoding) && item.at !== undefined && item.at > 0
      if (/^(?:new-item|ni)$/.test(name)) {
        const type = node.children.findIndex(
          (item) => kind(item) === "CommandParameter" && /^(?:it\w*|type)$/i.test(item.value),
        )
        const what = type < 0 ? undefined : (node.children[type].children[0] ?? node.children[type + 1])
        if (type >= 0 && !/^(?:file|directory|dir|d|f)$/i.test(what?.value ?? "")) return unknown(said)
        if (node.children.some((item) => kind(item) === "CommandParameter" && /^(?:ta|cr)/i.test(item.value)))
          return unknown(said)
      }
      const reason = paths(skip)
      if (reason) return reason
      if (name === "new-temporaryfile") return undefined
      const told = args.filter((item) => (item.named === undefined ? !skip(item) : cutShort(item.named, PATHS)))
      const copies = /^(?:copy-item|cp|copy|cpi|expand-archive|compress-archive)$/.test(name)
      const to =
        told.find((item) => item.named && /^d/i.test(item.named)) ?? (copies ? told.slice(1).at(-1) : undefined)
      const targets = copies ? (to ? [to] : []) : told
      wrote = [...wrote, ...targets.map((item) => says(item.node, at) ?? "*")]
      return targets.some((item) => !writable(item.node, at)) ? CHANGES : undefined
    }
    if (name === "add-type") {
      const named = args.filter((item) => item.named === undefined || /^a/i.test(item.named))
      const loads = node.children.some(
        (item) => kind(item) === "CommandParameter" && /^(?:as\w*|an)$/i.test(item.value),
      )
      return loads &&
        named.every(({ node: item }) =>
          [item, ...item.children].every(
            (part) =>
              kind(part) === "ArrayLiteral" ||
              (isText(part) &&
                /^(?:System|Microsoft\.VisualBasic|PresentationCore|WindowsBase)[\w.]*$/i.test(part.value)),
          ),
        )
        ? undefined
        : unknown("Add-Type")
    }
    if (name === "new-object") {
      const type = args.find((item) => item.at === 0 || (item.named && /^t/i.test(item.named)))?.node
      if (
        node.children.some((item) => kind(item) === "CommandParameter" && /^c/i.test(item.value)) ||
        !type ||
        !isText(type)
      )
        return unknown(said)
      if (!known(type.value)) return typed(type.value)
      const [made] = typesIn(type.value)
      if (!OPENED.test(made)) return undefined
      const rest = args.filter((item) => item.node !== type)[0]?.node
      return opened(
        made,
        kind(rest) === "ParenExpression" || kind(rest) === "ArrayExpression" || kind(rest) === "ArrayLiteral"
          ? firstOf(rest)
          : rest,
        at,
      )
    }
    if (name === "get-process" || name === "gps" || name === "ps")
      return node.children.some((item) => kind(item) === "CommandParameter" && /^c/i.test(item.value))
        ? unknown(said)
        : undefined
    if (/^pip3?$/.test(name))
      return /^(?:list|show|freeze|check|--version|-V)$/.test(plain[0]?.value ?? "") ? undefined : INTERNET
    if (PLAIN.has(name)) {
      if (!/^(?:foreach-object|foreach|%)$/.test(name)) return undefined
      // `| % Trim` reads what it names or calls it.
      const [what, ...more] = args.filter((item) => item.named === undefined || /^m/i.test(item.named))
      if (!what || kind(what.node) !== "StringConstantExpression")
        return args.every((item) => ["ScriptBlockExpression", "ArrayLiteral"].includes(kind(item.node)))
          ? undefined
          : unknown(said)
      const member = what.node.value.toLowerCase()
      if (
        more.length
          ? !/^(?:split|trim\w*|padleft|padright|substring|tostring)$/.test(member)
          : !HAS.has(member) && !/[^\x00-\x7f]/.test(member)
      )
        return unknown(said)
      return undefined
    }
    if (PYTHON.test(name)) {
      if (folder === undefined) return unknown(said)
      const pipeline = node.parent!
      const before = pipeline.children[pipeline.children.indexOf(node) - 1]
      const piped = before && kind(before) !== "Command" ? says(before, at) : undefined
      const texts = node.children.slice(1).flatMap((item) => {
        if (kind(item) === "FileRedirection" || kind(item) === "MergingRedirection") return []
        if (kind(item) !== "CommandParameter") return [says(item, at)]
        return item.children[0] ? [`-${item.value}:${says(item.children[0], at) ?? ""}`] : [`-${item.value}`]
      })
      // A program written by the same command is not in its file yet.
      const made = texts.find(
        (text) =>
          text !== undefined &&
          /\.pyw?$/i.test(text) &&
          wrote.some((file) => file === "*" || path.basename(file).toLowerCase() === path.basename(text).toLowerCase()),
      )
      if (made !== undefined) {
        const text = contents(made, at)
        return text === undefined ? unknown(said) : tools.python(["-c", text], folder, [])
      }
      return tools.python(texts, folder, piped === undefined ? (before ? ["\u0001"] : []) : [piped])
    }
    if (name === "cmd") {
      const texts = node.children
        .slice(1)
        .filter((item) => !kind(item).endsWith("Redirection"))
        .map((item) => says(item, at))
      if (!/^\/[ck]$/i.test(texts[0] ?? "") || texts.includes(undefined)) return unknown(said)
      return tools.cmd(texts.slice(1).join(" "))
    }
    if (name === "powershell" || name === "pwsh") {
      const flags = node.children.filter((item) => kind(item) === "CommandParameter")
      const text = flags.find((item) => /^c(?:o\w*)?$/i.test(item.value))
      const file = flags.find((item) => /^f(?:i\w*)?$/i.test(item.value))
      const told = text ?? file
      if (folder === undefined || !told) return unknown(said)
      // What stands before says only how it starts: without a profile, or whatever the PC says of scripts.
      const before = node.children.slice(1, node.children.indexOf(told))
      const settles = (item: Node, index: number) =>
        kind(item) === "CommandParameter"
          ? /^(?:nop\w*|noni\w*|nol\w*|ex\w*|ep|w|wi\w*|sta|mta)$/i.test(item.value) && !item.children.length
          : isText(item) && /^(?:ex\w*|ep|w|wi\w*)$/i.test(before[index - 1]?.value ?? "")
      if (!before.every(settles)) return unknown(said)
      const rest = node.children
        .slice(node.children.indexOf(told) + 1)
        .filter((item) => !kind(item).endsWith("Redirection"))
      if (rest.length === 1 && kind(rest[0]) === "ScriptBlockExpression") return undefined
      if (file) {
        const named = says(rest[0], at)
        if (!named || wrote.length || !/\.ps1$/i.test(named)) return unknown(said)
        return tools.again({ file: full(folder, named), args: rest.slice(1) }, folder)
      }
      const texts = rest.map((item) => (kind(item) === "CommandParameter" ? undefined : says(item, at)))
      const whole = texts.join(" ").trim()
      // `-` is what comes down the pipe.
      return !whole || whole === "-" || texts.includes(undefined) ? unknown(said) : tools.again(whole, folder)
    }
    // Any program of the PC may say what it is.
    if (plain.length && plain.every((item) => /^-{0,2}(?:v|version|h|help|\?)$/i.test(item.value))) return undefined
    return REACHES.test(name) ? INTERNET : unknown(first.value)
  }
  /** The first thing in brackets or in a list. */
  const firstOf = (node: Node): Node =>
    ["ParenExpression", "ArrayExpression", "ArrayLiteral", "Pipeline", "CommandExpression", "StatementBlock"].includes(
      kind(node),
    ) && node.children[0]
      ? firstOf(node.children[0])
      : node
  /** What the command writes to a file, when it is one plain text. */
  const contents = (file: string, at: string) => {
    const same = (item: Node | undefined) =>
      path.basename(says(item, at) ?? "").toLowerCase() === path.basename(file).toLowerCase()
    const texts = all.flatMap((node) => {
      if (kind(node) !== "Command" || !isText(node.children[0]) || !WRITES.has(nameOf(node.children[0].value)))
        return []
      const args = argumentsOf(node)
      if (!args.some((item) => same(item.node))) return []
      const value = args.find((item) => (item.named ? /^v/i.test(item.named) : item.at === 1))?.node
      const pipeline = node.parent!
      const before = pipeline.children[pipeline.children.indexOf(node) - 1]
      return [says(value ?? before, at)]
    })
    return texts.length === 1 ? texts[0] : undefined
  }

  for (const node of all) {
    const type = kind(node)
    if (type === "Command") {
      const reason = await command(node)
      if (reason) return reason
    }
    if (type === "InvokeMemberExpression") {
      const reason = call(node, folder ?? "")
      if (reason) return reason
    }
    if (type === "FileRedirection") {
      const to = node.children[0]
      if (kind(to) === "VariableExpression" && variable(to) === "null") continue
      if (folder === undefined || !stays(to)) return unknown("> …")
      if (!writable(to, folder)) return CHANGES
    }
  }
  return undefined
}
