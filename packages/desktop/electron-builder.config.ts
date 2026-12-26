import { execFile } from "node:child_process"
import { readdir, stat } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"

import type { CustomMacSignOptions } from "app-builder-lib"
import { Arch, type Configuration, type CustomWindowsSign } from "electron-builder"
import { NativeArch } from "../../script/native-arch"
import { CLI_BINARIES, getCurrentCli, nodePtyPackage } from "./scripts/utils"

const execFileAsync = promisify(execFile)

const packageDir = path.dirname(fileURLToPath(import.meta.url))

const rootDir = path.resolve(packageDir, "../..")

const signScript = path.join(rootDir, "script", "sign-windows.ps1")

// The Electron 42 packaging update briefly installed Linux launchers/icons under
// "opencode-desktop". Keep that hidden desktop entry around so existing GNOME/KDE
// pins still resolve after the canonical app id changes back to ai.opencode.desktop.
const legacyDesktopEntry = path.join(packageDir, "resources", "linux", "opencode-desktop.desktop")

const legacyDesktopEntryFpm = `${legacyDesktopEntry}=/usr/share/applications/opencode-desktop.desktop`

const metainfoFpm = (appId: string) =>
  `${path.join(packageDir, "resources", `${appId}.metainfo.xml`)}=/usr/share/metainfo/${appId}.metainfo.xml`

async function signWindows(configuration: { path: string }) {
  if (process.platform !== "win32") return

  if (process.env.GITHUB_ACTIONS !== "true") return

  await execFileAsync(
    "pwsh",
    ["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", signScript, configuration.path],
    { cwd: rootDir, windowsHide: true },
  )
}

/**
 * Writes 자비수 as the program's own name. Electron names the Start menu entry it needs for notifications after it, and
 * Windows shows that entry's name on the taskbar: named after the file, it stood beside the installer's 「자비수」 as a
 * second entry. This runs where the program is signed, since a change after signing would break the signature.
 */
export const signJabisu: CustomWindowsSign = async (configuration, packager) => {
  if (packager && path.basename(configuration.path) === `${packager.appInfo.productFilename}.exe`) {
    const { editWindowsResources } = await import("app-builder-lib/out/util/resEdit")
    const { appInfo } = packager

    await editWindowsResources({
      file: configuration.path,
      versionStrings: { ProductName: "자비수", FileDescription: "자비수" },
      fileVersion: appInfo.shortVersion || appInfo.buildVersion,
      productVersion: appInfo.shortVersionWindows || appInfo.getVersionInWeirdWindowsForm(),
    })
  }

  await signWindows(configuration)
}

function macSignOptions(options: CustomMacSignOptions): CustomMacSignOptions {
  return {
    ...options,
    optionsForFile: (file) => {
      const defaults = options.optionsForFile?.(file)

      if (file !== path.join(options.app, "Contents/Resources/opencode-cli")) return defaults ?? {}

      // The Bun CLI loads bun-pty's native library; Electron and its helpers do not need this exception.
      return { ...defaults, entitlements: path.join(packageDir, "resources/entitlements.cli.plist") }
    },
  }
}

function resolveChannel() {
  const raw = process.env.OPENCODE_CHANNEL

  if (raw === "dev" || raw === "beta" || raw === "prod" || raw === "jabisu") return raw

  if (raw === "latest") return "prod"

  return "dev"
}

const APP_IDS = {
  dev: "ai.opencode.desktop.dev",
  beta: "ai.opencode.desktop.beta",
  prod: "ai.opencode.desktop",
  jabisu: "io.github.seokmyungseop.jabisu",
} as const

const getBase = (appId: string): Configuration => {
  const target = getCurrentCli()

  return {
    artifactName: "opencode-desktop-${os}-${arch}.${ext}",
    directories: {
      output: "dist",
      buildResources: "resources",
    },
    // Linux launchers are .desktop files, so this is the desktop file name,
    // not just the app id. For prod, app id "ai.opencode.desktop" becomes
    // "ai.opencode.desktop.desktop".
    // https://developer.gnome.org/documentation/guidelines/maintainer/integrating.html
    // https://www.electron.build/docs/linux/
    extraMetadata: {
      desktopName: `${appId}.desktop`,
    },
    files: [
      "out/**/*",
      "resources/**/*",
      "!resources/opencode-cli*",
      // Keep only the target platform's node-pty prebuild when cross-packaging with --cpu=*.
      ...CLI_BINARIES.filter((item) => item.os !== target.os || item.cpu !== target.cpu).map(
        (item) => `!**/node_modules/@lydell/node-pty-${item.os}-${item.cpu}{,/**/*}`,
      ),
      // Log export imports Zip.js as ESM. Keep index.js and lib, including its inline worker.
      "!**/node_modules/@zip.js/zip.js/dist{,/**/*}",
      "!**/node_modules/@zip.js/zip.js/{index.cjs,index.min.js,index-fflate.js,deno.json,eslint.config.mjs}",
      // Nothing executes type declarations or source maps, and every entry costs startup time: the
      // main process parses the whole asar header before it runs any JavaScript.
      "!**/node_modules/**/*.d.{ts,cts,mts}",
      "!**/node_modules/**/*.d.{ts,cts,mts}.map",
      "!**/node_modules/**/*.{js,cjs,mjs}.map",
      // These packages execute compiled JavaScript, not their sources.
      "!**/node_modules/ajv/lib{,/**/*}",
      "!**/node_modules/ajv-formats/src{,/**/*}",
      // Keep js-yaml's CommonJS sources and dist/js-yaml.mjs ESM entry, not browser bundles or its CLI.
      "!**/node_modules/js-yaml/dist/{js-yaml.js,js-yaml.min.js,*.map}",
      "!**/node_modules/js-yaml/bin{,/**/*}",
    ],
    extraResources: [
      {
        from: "resources/",
        to: "",
        filter: ["opencode-cli", "opencode-cli.exe", "opencode-cli.version"],
      },
      // The window and the icon by the clock read these beside the app, not from inside its archive.
      { from: "resources/icons/", to: "icons", filter: ["icon.ico", "icon.png", "dock.png"] },
    ],
    afterPack: async (context) => {
      const arch = Arch[context.arch]

      // The --arm64 flag picks Electron while OPENCODE_CLI_TARGET picks the CLI and node-pty, so they can disagree.
      if (arch !== "x64" && arch !== "arm64") throw new Error(`Unsupported desktop architecture: ${arch}`)

      if (arch !== target.cpu) throw new Error(`Packaging ${arch} Electron with the ${target.target} CLI`)
      const resources = context.packager.getResourcesDir(context.appOutDir)
      const cli = path.join(resources, context.electronPlatformName === "win32" ? "opencode-cli.exe" : "opencode-cli")

      const file = await stat(cli)

      if (!file.isFile() || file.size === 0) throw new Error(`Bundled CLI must be a non-empty file: ${cli}`)
      await NativeArch.verify(cli, arch)
      const version = path.join(path.dirname(cli), "opencode-cli.version")

      if ((await stat(version)).size === 0) throw new Error(`Bundled CLI version must be a non-empty file: ${version}`)

      if (context.electronPlatformName !== "win32") return
      const icon = path.join(resources, "icons", "icon.ico")

      if ((await stat(icon)).size === 0) throw new Error(`Bundled icon must be a non-empty file: ${icon}`)

      const prebuilds = path.join(
        resources,
        "app.asar.unpacked/node_modules",
        nodePtyPackage(target.target),
        "prebuilds",
        `${target.os}-${target.cpu}`,
      )

      const addon = path.join(prebuilds, "conpty.node")

      if ((await stat(addon)).size === 0) throw new Error(`Bundled node-pty must be a non-empty file: ${addon}`)
      const entries = await readdir(prebuilds, { recursive: true, withFileTypes: true })

      await Promise.all(
        entries
          .filter((entry) => entry.isFile())
          .map(async (entry) => {
            const file = path.join(entry.parentPath, entry.name)

            if (await NativeArch.isNative(file)) await NativeArch.verify(file, arch)
          }),
      )
    },
    mac: {
      category: "public.app-category.developer-tools",
      icon: `resources/icons/icon.icns`,
      extendInfo: {
        NSAutoFillRequiresTextContentTypeForOneTimeCodeOnMac: true,
      },
      hardenedRuntime: true,
      gatekeeperAssess: false,
      entitlements: "resources/entitlements.plist",
      entitlementsInherit: "resources/entitlements.plist",
      sign: async (options) => {
        const { sign } = await import("app-builder-lib/out/codeSign/macCodeSign")
        await sign(macSignOptions(options))
      },
      notarize: true,
      target: ["dmg", "zip"],
    },
    protocols: {
      name: "OpenCode",
      schemes: ["opencode"],
    },
    win: {
      icon: `resources/icons/icon.ico`,
      signtoolOptions: {
        sign: signWindows,
      },
      target: ["nsis"],
      verifyUpdateCodeSignature: false,
    },
    nsis: {
      include: path.join(packageDir, "resources", "windows", "installer.nsh"),
      oneClick: true,
      perMachine: false,
      installerIcon: `resources/icons/icon.ico`,
      installerHeaderIcon: `resources/icons/icon.ico`,
    },
    linux: {
      icon: `resources/icons`,
      category: "Development",
      executableName: appId,
      desktop: {
        entry: {
          // Match the installed .desktop file and hicolor icon basename so
          // Linux shells can associate the running Electron window with its launcher.
          StartupWMClass: appId,
        },
      },
      target: ["AppImage", "deb", "rpm"],
    },
  }
}

export function getConfig() {
  const channel = resolveChannel()
  const appId = APP_IDS[channel]
  const base = getBase(appId)

  switch (channel) {
    case "dev": {
      return {
        ...base,
        appId,
        productName: "OpenCode Dev",
        deb: { fpm: [metainfoFpm(appId)] },
        rpm: { packageName: "opencode-dev", fpm: [metainfoFpm(appId)] },
      }
    }

    case "beta": {
      return {
        ...base,
        appId,
        productName: "OpenCode Beta",
        protocols: { name: "OpenCode Beta", schemes: ["opencode"] },
        publish: {
          provider: "generic",
          url: "https://opencode.ai/update/api/beta/desktop/opencode/",
          channel: "latest",
        },
        deb: { fpm: [metainfoFpm(appId)] },
        rpm: { packageName: "opencode-beta", fpm: [metainfoFpm(appId)] },
      }
    }

    case "prod": {
      return {
        ...base,
        appId,
        productName: "OpenCode",
        protocols: { name: "OpenCode", schemes: ["opencode"] },
        publish: {
          provider: "generic",
          url: "https://opencode.ai/update/api/latest/desktop/opencode/",
          channel: "latest",
        },
        deb: { fpm: [metainfoFpm(appId), legacyDesktopEntryFpm] },
        rpm: { packageName: "opencode", fpm: [metainfoFpm(appId), legacyDesktopEntryFpm] },
      }
    }

    // 자비수(諮備秀), 명상(明想)'s redistribution, installs beside OpenCode: its own identity and folder, an ASCII
    // file name with the Korean name on shortcuts, updates from its own GitHub Releases, and no `opencode://` scheme,
    // which stays OpenCode's.
    case "jabisu": {
      return {
        ...base,
        appId,
        productName: "Jabisu",
        // The version in the name tells installers apart; latest.yml names the file, so in-app updates follow it.
        artifactName: "Jabisu-Setup-${version}-${arch}.${ext}",
        copyright: "© 2026 명상(明想). Based on OpenCode, MIT License.",
        protocols: [],
        win: { ...base.win, signtoolOptions: { sign: signJabisu } },
        // The latest release's assets, so each release must carry latest.yml and the blockmap with the installer.
        publish: {
          provider: "generic",
          url: "https://github.com/SeokMyungSeop/jabisu-opencode/releases/latest/download",
          channel: "latest",
          // GitHub's release storage answers 501 to a multi-range request, which turned every update into a full
          // download. One range per request is slower per block and still far smaller than the whole installer.
          useMultipleRangeRequest: false,
        },
        extraMetadata: {
          ...base.extraMetadata,
          // A per-user install folder is named after the package, so OpenCode's name would share its folder.
          name: "jabisu",
          author: { name: "명상(明想)" },
          description: "자비수(諮備秀) · 수석 AI 참모 · 만든이 명상(明想) · OpenCode 기반",
        },
        // The licenses of OpenCode and of the skills the CLI bundles.
        extraFiles: [
          { from: path.join(rootDir, "LICENSE"), to: "LICENSE.opencode.txt" },
          {
            from: path.join(rootDir, "packages/core/src/plugin/jabisu/LICENSE.mattpocock-skills"),
            to: "LICENSE.mattpocock-skills.txt",
          },
          {
            from: path.join(rootDir, "packages/core/src/plugin/jabisu/LICENSE.hwpx-skill"),
            to: "LICENSE.hwpx-skill.txt",
          },
          // Sketchy, the drawing tool the CLI downloads on first use.
          {
            from: path.join(rootDir, "packages/core/src/plugin/jabisu/LICENSE.sketchy"),
            to: "LICENSE.sketchy.txt",
          },
          // SheetJS, unpdf and PDF.js, which read documents for the CLI and the file preview.
          {
            from: path.join(rootDir, "packages/core/src/plugin/jabisu/LICENSE.document-libraries"),
            to: "LICENSE.document-libraries.txt",
          },
          // resvg, which draws the SVG pictures of 「행정 그림 그리기」 as PNG files in the CLI (MPL-2.0).
          {
            from: path.join(rootDir, "packages/core/src/plugin/jabisu/LICENSE.drawing-libraries"),
            to: "LICENSE.drawing-libraries.txt",
          },
          // Pretendard, the typeface of 자비수's text (SIL Open Font License).
          {
            from: path.join(rootDir, "packages/app/src/assets/fonts/jabisu/LICENSE.pretendard.txt"),
            to: "LICENSE.pretendard.txt",
          },
        ],
        // A staged installer that says what 자비수 is (명상, 2026-11-23): welcome, ready, install, finish, with the
        // picture `resources/windows/installer-sidebar.svg` draws beside the first and last pages. It still installs
        // for the person alone, in the same folder as the one-click installer did. Its pages are in `installer.nsh`.
        nsis: {
          ...base.nsis,
          shortcutName: "자비수",
          uninstallDisplayName: "자비수",
          oneClick: false,
          allowToChangeInstallationDirectory: false,
          runAfterFinish: true,
          installerSidebar: path.join(packageDir, "resources", "windows", "installerSidebar.bmp"),
          uninstallerSidebar: path.join(packageDir, "resources", "windows", "installerSidebar.bmp"),
        },
      }
    }
  }
}

export default getConfig()
