import { beforeEach, expect, mock, test } from "bun:test"
import { EventEmitter } from "node:events"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

// What the fake system below holds, emptied before each test.
const system = {
  keys: new Map<string, () => void>(),
  taken: new Set<string>(),
}
const { keys, taken } = system
const login = { settings: undefined as { openAtLogin: boolean; path: string; args: string[] } | undefined }
const trays: (EventEmitter & { icon: string; tip?: string; gone?: boolean; menu?: { label?: string }[] })[] = []

const app = Object.assign(new EventEmitter(), {
  quit: () => {},
  getPath: () => tmpdir(),
  setLoginItemSettings: (settings: { openAtLogin: boolean; path: string; args: string[] }) =>
    void (login.settings = settings),
  getLoginItemSettings: () => ({ executableWillLaunchAtLogin: login.settings?.openAtLogin ?? false }),
})

await mock.module("electron", () => ({
  app,
  globalShortcut: {
    register: (name: string, call: () => void) => !taken.has(name) && !!keys.set(name, call),
    unregister: (name: string) => keys.delete(name),
  },
  Menu: { buildFromTemplate: (items: { label?: string }[]) => items },
  nativeImage: { createFromPath: (file: string) => file },
  Tray: class extends EventEmitter {
    tip?: string
    gone?: boolean
    menu?: { label?: string }[]
    constructor(readonly icon: string) {
      super()
      trays.push(this)
    }
    setToolTip = (tip: string) => void (this.tip = tip)
    popUpContextMenu = (menu: { label?: string }[]) => void (this.menu = menu)
    destroy = () => void (this.gone = true)
  },
}))

// What `reg import` was given, read while the file is there.
const imported: string[] = []
const refuse = { registry: false }

await mock.module("node:child_process", () => ({
  execFile: (_file: string, args: string[], _options: object, done: (error: Error | null) => void) => {
    if (refuse.registry) return done(new Error("Access is denied"))
    imported.push(readFileSync(args[1]!, "utf16le"))
    done(null)
  },
}))

const setup = (await import("./main")).default

class Window extends EventEmitter {
  visible = true
  focused = false
  isVisible = () => this.visible
  isFocused = () => this.focused
  isMinimized = () => false
  isDestroyed = () => false
  blur = () => void (this.focused = false)
  hide = () => void (this.visible = false)
  minimize = () => void (this.focused = false)
  restore = () => {}
  show = () => void (this.visible = true)
  showInactive = this.show
  focus = () => void (this.focused = true)
}

function start(options: { channel?: string; shortcut?: string; background?: boolean; packaged?: boolean } = {}) {
  const store = <T>(value: T) => ({
    value,
    set(next: T) {
      this.value = next
    },
  })
  const window = new Window()
  const cleanups: (() => void)[] = []
  const provided: {
    state(): object
    setShortcut(keys: string): void
    setLogin(on: boolean): void
    setMenu(on: boolean): Promise<void>
    take(): { path: string; name: string; folder: boolean }[]
  }[] = []
  const emitted: string[] = []
  const stores = {
    shortcut: store(options.shortcut ?? "Control+Alt+J"),
    background: store(options.background ?? false),
    menu: store(true),
  }
  setup({
    build: { channel: options.channel ?? "jabisu", packaged: options.packaged ?? false },
    stores,
    windows: { focused: () => window, list: () => [window], on: () => () => {} },
    scope: { addFinalizer: (cleanup: () => void) => void cleanups.push(cleanup) },
    log: { write: () => {} },
    t: (key: string) => key,
    provide: (_: unknown, impl: (typeof provided)[number]) => {
      provided.push(impl)
      return { changed: () => {}, emit: (event: string) => void emitted.push(event) }
    },
    // SAFETY: only the parts of the host this extension uses.
  } as unknown as Parameters<typeof setup>[0])
  return {
    window,
    stores,
    emitted,
    provider: provided[0],
    end: () => cleanups.reverse().forEach((cleanup) => cleanup()),
  }
}

const windows = process.platform === "win32" ? test : test.skip

beforeEach(() => {
  keys.clear()
  taken.clear()
  trays.length = 0
  login.settings = undefined
  app.removeAllListeners()
  Object.assign(process, { resourcesPath: "C:\\app\\resources" })
})

windows("holds the call key and shows an icon by the clock, only in 자비수", () => {
  start({ channel: "prod" })
  expect([keys.size, trays.length]).toEqual([0, 0])

  const { window, provider, end } = start()
  expect([...keys.keys()]).toEqual(["Control+Alt+J"])
  expect(trays[0]).toMatchObject({ icon: "C:\\app\\resources\\icons\\icon.ico", tip: "자비수" })
  expect(provider.state()).toMatchObject({ held: true, login: false })

  window.visible = false
  keys.get("Control+Alt+J")!()
  expect([window.visible, window.focused]).toEqual([true, true])
  window.visible = false
  trays[0].emit("click")
  expect(window.visible).toBe(true)
  trays[0].emit("right-click")
  expect(trays[0].menu?.map((item) => item.label)).toEqual(["tray.open", undefined, "tray.quit"])

  end()
  expect([keys.size, trays[0].gone]).toEqual([0, true])
})

windows("changes the key, says when another program holds it, and lets it go", () => {
  const { provider, stores } = start()
  taken.add("Alt+Space")
  provider.setShortcut("Alt+Space")
  expect(provider.state()).toMatchObject({ shortcut: "Alt+Space", held: false })
  expect(keys.size).toBe(0)
  provider.setShortcut("Control+Shift+Space")
  expect(provider.state()).toMatchObject({ held: true })
  provider.setShortcut("off")
  expect(keys.size).toBe(0)
  expect(stores.shortcut.value).toBe("off")
})

windows("starts with Windows without a window, and stops when asked", () => {
  const { provider } = start()
  provider.setLogin(true)
  expect(login.settings).toEqual({ openAtLogin: true, path: process.execPath, args: ["--background"] })
  expect(provider.state()).toMatchObject({ login: true })
  provider.setLogin(false)
  expect(login.settings?.openAtLogin).toBe(false)
})

windows("keeps the last window behind only when asked, and never while the app or Windows ends", () => {
  const close = (window: Window) => {
    const event = { prevented: false, preventDefault: () => void (event.prevented = true) }
    window.emit("close", event)
    return event.prevented
  }
  expect(close(start().window)).toBe(false)

  const kept = start({ background: true }).window
  expect(close(kept)).toBe(true)
  expect(kept.visible).toBe(false)
  kept.emit("session-end")
  expect(close(kept)).toBe(false)

  const quitting = start({ background: true }).window
  app.emit("before-quit")
  expect(close(quitting)).toBe(false)
})

windows("opens the files selected in Explorer together, once, in front", async () => {
  const folder = mkdtempSync(path.join(tmpdir(), "jabisu-hand-over-"))

  try {
    const first = path.join(folder, "회의록 최종본.hwpx")
    writeFileSync(first, "")
    const { window, provider, emitted } = start()
    window.visible = false
    app.emit("second-instance", {}, ["Jabisu.exe", `--hand-over=${first}`])
    app.emit("second-instance", {}, ["Jabisu.exe", `--hand-over=${folder}`])
    app.emit("second-instance", {}, ["Jabisu.exe", `--hand-over=${first}`])
    app.emit("second-instance", {}, ["Jabisu.exe", `--hand-over=${path.join(folder, "지운 파일.txt")}`])
    expect(emitted).toEqual([])
    await Bun.sleep(800)
    expect(emitted).toEqual(["given"])
    expect(window.visible).toBe(true)
    expect(provider.take()).toEqual([
      { path: first, name: "회의록 최종본.hwpx", folder: false },
      { path: folder, name: path.basename(folder), folder: true },
    ])
    expect(provider.take()).toEqual([])

    app.emit("second-instance", {}, ["Jabisu.exe"])
    await Bun.sleep(800)
    expect(emitted).toEqual(["given"])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})

windows("writes Explorer's entry at each start, and takes it away when it is turned off", async () => {
  imported.length = 0
  const { provider, stores } = start({ packaged: true })
  await Bun.sleep(50)
  expect(imported[0]).toContain("자비수에게 맡기기")
  expect(imported[0]).toContain("--hand-over=")
  expect(provider.state()).toMatchObject({ menu: true })

  await provider.setMenu(false)
  expect(imported[1]).toContain("[-HKEY_CURRENT_USER\\Software\\Classes\\Directory\\shell\\Jabisu]")
  expect(imported[1]).not.toContain("--hand-over=")
  expect([provider.state(), stores.menu.value]).toMatchObject([{ menu: false }, false])

  // An office that forbids it leaves the switch as it was.
  refuse.registry = true
  expect(
    await provider.setMenu(true).then(
      () => "written",
      () => "refused",
    ),
  ).toBe("refused")
  refuse.registry = false
  expect([provider.state(), stores.menu.value]).toMatchObject([{ menu: false }, false])
})

// The uninstaller cleans up what `setLogin` and `setMenu` left, except when an update removes the old version.
test("the uninstaller takes the start with Windows and Explorer's entry away", async () => {
  const script = await Bun.file(
    new URL("../../../desktop/resources/windows/installer.nsh", import.meta.url).pathname.replace(/^\/(?=[A-Z]:)/, ""),
  ).text()
  const uninstall = /!macro customUnInstall([\s\S]*?)!macroend/.exec(script)?.[1] ?? ""
  expect(uninstall).toContain("${ifNot} ${isUpdated}")
  expect(uninstall).toContain(`DeleteRegValue HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Run" "\${APP_ID}"`)
  expect(uninstall).toContain("!insertmacro removeExplorerMenu")
  const menu = /!macro removeExplorerMenu([\s\S]*?)!macroend/.exec(script)?.[1] ?? ""
  expect(menu).toContain('DeleteRegKey HKCU "Software\\Classes\\*\\shell\\Jabisu"')
  expect(menu).toContain('DeleteRegKey HKCU "Software\\Classes\\Directory\\shell\\Jabisu"')
})
