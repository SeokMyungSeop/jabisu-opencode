import { expect, test } from "bun:test"
import { copyFile, mkdtemp, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"

// Electron names the Start menu entry it needs for notifications after the program's product name, so the installer's
// 「자비수」 stays the only entry when the two are the same.
test.skipIf(process.platform !== "win32")(
  "the packaged program calls itself 자비수, as the installer's shortcut does",
  async () => {
    const { signJabisu } = await import("../electron-builder.config")
    const electron = path.dirname(createRequire(import.meta.url).resolve("electron/package.json"))
    const dir = await mkdtemp(path.join(os.tmpdir(), "jabisu-name-"))
    const program = path.join(dir, "Jabisu.exe")
    const other = path.join(dir, "Other.exe")

    const names = async (file: string) => {
      const shown = Bun.spawn(
        [
          "powershell",
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          '[Console]::OutputEncoding = [Text.Encoding]::UTF8; $i = (Get-Item -LiteralPath $env:JABISU_NAME_TEST).VersionInfo; "$($i.ProductName)|$($i.FileDescription)|$($i.FileVersion)"',
        ],
        { env: { ...process.env, JABISU_NAME_TEST: file }, stdout: "pipe" },
      )

      return (await new Response(shown.stdout).text()).trim()
    }

    // The parts of the packager the hook reads.
    const packager = {
      appInfo: {
        productFilename: "Jabisu",
        shortVersion: undefined,
        buildVersion: "1.6.2",
        shortVersionWindows: undefined,
        getVersionInWeirdWindowsForm: () => "1.6.2.0",
      },
    } as unknown as Parameters<typeof signJabisu>[1]

    try {
      await copyFile(path.join(electron, "dist", "electron.exe"), program)
      await copyFile(program, other)
      const before = await names(other)
      for (const file of [program, other])
        await signJabisu({ path: file } as Parameters<typeof signJabisu>[0], packager)
      expect(await names(program)).toBe("자비수|자비수|1.6.2")
      expect(await names(other)).toBe(before)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  },
  120_000,
)
