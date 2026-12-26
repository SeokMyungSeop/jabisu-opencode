import { Effect } from "effect"

/**
 * The running service to adopt at a start, if any. Installing the same version again leaves the service of the old copy
 * running, and its version matches, so the start that made the new copy stops it instead of adopting it.
 */
export const adoptable = <Found>(input: {
  readonly found: Found | undefined
  readonly replaces: boolean
  readonly stop: () => Promise<unknown>
}) =>
  Effect.gen(function* () {
    if (!input.replaces) return input.found
    yield* Effect.tryPromise(input.stop).pipe(
      Effect.tap(() => Effect.logInfo("stopped the v2 background service of a replaced copy")),
      Effect.catch((error) => Effect.logError("failed to stop a replaced v2 background service", { error })),
    )
    return undefined
  })
