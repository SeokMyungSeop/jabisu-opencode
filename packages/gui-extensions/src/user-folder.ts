import { app } from "electron"
import { access } from "node:fs/promises"

/**
 * A folder the system keeps for the user, or their home while it cannot be reached. Windows lets each one be moved to a
 * network drive; when that is away, Electron throws instead of naming the folder, or names one that is not there.
 * Windows takes some 20 seconds to give up on a computer that does not answer, so the look must not block the app.
 * Main process only.
 */
export async function userFolder(name: "documents" | "downloads" | "pictures") {
  try {
    const folder = app.getPath(name)
    await access(folder)

    return folder
  } catch {
    return app.getPath("home")
  }
}
