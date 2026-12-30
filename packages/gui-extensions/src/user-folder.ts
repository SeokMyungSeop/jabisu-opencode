import { app } from "electron"
import { existsSync } from "node:fs"

/**
 * A folder the system keeps for the user, or their home while it cannot be reached. Windows lets each one be moved to a
 * network drive; when that is away, Electron throws instead of naming the folder, or names one that is not there.
 * Main process only.
 */
export function userFolder(name: "documents" | "downloads" | "pictures") {
  try {
    const folder = app.getPath(name)

    if (existsSync(folder)) return folder
  } catch {}

  return app.getPath("home")
}
