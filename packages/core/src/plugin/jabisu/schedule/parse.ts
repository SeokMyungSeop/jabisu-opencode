export * as ScheduleParse from "./parse.js"

import { spawn } from "node:child_process"

// How PowerShell itself reads a command. A reader written here got past nothing an independent check tried three times:
// each time there was one more way to write a command it took for a value. PowerShell's own parser, which runs nothing,
// says what is a command, a type, a call and a variable, so what is known is held against that.

/** A piece of a command: what it is, how it stands there, what it says, and the pieces in it in the order they stand. */
export interface Node {
  readonly type: string
  readonly how: string
  readonly value: string
  readonly parent: Node | undefined
  readonly children: Node[]
  /** The piece as it is written. */
  readonly text: string
  /** Where it is written in the command. */
  readonly start: number
}

const SCRIPT = String.raw`
$ErrorActionPreference='Stop'
$text=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd()))
$tokens=$null
$errors=$null
$root=[Management.Automation.Language.Parser]::ParseInput($text,[ref]$tokens,[ref]$errors)
$at=New-Object 'Collections.Generic.Dictionary[object,int]'
$out=New-Object Text.StringBuilder
function put($type,$parent,$how,$value,$from,$to){[void]$out.Append($type).Append(' ').Append($parent).Append(' ').Append($how).Append(' ').Append($from).Append(' ').Append($to).Append(' ').Append([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$value))).Append([char]10)}
if($errors.Count){put 'Unread' -1 '-' '' 0 0}
if($root.ScriptRequirements){put 'Requires' -1 '-' '' 0 0}
$count=0
foreach($node in $root.FindAll({$true},$true)){
$at[$node]=$count
$count++
$parent=-1
if($node.Parent -and $at.ContainsKey($node.Parent)){$parent=$at[$node.Parent]}
$type=$node.GetType().Name
$how='-'
$value=''
switch($type){
'CommandAst'{$how=[string]$node.InvocationOperator;if($node.DefiningKeyword){$how='Keyword'};$value=$node.Extent.Text;if($value.Length -gt 200){$value=$value.Substring(0,200)}}
'CommandParameterAst'{$value=$node.ParameterName}
'StringConstantExpressionAst'{$how=[string]$node.StringConstantType;$value=$node.Value}
'ExpandableStringExpressionAst'{$how=[string]$node.StringConstantType;$value=$node.Value}
'ConstantExpressionAst'{$value=$node.Value}
'VariableExpressionAst'{$value=$node.VariablePath.UserPath;if($node.VariablePath.IsDriveQualified){$how='Drive'}elseif($node.Splatted){$how='Splat'}}
'InvokeMemberExpressionAst'{if($node.Static){$how='Static'}}
'MemberExpressionAst'{if($node.Static){$how='Static'}}
'TypeExpressionAst'{$value=$node.TypeName.FullName}
'TypeConstraintAst'{$value=$node.TypeName.FullName}
'AttributeAst'{$value=$node.TypeName.FullName}
'BinaryExpressionAst'{$how=[string]$node.Operator}
'UnaryExpressionAst'{$how=[string]$node.TokenKind}
'AssignmentStatementAst'{$how=[string]$node.Operator}
'FunctionDefinitionAst'{$value=$node.Name}
'ParameterAst'{$value=$node.Name.VariablePath.UserPath}
'UsingStatementAst'{$how=[string]$node.UsingStatementKind}
'SwitchStatementAst'{$how=([string]$node.Flags).Replace(' ','')}
}
put $type $parent $how $value $node.Extent.StartOffset $node.Extent.EndOffset
}
[Console]::Out.Write($out.ToString())
`

const read = new Map<string, Promise<Node | "unread" | undefined>>()

/**
 * A command as the PowerShell that is to run it reads it: "unread" when it cannot, so that none of it runs, and nothing
 * when it does not say.
 */
export function parse(text: string, shell: "powershell" | "pwsh" = "powershell") {
  const key = `${shell}\n${text}`
  const known = read.get(key)
  if (known) return known
  const found = run(text, shell)
  read.set(key, found)
  // The same command is looked at once to ask about it and once to start it.
  const oldest = read.size > 40 ? read.keys().next().value : undefined
  if (oldest !== undefined) read.delete(oldest)
  return found
}

async function run(text: string, shell: string): Promise<Node | "unread" | undefined> {
  const said = await new Promise<string>((done) => {
    const child = spawn(`${shell}.exe`, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", SCRIPT], {
      windowsHide: true,
      timeout: 20_000,
      stdio: ["pipe", "pipe", "ignore"],
    })
    let output = ""
    child.stdout.setEncoding("ascii").on("data", (chunk: string) => (output += chunk))
    child.on("error", () => done(""))
    child.on("close", (code) => done(code === 0 ? output : ""))
    child.stdin.on("error", () => {})
    child.stdin.end(Buffer.from(text, "utf8").toString("base64"))
  })
  const nodes: Node[] = []
  for (const line of said.split("\n")) {
    if (!line) continue
    const [type, at, how, from, to, value] = line.split(" ")
    if (type === "Unread") return "unread"
    if (type === "Requires") return undefined
    const parent = nodes[Number(at)]
    const node: Node = {
      ...{ type, how, value: Buffer.from(value, "base64").toString("utf8"), parent, children: [] },
      ...{ text: text.slice(Number(from), Number(to)), start: Number(from) },
    }
    parent?.children.push(node)
    nodes.push(node)
  }
  return nodes[0]?.type === "ScriptBlockAst" ? nodes[0] : undefined
}

/** A piece and all in it. */
export function* within(node: Node): Generator<Node> {
  yield node
  for (const child of node.children) yield* within(child)
}
