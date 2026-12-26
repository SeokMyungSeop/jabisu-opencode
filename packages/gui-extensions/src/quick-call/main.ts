import { app, globalShortcut, Menu, nativeImage, Tray, type BrowserWindow } from "electron"
import path from "node:path"
import type { MainSetup } from "../sdk/main"
import { BACKGROUND_ARGUMENT, called, putAway, staysBehind } from "./call"
import { QuickCall, type Shortcut } from "./contract"
import type definition from "./index"

const setup: MainSetup<typeof definition> = (ctx) => {
  // 자비수's own feature; OpenCode's builds and the other systems keep their behavior.
  if (ctx.build.channel !== "jabisu" || process.platform !== "win32") return

  const { shortcut, background } = ctx.stores
  const login = { path: process.execPath, args: [BACKGROUND_ARGUMENT] }
  const status = { held: false, ending: false }

  const window = () => ctx.windows.focused() ?? ctx.windows.list()[0]

  const show = () => {
    const win = window()

    if (!win) return

    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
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

  app.on("before-quit", ending)
  ctx.windows.list().forEach(watch)
  ctx.windows.on("open", watch)
  hold(shortcut.value)

  ctx.scope.addFinalizer(() => {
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
  })
}

export default setup
