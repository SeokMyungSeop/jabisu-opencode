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

  // A schedule's 작업실 is kept as it was before its first command.
  test("lets a command write over files in a 작업실 that is kept, and still asks about the rest", async () => {
    const kept = (command: string) => changes(command, { kept: true })
    for (const command of [
      "Copy-Item '목록.csv' '목록_원본.csv' -Force; Get-ChildItem | Select-Object Name,Length",
      "Copy-Item -Path a.csv -Destination b.csv",
      "Set-Content -Path a.txt -Value '금액 100원' -Encoding utf8",
      "Set-Content a.txt 'x'",
      "Get-Content a.txt | Out-File b.txt",
      "Add-Content -LiteralPath .\\a.txt -Value 'x'",
      "New-Item -ItemType File -Force a.txt",
    ])
      expect([command, kept(command)]).toEqual([command, false])
    for (const command of [
      "Copy-Item a.txt C:\\Users\\me\\Desktop\\a.txt",
      "Copy-Item a.txt -Destination C:\\Users\\me\\Desktop",
      "Set-Content -Path C:\\Users\\me\\a.txt -Value 'x'",
      "Set-Content -Value C:\\work\\a.txt -Path ..\\a.txt",
      "Get-Item a.txt | Copy-Item",
      "Remove-Item a.txt",
      "Move-Item a.txt b.txt",
      "Copy-Item a.txt b.txt; Remove-Item a.txt",
      "Clear-Content a.txt",
    ])
      expect([command, kept(command)]).toEqual([command, true])
    // Only what writes is let go: whatever else is asked about is asked about there too.
    const let_go = (await cases("asks.txt")).filter((item) => !changes(item.command, { ...item, kept: true }))
    expect(let_go.filter((item) => !/copy|content|out-file|\bac\b|new-item|\bni\b/i.test(item.command))).toEqual([])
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

  test("reads a name by the numbers of its letters as that name, and no place at the root of a drive", () => {
    const open = (name: string) => changes(`python -c "open('${name}', 'w').write('x')"`)
    expect(open("\\uc608\\uc0b0.csv")).toBe(false)
    expect(open("..\\uc608.csv")).toBe(true)
    expect(open("\\Users\\a.csv")).toBe(true)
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
