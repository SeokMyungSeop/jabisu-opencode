import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { ScheduleBrought } from "@opencode/core/plugin/jabisu/schedule/brought"
import { ScheduleKnown } from "@opencode/core/plugin/jabisu/schedule/known"

const folders: string[] = []

afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true, maxRetries: 5 })
})

/** An archive of empty files, by hand: only the list at its end is looked at. */
const zip = (...names: string[]) => {
  const list = names.map((name) => {
    const said = Buffer.from(name)
    const head = Buffer.alloc(46)
    head.writeUInt32LE(0x02014b50, 0)
    head.writeUInt16LE(said.length, 28)
    return Buffer.concat([head, said])
  })
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(names.length, 10)
  end.writeUInt32LE(0, 16)
  return Buffer.concat([...list, end])
}

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), "jabisu-brought-"))
  folders.push(root)
  const [room, scratch] = [path.join(root, "작업실"), path.join(root, "임시")]
  const put = (file: string, content: string | Buffer = "x") => {
    mkdirSync(path.dirname(path.join(room, file)), { recursive: true })
    writeFileSync(path.join(room, file), content)
  }
  for (const file of ["받은/AGENTS.md", "받은/.git/config", "받은/글.txt", "자료/안/글.txt", "a.txt", "a.py"]) put(file)
  put("나쁨.zip", zip("b.txt", ".git/hooks/pre-commit"))
  put("설정.zip", zip("안/opencode.json"))
  put("좋음.zip", zip("b.txt", "안/c.txt"))
  put("깨짐.zip", "PK")
  const under = (folder: string, file: string) => !path.relative(folder, file).startsWith("..")
  const ask = async (command: string, steers = false) => {
    const { reason } = await ScheduleKnown.look(command.replaceAll("@임시", scratch), {
      shell: "powershell",
      directory: room,
      inside: (file) => under(room, file) || under(scratch, file),
      there: (folder) => existsSync(folder) && statSync(folder).isDirectory(),
      loose: () => steers,
      brings: (files, into, unpacks) =>
        into !== undefined && !under(room, into)
          ? false
          : !files
            ? steers
            : unpacks
              ? ScheduleBrought.unpacked(files)
              : ScheduleBrought.copied(files),
      spare: async () => false,
      ours: () => false,
      modules: new Set(),
      read: async () => "print(1)",
    })
    return reason !== undefined
  }
  return { room, ask }
}

test("asks before a folder or an archive brings what tells an AI or a program how to work", async () => {
  const { ask } = setup()
  const all: [string, boolean][] = [
    ["Copy-Item 받은\\AGENTS.md .", true],
    ["Copy-Item 받은\\* . -Recurse -Force", true],
    ["Copy-Item -Destination 새 -Path 받은 -Recurse", true],
    ["Copy-Item 받은\\글.txt, 받은\\AGENTS.md 자료", true],
    ["cmd /c 'copy 받은\\AGENTS.md .'", true],
    ["Expand-Archive 나쁨.zip . -Force", true],
    ["Expand-Archive -DestinationPath 새 -Path 설정.zip", true],
    ["Expand-Archive 깨짐.zip 새", true],
    ["Expand-Archive 없음.zip 새", true],
    ["[IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $PWD '나쁨.zip'), (Join-Path $PWD '새'))", true],
    ["Copy-Item 받은\\*.txt 자료", false],
    ["Copy-Item 자료 사본 -Recurse", false],
    ["Copy-Item a.txt b.txt", false],
    ["Expand-Archive 좋음.zip 새 -Force", false],
    ["Expand-Archive 나쁨.zip '@임시\\새'", false],
    ["[IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $PWD '좋음.zip'), (Join-Path $PWD '새'))", false],
  ]
  for (const [command, asked] of all) expect([command, await ask(command)]).toEqual([command, asked])
  // Which files these are only running it tells, so it matters whether there is such a one at all.
  const listed = "Get-ChildItem 자료 | Copy-Item -Destination 사본"
  expect([await ask(listed), await ask(listed, true)]).toEqual([false, true])
}, 60_000)

test("knows a value given in a plain way only", async () => {
  const { ask } = setup()
  const xml = `$x = [xml]'<a/>'`
  const address = `"<!DOCTYPE a SYSTEM 'http://a.example/k'><a/>"`
  const all: [string, boolean][] = [
    // The hold on Python is told of by these.
    ["[string]$env:JABISU_ALONE = ''; python a.py", true],
    ["$a, $env:JABISU_ALONE = 1, ''; python a.py", true],
    ["($env:PATH) = 'x'; python a.py", true],
    ["foreach ($env:JABISU_ALONE in '') {}; python a.py", true],
    ["$env:X++", true],
    // An XML document opens the address it is given a text with.
    [`New-Object System.Xml.XmlDocument -Property @{ InnerXml = ${address} }`, true],
    [`${xml}; $a, $x.InnerXml = 1, ${address}`, true],
    [`${xml}; [string]$x.InnerXml = ${address}`, true],
    [`${xml}; $p = $x.PSObject.Properties['InnerXml']; $p.Value = ${address}`, true],
    [`${xml}; $n = 'Inner' + 'Xml'; $x.$n = ${address}`, true],
    ["$a, $b = 1, 2; [int]$n = 3; $n++; $a + $b + $n", false],
    ["foreach ($file in Get-ChildItem) { $file.Name }", false],
    ["[xml]$x = Get-Content a.txt; $x.SelectNodes('//a').Count", false],
    ["$o = New-Object PSObject -Property @{ 이름 = '가' }; $o.이름 = '나'; $o", false],
    ["$env:PYTHONIOENCODING = 'utf-8'; python a.py", false],
  ]
  for (const [command, asked] of all) expect([command, await ask(command)]).toEqual([command, asked])
}, 60_000)
