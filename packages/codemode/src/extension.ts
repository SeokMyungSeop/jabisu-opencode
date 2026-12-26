export * as Extension from "./extension.js"

/**
 * Host functions a program calls directly as globals. Values crossing in either direction are converted, never
 * shared: arguments come in as copies, results go out as copies, and a function inside a result is callable the
 * same way. Extension calls are not tool calls. A global may return a value, a Promise, or an Effect; the program
 * awaits an Effect like a Promise, it starts only after the `extension.before` hook, and its requirements must be
 * among those the runtime's tools and hooks already have.
 */
export type Extension = {
  readonly name: string
  readonly globals: Readonly<Record<string, Function>>
}

export const make = (options: Extension): Extension => {
  for (const [name, value] of Object.entries(options.globals)) {
    if (typeof value !== "function") {
      throw new TypeError(`Extension "${options.name}" global "${name}" must be a function.`)
    }
  }
  return { name: options.name, globals: { ...options.globals } }
}
