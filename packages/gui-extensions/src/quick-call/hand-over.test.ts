import { expect, test } from "bun:test"
import { handedOver, menuRegistry } from "./hand-over"

test("reads what Explorer handed over, wherever Chromium puts its own arguments", () => {
  expect(
    handedOver([
      "C:\\Jabisu\\Jabisu.exe",
      "--allow-file-access-from-files",
      "--hand-over=C:\\Users\\me\\회의록 최종본.hwpx",
      "--hand-over=",
      "opencode://open",
    ]),
  ).toEqual(["C:\\Users\\me\\회의록 최종본.hwpx"])
  expect(handedOver(["Jabisu.exe", "--background"])).toEqual([])
})

test("writes one entry for files and one for folders, and takes both away", () => {
  const written = menuRegistry("C:\\Program Files\\Jabisu\\Jabisu.exe")
  const command = String.raw`@="\"C:\\Program Files\\Jabisu\\Jabisu.exe\" \"--hand-over=%1\""`
  expect(written.split("\r\n")).toEqual([
    "Windows Registry Editor Version 5.00",
    "",
    ...["*", "Directory"].flatMap((kind) => [
      `[HKEY_CURRENT_USER\\Software\\Classes\\${kind}\\shell\\Jabisu]`,
      '@="자비수에게 맡기기"',
      String.raw`"Icon"="\"C:\\Program Files\\Jabisu\\Jabisu.exe\",0"`,
      "",
      `[HKEY_CURRENT_USER\\Software\\Classes\\${kind}\\shell\\Jabisu\\command]`,
      command,
      "",
    ]),
  ])
  expect(menuRegistry().match(/^\[-.*\]$/gm)).toEqual([
    "[-HKEY_CURRENT_USER\\Software\\Classes\\*\\shell\\Jabisu]",
    "[-HKEY_CURRENT_USER\\Software\\Classes\\Directory\\shell\\Jabisu]",
  ])
})
