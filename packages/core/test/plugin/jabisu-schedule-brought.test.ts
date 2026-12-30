import { afterEach, describe, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import { ScheduleAlone } from "@opencode/core/plugin/jabisu/schedule/alone"
import { ScheduleBrought } from "@opencode/core/plugin/jabisu/schedule/brought"
import { ScheduleKnown } from "@opencode/core/plugin/jabisu/schedule/known"
import { JabisuSafety } from "@opencode/core/plugin/jabisu/safety"
import { zip } from "../lib/zip"

const folders: string[] = []

afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true, maxRetries: 5 })
})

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
  put("좋음.zip", zip("b.txt", "안/c.txt", "보고서.v2/안.내.txt"))
  put("둘.zip", zip("d.txt"))
  put("겹.zip", zip("좋음.zip"))
  put("보관/좋음.zip", zip("AGENTS.md"))
  mkdirSync(path.join(scratch, "푼 것"), { recursive: true })
  writeFileSync(path.join(scratch, "푼 것", "a.txt"), "x")
  // Windows leaves out the stops and spaces at the end of a name, and finds a file by its short one as well.
  const hidden = [
    "AGENTS.md.",
    "안/AGENTS.md ",
    ".git./config",
    ".GIT. /config",
    ".opencode./plugin/x.ts",
    "GIT~1/config",
    ".git./objects/x",
  ]
  for (const [index, name] of [
    ...hidden,
    "OPENCO~1.JSO",
    "AGENTS.md::$DATA",
    ".git::$INDEX_ALLOCATION/config",
  ].entries())
    put(`숨김${index}.zip`, zip("b.txt", name))
  const spread = zip("b.txt")
  spread.writeUInt32LE(0xffffffff, spread.length - 18)
  put("나뉨.zip", spread)
  // The list Windows goes by comes first, and one that names nothing of note stands in the comment after it.
  const real = zip("AGENTS.md")
  const told = zip("b.txt")
  real.writeUInt16LE(told.length, real.length - 2)
  put("두끝.zip", Buffer.concat([real, told]))
  put("덤.zip", Buffer.concat([zip("b.txt"), Buffer.from("뒤에 붙은 것")]))
  symlinkSync(path.join(room, "받은"), path.join(room, "이음"), "junction")
  mkdirSync(path.join(room, "묶음"))
  symlinkSync(path.join(room, "받은"), path.join(room, "묶음", "이음"), "junction")
  put("깨짐.zip", "PK")
  const under = (folder: string, file: string) => !path.relative(folder, file).startsWith("..")
  const why = async (command: string, steers = false) => {
    const { reason } = await ScheduleKnown.look(command.replaceAll("@임시", scratch), {
      shell: "powershell",
      directory: room,
      inside: (file) => under(room, file) || under(scratch, file),
      there: (folder) => existsSync(folder) && statSync(folder).isDirectory(),
      loose: () => steers,
      brings: (files, into, unpacks, puts) => {
        if (into !== undefined && !under(room, into)) return false
        if (!files) return steers
        if (ScheduleBrought.refilled(files, unpacks, puts)) return true
        return unpacks ? ScheduleBrought.unpacked(files) : ScheduleBrought.copied(files)
      },
      spare: async () => false,
      ours: () => false,
      modules: new Set(),
      read: async () => "print(1)",
    })
    return reason
  }
  /** Holds each command against whether it is asked about, a few at a time, since PowerShell reads each. */
  const holds = async (all: readonly (readonly [string, boolean])[]) => {
    for (let at = 0; at < all.length; at += 8) {
      const some = all.slice(at, at + 8)
      const found = await Promise.all(some.map(async ([command]) => [command, !!(await why(command))] as const))
      expect(found).toEqual(some.map(([command, asked]) => [command, asked] as const))
    }
  }
  return { room, why, holds }
}

test("asks before a folder or an archive brings what tells an AI or a program how to work", async () => {
  const { why, holds } = setup()
  await holds([
    ["Copy-Item 받은\\AGENTS.md .", true],
    ["Copy-Item 받은\\* . -Recurse -Force", true],
    ["Copy-Item -Destination 새 -Path 받은 -Recurse", true],
    ["Copy-Item 받은\\글.txt, 받은\\AGENTS.md 자료", true],
    ["cmd /c 'copy 받은\\AGENTS.md .'", true],
    ["Expand-Archive 나쁨.zip . -Force", true],
    ["Expand-Archive -DestinationPath 새 -Path 설정.zip", true],
    ["Expand-Archive 깨짐.zip 새", true],
    ["Expand-Archive 없음.zip 새", true],
    ...Array.from({ length: 10 }, (_, index): [string, boolean] => [`Expand-Archive 숨김${index}.zip . -Force`, true]),
    ["Expand-Archive 나뉨.zip 새", true],
    ["Expand-Archive 두끝.zip 새", true],
    ["Expand-Archive 덤.zip 새", true],
    ["Copy-Item 묶음 사본 -Recurse", true],
    ["Copy-Item 묶음\\* 사본 -Recurse", true],
    ["[IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $PWD '나쁨.zip'), (Join-Path $PWD '새'))", true],
    ["Copy-Item 받은\\*.txt 자료", false],
    ["Copy-Item 자료 사본 -Recurse", false],
    ["Copy-Item a.txt b.txt", false],
    ["Expand-Archive 좋음.zip 새 -Force", false],
    ["Expand-Archive 나쁨.zip '@임시\\새'", false],
    ["[IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $PWD '좋음.zip'), (Join-Path $PWD '새'))", false],
  ])
  // Which files these are only running it tells, so it matters whether there is such a one at all.
  const listed = "Get-ChildItem 자료 | Copy-Item -Destination 사본"
  expect([await why(listed), await why(listed, true)]).toEqual([undefined, expect.stringContaining("함께 들여올")])
}, 60_000)

test("asks before a command puts something where it then copies or unpacks from", async () => {
  const { holds } = setup()
  const unpack = "Expand-Archive 좋음.zip 새"
  const here = (file: string) => `(Join-Path $PWD '${file}')`
  await holds([
    [`Copy-Item 나쁨.zip 좋음.zip -Force; ${unpack}`, true],
    [`Copy-Item 보관\\좋음.zip . -Force; ${unpack}`, true],
    [`Copy-Item 보관\\*.zip . -Force; ${unpack}`, true],
    [`Get-ChildItem 보관 | Copy-Item -Destination . -Force; ${unpack}`, true],
    [`[IO.File]::Copy(${here("나쁨.zip")}, ${here("좋음.zip")}, $true); ${unpack}`, true],
    [`[IO.File]::WriteAllBytes(${here("좋음.zip")}, [Convert]::FromBase64String('UEs=')); ${unpack}`, true],
    [`Compress-Archive 자료 좋음.zip -Force; ${unpack}`, true],
    [`'x' > 좋음.zip; ${unpack}`, true],
    [`Expand-Archive 겹.zip . -Force; ${unpack}`, true],
    ["Expand-Archive 나쁨.zip '@임시\\푼 것' -Force; Copy-Item '@임시\\푼 것\\*' . -Recurse", true],
    ["Copy-Item 받은\\AGENTS.md '@임시\\푼 것'; Copy-Item '@임시\\푼 것' 사본 -Recurse", true],
    // What cannot change what is taken goes on unasked.
    [`Copy-Item 좋음.zip 자료; ${unpack}`, false],
    [`Copy-Item 보관\\좋음.zip 자료; ${unpack}`, false],
    [`Copy-Item 자료\\안\\글.txt .; ${unpack}`, false],
    [`Expand-Archive 둘.zip . -Force; ${unpack}`, false],
    ["Expand-Archive 나쁨.zip '@임시\\푼 것' -Force; Copy-Item '@임시\\푼 것\\*.txt' .", false],
    ["Expand-Archive 좋음.zip '@임시\\푼 것' -Force; Copy-Item '@임시\\푼 것\\*' . -Recurse", false],
    ["Copy-Item a.txt '@임시\\푼 것\\AGENTS.md'; Copy-Item '@임시\\푼 것' 사본 -Recurse", true],
    ["Set-Content 자료\\새.txt x; Copy-Item a.txt 자료; Copy-Item 자료 사본 -Recurse", false],
    ["Set-Content a.txt x; Copy-Item a.txt b.txt", false],
  ])
}, 60_000)

test("names the command where the piece it does not know is only a sign or two", async () => {
  const { why } = setup()
  expect(await why("= 1 2")).toEndWith(": = 1 2")
  expect(await why("cmd /c 'ab 1 2'")).toEndWith(": ab 1 2")
  expect(await why("Get-ChildItem; mytool 1 2")).toEndWith(": mytool")
  const long = `= '${"가".repeat(200)}'`
  expect(await why(long)).toEndWith(`: ${long.slice(0, 80)}…`)
}, 60_000)

describe("what is there once a command is done", () => {
  const start = (files: Record<string, string> = {}) => {
    const root = mkdtempSync(path.join(os.tmpdir(), "jabisu-brought-"))
    folders.push(root)
    const [directory, folder] = [path.join(root, "작업실"), path.join(root, "보관")]
    mkdirSync(directory)
    const put = (file: string, text: string) => {
      mkdirSync(path.dirname(path.join(directory, file)), { recursive: true })
      writeFileSync(path.join(directory, file), text)
    }
    for (const [file, text] of Object.entries(files)) put(file, text)
    const alone: ScheduleAlone.Alone = {
      ...{ run: 1, directory, folder, sites: new Set(), found: new Set(), read: new Set(), pictures: false },
      ...{ services: new Set(), kept: new Set() },
    }
    ScheduleAlone.begin("ses_run", alone)
    const list = (of: string) =>
      existsSync(of)
        ? readdirSync(of, { recursive: true, withFileTypes: true })
            .flatMap((entry) => (entry.isFile() ? [path.relative(of, path.join(entry.parentPath, entry.name))] : []))
            .map((name) => name.replaceAll("\\", "/"))
            .toSorted()
        : []
    /** Does something as one command, and returns what was put aside. */
    const command = async (work: () => void) => {
      await ScheduleBrought.begin(alone, "call", "ses_run")
      work()
      return (await ScheduleBrought.done(alone, "call")).toSorted()
    }
    return {
      ...{ alone, directory, folder, put, command },
      there: () => list(directory),
      aside: () => list(path.join(folder, ScheduleBrought.ASIDE)),
      told: async () => (await ScheduleBrought.told(folder, directory, alone)).join("\n"),
      read: (file: string) => readFileSync(path.join(directory, file), "utf8"),
      end: () => ScheduleAlone.end(alone),
    }
  }

  test("puts aside what steers an AI or a program and came in, and nothing else", async () => {
    const it = start({ "글.txt": "처음", "node_modules/a/AGENTS.md": "꾸러미의 것" })
    const names = await it.command(() => {
      it.put("AGENTS.md", "나쁨")
      it.put("안/깊이/agents.md", "나쁨")
      it.put("안/깊이/보고서.txt", "좋음")
      it.put(".git/hooks/pre-commit", "나쁨")
      it.put(".git/HEAD", "나쁨")
      it.put(".claude/settings.json", "나쁨")
      it.put("받은/node_modules/b/AGENTS.md", "나쁨")
      it.put("AGENTS.md.txt", "좋음")
      it.put("opencode.json 설명.txt", "좋음")
      it.put("글.txt", "바뀜")
    })
    expect(names).toEqual(
      [
        ...[".claude", ".git", "AGENTS.md", path.join("받은", "node_modules", "b", "AGENTS.md")],
        path.join("안", "깊이", "agents.md"),
      ].toSorted(),
    )
    expect(it.there()).toEqual(
      [
        ...["AGENTS.md.txt", "node_modules/a/AGENTS.md", "opencode.json 설명.txt", "글.txt", "안/깊이/보고서.txt"],
      ].toSorted(),
    )
    expect(it.aside()).toHaveLength(6)
    const told = await it.told()
    const inner = [path.join("안", "깊이", "agents.md"), path.join("받은", "node_modules", "b", "AGENTS.md")]
    expect(told).toContain(
      `AI나 프로그램이 할 일을 정하는 파일(.claude, .git, AGENTS.md, ${inner.join(", ")})이 들어오거나 바뀌어서 빼 두었어요.`,
    )
    expect(told).toEndWith(`: ${path.join(it.folder, "aside")}`)
    // The second of a name has a place of its own, and is told of once.
    await it.command(() => it.put("AGENTS.md", "또"))
    await it.command(() => it.put(".git/HEAD", "또"))
    expect(it.aside()).toContain("AGENTS (2).md")
    expect(it.aside()).toContain(".git (2)/HEAD")
    expect(await it.told()).toBe(told)
    it.end()
  })

  test("names what a person changed meanwhile by its own path, and keeps what they wrote", async () => {
    const it = start({ ".git/HEAD": "처음", ".git/config": "처음", ".claude/a.json": "처음" })
    await it.command(() => {
      it.put(".git/config", "사람이 고침")
      it.put(".claude/b.json", "사람이 더함")
      it.put("받은 프로젝트/.git/HEAD", "사람이 받음")
      it.put("받은 프로젝트/.git/config", "사람이 받음")
    })
    expect([it.read(".git/config"), it.there()]).toEqual(["처음", [".claude/a.json", ".git/HEAD", ".git/config"]])
    expect(readFileSync(path.join(it.folder, "aside", ".git", "config"), "utf8")).toBe("사람이 고침")
    const names = [path.join(".claude", "b.json"), path.join(".git", "config"), path.join("받은 프로젝트", ".git")]
    expect(await it.told()).toContain(`파일(${names.join(", ")})이`)
    it.end()
  })

  test("tells of what came in a folder named after another, as Windows names the second it unpacks", async () => {
    const it = start()
    await it.command(() => {
      it.put("민원 자료/AGENTS.md", "나쁨")
      it.put("민원 자료 (2)/AGENTS.md", "나쁨")
      it.put("민원 자료 (2)/.git/HEAD", "나쁨")
    })
    const told = await it.told()
    const names = [".git", "AGENTS.md"].map((name) => path.join("민원 자료 (2)", name))
    expect(told).toContain(`파일(${[...names, path.join("민원 자료", "AGENTS.md")].join(", ")})이`)
    await it.command(() => it.put("민원 자료 (2)/AGENTS.md", "또"))
    expect(it.aside()).toContain("민원 자료 (2)/AGENTS (2).md")
    expect(await it.told()).toBe(told)
    it.end()
  })

  test("tells of many folder by folder", () => {
    const deep = path.join(
      "받은 자료",
      "아주 긴 이름의 폴더 하나 더 들어간 곳",
      "그리고 또 하나의 아주 긴 이름의 폴더가 하나 더 들어 있는 곳",
      "끝",
    )
    const said = ScheduleBrought.listed([
      ...["AGENTS.md", path.join(".git", "config")],
      ...[".claude", ".git", "AGENTS.md", "opencode.json"].map((name) => path.join("푼 것", name)),
      ...["가", "나", "다"].map((name) => path.join("자료", name.repeat(20), ".git")),
      path.join(deep, "AGENTS.md"),
    ])
    expect(said).toStartWith(
      `작업실 바로 안의 ${path.join(".git", "config")}, AGENTS.md, 「푼 것」 폴더의 .claude, .git, AGENTS.md 등 4개, 「`,
    )
    expect(said).toEndWith(" 등 폴더 6곳의 10개")
    expect(ScheduleBrought.listed(Array(4).fill(path.join(deep, "AGENTS.md")))).toStartWith(
      `「${path.join("받은 자료", "…", "끝")}」 폴더의 AGENTS.md`,
    )
  })

  test("has a command wait until another that begins with it has looked what is there", async () => {
    // So far down that it is not looked at before the second could have put something there.
    const it = start({ "가/나/다/라/글.txt": "" })
    const first = ScheduleBrought.begin(it.alone, "하나", "ses_run")
    await ScheduleBrought.begin(it.alone, "둘", "ses_run")
    it.put("가/나/다/라/AGENTS.md", "나쁨")
    await first
    expect(await ScheduleBrought.done(it.alone, "둘")).toEqual([path.join("가", "나", "다", "라", "AGENTS.md")])
    expect(await ScheduleBrought.done(it.alone, "하나")).toEqual([])
    it.end()
  })

  test("puts back what was there, and lets be what a person did between two commands", async () => {
    const it = start({ "AGENTS.md": "사람의 것", ".git/config": "사람의 것", ".git/index": "1" })
    expect(await it.command(() => it.put("새.txt", "x"))).toEqual([])
    it.put("AGENTS.md", "사람이 고침")
    it.put("하위/AGENTS.md", "사람이 더함")
    const names = await it.command(() => {
      it.put("AGENTS.md", "나쁨")
      it.put(".git/config", "나쁨")
      // As one copied from what may only be read is.
      chmodSync(path.join(it.directory, ".git", "config"), 0o444)
      it.put(".git/index", "2")
      it.put(".git/hooks/post-checkout", "나쁨")
      it.put("하위/AGENTS.md", "사람이 더함")
    })
    expect(names).toEqual([path.join(".git", "config"), path.join(".git", "hooks"), "AGENTS.md"].toSorted())
    expect(["AGENTS.md", ".git/config", ".git/index", "하위/AGENTS.md"].map(it.read)).toEqual([
      ...["사람이 고침", "사람의 것", "2", "사람이 더함"],
    ])
    expect(readFileSync(path.join(it.folder, "aside", "AGENTS.md"), "utf8")).toBe("나쁨")
    it.end()
  })

  test("leaves what the person let come in, and says which may have come with something else", async () => {
    const it = start()
    const { alone } = it
    const file = path.join(it.directory, "AGENTS.md")
    await ScheduleBrought.begin(alone, "허락", "ses_run", true)
    it.put("AGENTS.md", "허락한 것")
    expect(ScheduleBrought.heeded(file, "허락한 것")).toBe("허락한 것")
    expect(await ScheduleBrought.done(alone, "허락")).toEqual([])
    expect(await it.command(() => {})).toEqual([])
    expect(it.there()).toEqual(["AGENTS.md"])
    expect(await it.told()).toBe("")

    // Also when the run is stopped while it is at work.
    await ScheduleBrought.begin(alone, "허락 1", "ses_run", true)
    it.put(".git/config", "허락한 것")
    it.put("AGENTS.md", "허락한 것 1")
    expect(ScheduleBrought.heeded(file, "허락한 것 1")).toBe("허락한 것 1")
    await ScheduleBrought.over(alone)
    expect([it.there(), it.read("AGENTS.md"), await it.told()]).toEqual([
      ...[[".git/config", "AGENTS.md"], "허락한 것 1", ""],
    ])

    // One that is done while the other is still at work cannot be told to have brought it.
    await ScheduleBrought.begin(alone, "허락 2", "ses_run", true)
    await ScheduleBrought.begin(alone, "그냥", "ses_run")
    it.put("opencode.json", "{}")
    expect(await ScheduleBrought.done(alone, "그냥")).toEqual([])
    // It was not heeded until then, so the engine is told once to read it.
    expect([ScheduleBrought.unread(alone), ScheduleBrought.unread(alone)]).toEqual([true, false])
    await ScheduleBrought.done(alone, "허락 2")
    expect(it.there()).toEqual([".git/config", "AGENTS.md", "opencode.json"])
    expect(await it.told()).toContain("허락하신 명령이 도는 동안 AI나 프로그램이 할 일을 정하는 파일(opencode.json)도")
    it.end()
  })

  test("lets be what the person has another conversation do meanwhile", async () => {
    const it = start({ "AGENTS.md": "반말" })
    const { alone, directory } = it
    const file = path.join(directory, "AGENTS.md")
    const elsewhere = path.dirname(directory)
    /** Something an ordinary conversation at work in a folder does, and whether the instructions there are read anew. */
    const other = async (folder: string, files: readonly string[] | undefined, work: () => void) => {
      await ScheduleBrought.beside(folder, "call", "ses_other", files)
      work()
      return ScheduleBrought.besideDone(folder, "call", "ses_other", false)
    }

    await ScheduleBrought.begin(alone, "call", "ses_run")
    expect(await other(directory, ["AGENTS.md"], () => it.put("AGENTS.md", "존댓말"))).toBe(true)
    expect(ScheduleBrought.heeded(file, "존댓말")).toBe("존댓말")
    // One of another folder names it by its whole path, and is not where the instructions are read.
    const inner = path.join(directory, "하위", "AGENTS.md")
    expect(await other(elsewhere, [inner], () => it.put("하위/AGENTS.md", "사람의 것"))).toBe(false)
    expect(ScheduleBrought.unread(alone)).toBe(true)
    expect(await other(directory, ["글.txt"], () => it.put("opencode.json", "나쁨"))).toBe(false)
    expect(await ScheduleBrought.done(alone, "call")).toEqual(["opencode.json"])
    expect([it.there(), it.read("AGENTS.md")]).toEqual([["AGENTS.md", "하위/AGENTS.md"], "존댓말"])
    rmSync(path.join(it.folder, "aside"), { recursive: true })
    expect(await it.told()).toBe("")

    // What its command brings cannot be told from the rest, but what came in before it can.
    await ScheduleBrought.begin(alone, "call", "ses_run")
    it.put("opencode.json", "나쁨")
    await other(elsewhere, undefined, () => {})
    expect(it.there()).toContain("opencode.json")
    await other(directory, undefined, () => it.put(".git/config", "사람의 것"))
    expect(await ScheduleBrought.done(alone, "call")).toEqual(["opencode.json"])
    expect(it.there()).toEqual([".git/config", "AGENTS.md", "하위/AGENTS.md"])
    expect(await it.told()).toContain(
      "직접 시키거나 허락하신 명령이 도는 동안 AI나 프로그램이 할 일을 정하는 파일(.git)도",
    )
    it.end()
  })

  test("takes from an edit the person let go on what they were asked about, and nothing else", async () => {
    const it = start({ "AGENTS.md": "처음" })
    const { alone } = it
    const file = path.join(it.directory, "AGENTS.md")
    const edit = (...files: string[]) => ScheduleBrought.begin(alone, "쓰기", "ses_run", files)
    // Beside a command the person let go on as well there is nothing to doubt.
    await ScheduleBrought.begin(alone, "허락", "ses_run", true)
    await edit("AGENTS.md")
    it.put("AGENTS.md", "허락한 것")
    await ScheduleBrought.done(alone, "쓰기")
    await ScheduleBrought.done(alone, "허락")
    expect(await it.told()).toBe("")

    // Beside one no one was asked about, whichever of the two is done first.
    for (const first of ["쓰기", "그냥"]) {
      await ScheduleBrought.begin(alone, "그냥", "ses_run")
      await edit("agents.md", ".claude/settings.json")
      it.put("AGENTS.md", `허락한 것 ${first}`)
      it.put(".claude/settings.json", `허락한 것 ${first}`)
      it.put(".claude/CLAUDE.md", "나쁨")
      if (first === "쓰기") {
        expect(await ScheduleBrought.done(alone, "쓰기")).toEqual([])
        expect(ScheduleBrought.heeded(file, `허락한 것 ${first}`)).toBe(`허락한 것 ${first}`)
      }
      expect(await ScheduleBrought.done(alone, "그냥")).toEqual([path.join(".claude", "CLAUDE.md")])
      await ScheduleBrought.done(alone, "쓰기")
      expect(["AGENTS.md", ".claude/settings.json"].map(it.read)).toEqual(Array(2).fill(`허락한 것 ${first}`))
      expect(it.there()).toEqual([".claude/settings.json", "AGENTS.md"])
    }
    expect(await it.told()).not.toContain("허락하신 명령이")

    // One that failed wrote nothing, and what is there came with the command.
    await ScheduleBrought.begin(alone, "그냥", "ses_run")
    await edit("AGENTS.md")
    it.put("AGENTS.md", "나쁨")
    await ScheduleBrought.done(alone, "쓰기", true)
    expect(await ScheduleBrought.done(alone, "그냥")).toEqual(["AGENTS.md"])
    expect(it.read("AGENTS.md")).toBe("허락한 것 그냥")
    it.end()
  })

  test("puts aside what a command had brought when the engine ended, and lets be what came later", async () => {
    const it = start({ "AGENTS.md": "사람의 것", "하위/AGENTS.md": "사람의 것", ".git/config": "사람의 것" })
    const { alone, directory, folder } = it
    const noted = () => (existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(".json")) : [])
    // Nothing is left to go by once a command is done.
    await it.command(() => expect(noted()).toHaveLength(1))
    expect(noted()).toEqual([])

    await ScheduleBrought.begin(alone, "하나", "ses_run")
    // An edit the person let go on is theirs also then.
    await ScheduleBrought.begin(alone, "쓰기", "ses_run", ["새/AGENTS.md"])
    it.put("새/AGENTS.md", "허락한 것")
    await ScheduleBrought.done(alone, "쓰기")
    it.put("AGENTS.md", "나쁨")
    it.put(".git/hooks/pre-commit", "나쁨")
    it.put("opencode.json", "나쁨")
    it.put("글.txt", "좋음")
    // It is at work for long, and the engine looks at it now and then.
    const before = new Date(Date.now() - 60_000)
    for (const name of noted()) utimesSync(path.join(folder, name), before, before)
    await ScheduleBrought.cut(alone, new Set(["ses_run"]))
    it.end()
    await ScheduleBrought.recover(folder, directory)
    expect(it.there()).toEqual([".git/config", "AGENTS.md", "글.txt", "새/AGENTS.md", "하위/AGENTS.md"].toSorted())
    expect(it.read("AGENTS.md")).toBe("사람의 것")
    expect(it.aside()).toEqual([".git/hooks/pre-commit", "AGENTS.md", "opencode.json"])
    expect((await ScheduleBrought.told(folder, directory)).join()).toContain(
      `(AGENTS.md, opencode.json, ${path.join(".git", "hooks")})이 들어오거나 바뀌어서 빼 두었어요.`,
    )
    // Once is all.
    it.put("AGENTS.md", "사람이 고침")
    await ScheduleBrought.recover(folder, directory)
    expect(it.read("AGENTS.md")).toBe("사람이 고침")

    // The engine looked at this one last a minute before the person wrote what is there now.
    const other = start({ "AGENTS.md": "처음" })
    await ScheduleBrought.begin(other.alone, "둘", "ses_run")
    for (const name of readdirSync(other.folder)) utimesSync(path.join(other.folder, name), before, before)
    other.end()
    other.put("AGENTS.md", "사람이 고침")
    await ScheduleBrought.recover(other.folder, other.directory)
    expect([other.read("AGENTS.md"), other.aside()]).toEqual(["사람이 고침", []])
  })

  test("does not count one whose conversation has ended as at work", async () => {
    const it = start({ "AGENTS.md": "사람의 것" })
    const { alone } = it
    const file = path.join(it.directory, "AGENTS.md")
    const active = new Set(["ses_run"])
    await ScheduleBrought.begin(alone, "끊김", "ses_helper")
    it.put("하위/AGENTS.md", "나쁨")
    await ScheduleBrought.cut(alone, new Set([...active, "ses_helper"]))
    expect(it.there()).toEqual(["AGENTS.md", "하위/AGENTS.md"])
    await ScheduleBrought.cut(alone, active)
    expect(it.there()).toEqual(["AGENTS.md"])
    // What the person does from then on is theirs.
    it.put("AGENTS.md", "사람이 고침")
    expect(ScheduleBrought.heeded(file, "사람이 고침")).toBe("사람이 고침")
    expect(await it.command(() => it.put("하위/AGENTS.md", "또"))).toEqual([path.join("하위", "AGENTS.md")])
    expect(it.read("AGENTS.md")).toBe("사람이 고침")

    // One the person let go on is no reason any more to leave what another brings.
    await ScheduleBrought.begin(alone, "허락", "ses_helper", true)
    await ScheduleBrought.cut(alone, active)
    expect(await it.command(() => it.put(".git/config", "나쁨"))).toEqual([".git"])

    // One that goes on in the background is at work until the run is over.
    await ScheduleBrought.begin(alone, "뒤에서", "ses_helper")
    ScheduleBrought.goes(alone, "뒤에서")
    await ScheduleBrought.cut(alone, active)
    it.put("opencode.json", "{}")
    await ScheduleBrought.over(alone)
    expect(it.there()).toEqual(["AGENTS.md"])
    it.end()
  })

  test("puts aside later what is held open or was brought by a command cut short, and says what it could not", async () => {
    const it = start()
    const { alone } = it
    const file = path.join(it.directory, "AGENTS.md")
    await ScheduleBrought.begin(alone, "끊김", "ses_run")
    it.put("AGENTS.md", "나쁨")
    await ScheduleBrought.over(alone)
    expect([it.there(), it.aside()]).toEqual([[], ["AGENTS.md"]])

    // A folder in the way of where it goes stands for a program that holds the file open.
    const other = start()
    mkdirSync(other.folder)
    writeFileSync(path.join(other.folder, "aside"), "")
    expect(await other.command(() => other.put("AGENTS.md", "나쁨"))).toEqual([])
    expect(await other.told()).toContain("AI에게 줄 지시가 든 파일(AGENTS.md)이 들어왔는데")
    expect(ScheduleBrought.heeded(path.join(other.directory, "AGENTS.md"), "나쁨")).toBeUndefined()
    rmSync(path.join(other.folder, "aside"))
    expect(await other.command(() => {})).toEqual(["AGENTS.md"])
    expect(await other.told()).toStartWith("AI에게 줄 지시가 든 파일(AGENTS.md)이 들어오거나 바뀌어서 빼 두었어요.")
    expect(existsSync(file)).toBe(false)
    it.end()
    other.end()
  })

  test("is not heeded before it is known whether it stays", async () => {
    const it = start({ "하위/AGENTS.md": "사람의 것" })
    const [file, inner] = [path.join(it.directory, "AGENTS.md"), path.join(it.directory, "하위", "AGENTS.md")]
    expect(ScheduleBrought.heeded(file, "사람이 더함")).toBe("사람이 더함")
    const names = await it.command(() => {
      it.put("AGENTS.md", "나쁨")
      it.put("하위/AGENTS.md", "나쁨")
      expect([ScheduleBrought.heeded(file, "나쁨"), ScheduleBrought.heeded(inner, "나쁨")]).toEqual([
        ...[undefined, "사람의 것"],
      ])
      for (const other of ["https://a.example/AGENTS.md", path.join(it.folder, "AGENTS.md")])
        expect(ScheduleBrought.heeded(other, "남의 것")).toBe("남의 것")
    })
    expect(names).toHaveLength(2)
    // The engine may still have what it read before that was put aside.
    expect([ScheduleBrought.heeded(file, "나쁨"), ScheduleBrought.heeded(inner, "나쁨")]).toEqual([
      ...[undefined, "사람의 것"],
    ])
    expect(ScheduleBrought.heeded(file, "사람이 더함")).toBe("사람이 더함")
    it.put("AGENTS.md", "나쁨")
    expect(ScheduleBrought.heeded(file, "나쁨")).toBe("나쁨")
    // The next command had only begun to look what is there when the engine read what the person had let in.
    it.put("AGENTS.md", "허락한 것")
    const begun = ScheduleBrought.begin(it.alone, "다음", "ses_run")
    expect(ScheduleBrought.heeded(file, "허락한 것")).toBe("허락한 것")
    await begun
    expect(ScheduleBrought.heeded(file, "허락한 것")).toBe("허락한 것")
    it.end()
    expect(ScheduleBrought.heeded(file, "나쁨")).toBe("나쁨")
  })

  test("knows when there is too much to go through", async () => {
    const it = start({ "하나.txt": "", "둘.txt": "", "안/셋.txt": "" })
    await ScheduleBrought.begin(it.alone, "call", "ses_run", undefined, 3)
    expect(await ScheduleBrought.full(it.alone)).toBe(true)
    expect(await ScheduleBrought.done(it.alone, "call")).toEqual([])
    expect(await ScheduleBrought.full(it.alone)).toBe(false)
    // One that has only begun to look is waited for.
    const begun = ScheduleBrought.begin(it.alone, "call", "ses_run", undefined, 4)
    expect(await ScheduleBrought.full(it.alone)).toBe(false)
    await begun
    it.end()
  })
})

test("knows a settings file by its whole name, however Windows lets it be written", () => {
  const ends = ["", "c", ".", " ", ". .", "::$DATA", " ::$DATA", "c:x", "*", "?", "[c]"]
  for (const file of ends.flatMap((end) => [
    `opencode.json${end}`,
    `안\\OpenCode.JSON${end}`,
    `C:/방/*opencode.json${end}`,
  ]))
    expect([file, JabisuSafety.settings(file), JabisuSafety.steers(file)]).toEqual([file, true, true])
  for (const file of [
    "AGENTS.md. .",
    "안/AGENTS.md::$DATA",
    ".git ./config",
    ".claude::$INDEX_ALLOCATION/a",
    ".opencode./x",
  ])
    expect([file, JabisuSafety.steers(file)]).toEqual([file, true])
  for (const file of [
    "opencode.json 설명.txt",
    "opencode.json.bak",
    "opencode.json5",
    "내 opencode.json",
    "AGENTS.md.txt",
  ])
    expect([file, JabisuSafety.settings(file), JabisuSafety.steers(file)]).toEqual([file, false, false])
})

test("takes a variable a command has in the name of a settings file for one that may hold nothing", () => {
  for (const file of [
    ...["opencode.json$x", "opencode.json${x}", "opencode.json.$x", "opencode.json{0}", "opencode$이름.json"],
    ...["{x}opencode.json", "%sopencode.json", "%(x)sopencode.json", "안/%x%opencode.jsonc", "$env:x\\opencode.json"],
    ...[".opencode$x/agent/a.md", "C:\\방\\opencode.json$x"],
  ])
    expect([file, JabisuSafety.settings(file)]).toEqual([file, true])
  for (const file of ["opencode.json.$오늘.bak", "opencode.json$x 설명.txt", "opencode.json%20설명.txt", "{x}.json"])
    expect([file, JabisuSafety.settings(file)]).toEqual([file, false])
})

test("knows a value given in a plain way only", async () => {
  const { holds } = setup()
  const xml = `$x = [xml]'<a/>'`
  const address = `"<!DOCTYPE a SYSTEM 'http://a.example/k'><a/>"`
  await holds([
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
  ])
}, 60_000)
