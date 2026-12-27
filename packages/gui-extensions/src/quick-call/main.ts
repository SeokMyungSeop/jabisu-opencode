import { app, globalShortcut, Menu, nativeImage, Tray, type BrowserWindow } from "electron"
import { execFile } from "node:child_process"
import { statSync } from "node:fs"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { promisify } from "node:util"
import type { MainSetup } from "../sdk/main"
import { BACKGROUND_ARGUMENT, bringBack, called, putAway, staysBehind } from "./call"
import { QuickCall, type HandedOver, type Shortcut } from "./contract"
import { handedOver, menuRegistry } from "./hand-over"
import type definition from "./index"

// Explorer starts the app once per selected file, one after another; they open one conversation together.
const GATHER_MS = 600

const setup: MainSetup<typeof definition> = (ctx) => {
  // 자비수's own feature; OpenCode's builds and the other systems keep their behavior.
  if (ctx.build.channel !== "jabisu" || process.platform !== "win32") return

  const { shortcut, background, menu } = ctx.stores
  const login = { path: process.execPath, args: [BACKGROUND_ARGUMENT] }
  const status = { held: false, ending: false, menu: false }
  const given = { paths: handedOver(process.argv), timer: undefined as NodeJS.Timeout | undefined }

  const window = () => ctx.windows.focused() ?? ctx.windows.list()[0]

  const show = () => {
    const win = window()

    if (win) bringBack(win, ctx.windows.list())
  }

  const call = () => {
    const win = window()

    if (!win) return
    const action = called(win, background.value)

    if (action === "show") return show()

    if (action === "hide") return putAway(win)
    win.minimize()
  }

  const release = () => {
    if (status.held) globalShortcut.unregister(shortcut.value)
    status.held = false
  }

  const hold = (keys: Shortcut) => {
    status.held = keys !== "off" && globalShortcut.register(keys, call)

    if (keys !== "off" && !status.held) ctx.log.write("warn", "call keys are taken by another program", { keys })
  }

  // The folder of icons ships beside the app's code.
  const tray = new Tray(nativeImage.createFromPath(path.join(process.resourcesPath, "icons", "icon.ico")))

  tray.setToolTip("자비수")
  tray.on("click", show)
  // Built on every click, so the words follow the language chosen in the settings.
  tray.on("right-click", () =>
    tray.popUpContextMenu(
      Menu.buildFromTemplate([
        { label: ctx.t("tray.open"), click: show },
        { type: "separator" },
        { label: ctx.t("tray.quit"), click: () => app.quit() },
      ]),
    ),
  )

  const watch = (win: BrowserWindow) => {
    const close = (event: Electron.Event) => {
      if (!staysBehind({ background: background.value, ending: status.ending, windows: ctx.windows.list().length }))
        return
      event.preventDefault()
      putAway(win)
    }

    win.on("close", close)
    // Windows closes the windows itself when the person signs out or shuts down.
    win.on("session-end", ending)
    ctx.scope.addFinalizer(() => {
      if (win.isDestroyed()) return
      win.off("close", close)
      win.off("session-end", ending)
    })
  }

  const ending = () => {
    status.ending = true
  }

  // A second start only passes its arguments on to the app that is already running.
  const receive = (_event: Electron.Event, argv: string[]) => {
    const paths = handedOver(argv)

    if (paths.length === 0) return
    given.paths.push(...paths)
    clearTimeout(given.timer)
    given.timer = setTimeout(() => {
      show()
      provider.emit("given", null, window()?.id)
    }, GATHER_MS)
  }

  const putMenu = async (enabled: boolean) => {
    const folder = await mkdtemp(path.join(app.getPath("temp"), "jabisu-menu-"))

    try {
      const file = path.join(folder, "menu.reg")
      await writeFile(file, Buffer.from(`\ufeff${menuRegistry(enabled ? process.execPath : undefined)}`, "utf16le"))
      await run(path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe"), ["import", file], {
        windowsHide: true,
      })
      status.menu = enabled
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  app.on("second-instance", receive)
  app.on("before-quit", ending)
  ctx.windows.list().forEach(watch)
  ctx.windows.on("open", watch)
  hold(shortcut.value)

  ctx.scope.addFinalizer(() => {
    clearTimeout(given.timer)
    app.off("second-instance", receive)
    app.off("before-quit", ending)
    release()
    tray.destroy()
  })

  const provider = ctx.provide(QuickCall, {
    state: () => ({
      shortcut: shortcut.value,
      held: status.held,
      background: background.value,
      // Windows' own list is the truth: the person can also turn the entry off in the Task Manager.
      login: app.getLoginItemSettings(login).executableWillLaunchAtLogin,
      menu: status.menu,
    }),
    setShortcut: (keys) => {
      release()
      shortcut.set(keys)
      hold(keys)
      provider.changed()
    },
    setBackground: (enabled) => {
      background.set(enabled)
      provider.changed()
    },
    setLogin: (enabled) => {
      app.setLoginItemSettings({ ...login, openAtLogin: enabled })
      provider.changed()
    },
    setMenu: async (enabled) => {
      await putMenu(enabled)
      menu.set(enabled)
      provider.changed()
    },
    take: () => [...new Set(given.paths.splice(0))].flatMap(described),
  })

  // Written at every start: an update may have moved the program, and a new install starts without the entry. A build
  // from source has no program of its own for Explorer to start.
  if (ctx.build.packaged && menu.value)
    void putMenu(true).then(
      () => provider.changed(),
      // An office may forbid programs to write the registry; the setting then shows the entry as off.
      (error: unknown) => ctx.log.write("warn", "Explorer menu entry not written", { error: String(error) }),
    )
}

const run = promisify(execFile)

/** What a path names now; nothing when it has gone since the person clicked it, or its network drive has. */
function described(file: string): HandedOver[] {
  try {
    return [{ path: file, name: path.basename(file), folder: statSync(file).isDirectory() }]
  } catch {
    return []
  }
}

export default setup
