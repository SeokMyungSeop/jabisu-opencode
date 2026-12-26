import { existsSync, readdirSync, statSync } from "node:fs"
import { Effect, FileSystem, Path } from "effect"

export type Staged = {
  readonly path: string
  /** Whether this call made the copy, rather than finding it. */
  readonly copied: boolean
  /** Whether the copy just made takes over from another of the same version: 자비수 was installed again over it. */
  readonly replaces: boolean
}

// The service outlives the app, and Windows locks a running executable, so it runs from a copy outside the installed
// app. The folder is named after the bundled file as well as its version: installing the same version again brings a
// different file, and must not find the old copy. x64 and ARM64 installers share userData on Windows ARM64, so the
// architecture is part of the name too.
export const stageCli = Effect.fn("DesktopCli.stage")(function* (input: {
  readonly source: string
  readonly root: string
  readonly version: string
  readonly arch: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const release = `${input.version}-${input.arch}`.replace(/[^a-zA-Z0-9._-]/g, "-")

  // Synchronous on purpose, like the version read: this sits on the path to the first window's IPC port.
  const { size, mtimeMs } = yield* Effect.try({
    try: () => statSync(input.source),
    catch: (cause) => new Error(`Bundled CLI is unreadable: ${input.source}`, { cause }),
  })

  const stage = `${release}-${size.toString(36)}-${Math.trunc(mtimeMs).toString(36)}`
  const directory = path.join(input.root, stage)
  const destination = path.join(directory, path.basename(input.source))

  if (existsSync(destination)) return { path: destination, copied: false, replaces: false } satisfies Staged

  // 1.6.1 and before named the copy after its version alone.
  const replaces =
    existsSync(input.root) &&
    readdirSync(input.root).some((name) => name !== stage && (name === release || name.startsWith(`${release}-`)))

  const temp = destination + `.${process.pid}.tmp`
  yield* fs.makeDirectory(directory, { recursive: true })
  yield* fs.copyFile(input.source, temp)

  if (process.platform !== "win32") yield* fs.chmod(temp, 0o755)
  yield* fs
    .rename(temp, destination)
    .pipe(Effect.catch((error) => fs.remove(temp, { force: true }).pipe(Effect.andThen(Effect.fail(error)))))

  return { path: destination, copied: true, replaces } satisfies Staged
})

// Each bundled file stages its own copy of the CLI, and only the current one is ever started
// again: a downgrade stages its copy anew. Windows refuses to delete an executable that has not exited yet,
// so a failed removal is logged and retried on the next launch.
export const cleanStages = Effect.fn("DesktopCli.cleanStages")(function* (binary: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const current = path.dirname(binary)
  const root = path.dirname(current)
  const entries = yield* fs.readDirectory(root)
  yield* Effect.forEach(
    entries,
    Effect.fnUntraced(function* (entry) {
      const target = path.join(root, entry)

      if (target === current) return
      const stat = yield* fs.stat(target).pipe(Effect.orElseSucceed(() => undefined))

      if (stat?.type !== "Directory") return
      yield* fs
        .remove(target, { recursive: true, force: true })
        .pipe(Effect.catch((error) => Effect.logError("failed to clean staged v2 CLI", { path: target, error })))
    }),
    { concurrency: "unbounded" },
  )
})
