import { describe, expect, test } from "bun:test"
import path from "path"
import { JabisuCommand } from "@opencode/core/plugin/jabisu/command"
import { FSUtil } from "@opencode/util/fs-util"

// The commands five examinations tried on 2026-12-26, one a line: the shell, a tab, and the command with `\n` and `\t`
// written out. The lists name Windows folders, so they are read there.
const cases = async (file: string) =>
  (await Bun.file(path.join(import.meta.dirname, "jabisu-command", file)).text())
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => ({
      powershell: line.startsWith("ps\t"),
      command: line.slice(3).replaceAll("\\n", "\n").replaceAll("\\t", "\t"),
    }))

const changes = (command: string, options: Partial<JabisuCommand.Options> = {}) =>
  JabisuCommand.changes(command, {
    powershell: true,
    directory: "C:\\work",
    inside: (file) => FSUtil.contains("C:\\work", file),
    ...options,
  })

describe.skipIf(process.platform !== "win32")("commands that change files", () => {
  test("asks before a command deletes, moves or overwrites files, or writes outside the 작업실", async () => {
    const all = await cases("asks.txt")
    expect(all.length).toBeGreaterThan(200)
    expect(all.filter((item) => !changes(item.command, item)).map((item) => item.command)).toEqual([])
  })

  test("leaves reading, reporting and writing inside the 작업실 alone, whatever words they mention", async () => {
    const all = await cases("free.txt")
    expect(all.length).toBeGreaterThan(100)
    expect(all.filter((item) => changes(item.command, item)).map((item) => item.command)).toEqual([])
  })

  test("follows a command back from a folder outside", () => {
    expect(changes("pushd C:\\Users\\me; dir; popd; 'x' > a.txt")).toBe(false)
    expect(changes("pushd C:\\Users\\me; popd; cd C:\\Users\\me; 'x' > a.txt")).toBe(true)
    expect(changes("(cd ~/Downloads && ls); echo x > a.txt", { powershell: false })).toBe(false)
    expect(changes("(cd ~/Downloads && echo x > a.txt)", { powershell: false })).toBe(true)
    expect(changes("cd ~/Downloads; cd -; echo x > a.txt", { powershell: false })).toBe(false)
  })

  test("asks before a command started in a folder outside writes there", () => {
    const directory = "C:\\Users\\me\\Desktop"
    expect(changes("'x' > a.txt", { directory })).toBe(true)
    expect(changes("tar -xf C:\\work\\a.tar", { directory })).toBe(true)
    expect(changes("'x' > C:\\work\\a.txt", { directory })).toBe(false)
    expect(changes("Get-ChildItem", { directory })).toBe(false)
  })

  // The engine answers nothing else while it reads a command. An examiner found 25 lines like the first taking 68 seconds.
  test("reads a long command without stalling", () => {
    const started = performance.now()
    const words = Array.from({ length: 200 }, (_, index) => `$c = $c.Replace('낱말${index}', '고친말${index}')`)
    const file = "$f = 'C:\\work\\공문.md'; $c = Get-Content $f -Raw"
    expect(changes([file, ...words, "[IO.File]::WriteAllText($f, $c)"].join("\n"))).toBe(false)
    expect(changes([file, ...words, "[IO.File]::WriteAllText('C:\\a.md', $c)"].join("\n"))).toBe(true)
    changes(Array.from({ length: 1_000 }, () => "$a = $b + $c; $b = $a + $c; $c = $a + $b; mkdir $a").join("\n"))
    changes("gci | % { mkdir $_ }\n".repeat(2_000))
    changes(`python -c "${"open(".repeat(5_000)}"`)
    changes(`${"powershell -c (".repeat(40)}dir${")".repeat(40)}`)
    changes(`cmd /c "${"if exist a ".repeat(40)} dir"`)
    changes("find . -exec ".repeat(40), { powershell: false })
    changes(`mkdir ("${"QUJD".repeat(8_000)}")`)
    changes(`python -c "Path ${"(a)".repeat(5_000)}.write_text('x')"`)
    changes(`echo ${"가나다 ".repeat(50_000)}`)
    changes(`echo ${"'".repeat(20_001)}`)
    changes(`cat <<'E'\n${"it's\n".repeat(30_000)}E`, { powershell: false })
    expect(performance.now() - started).toBeLessThan(5_000)
  })
})
