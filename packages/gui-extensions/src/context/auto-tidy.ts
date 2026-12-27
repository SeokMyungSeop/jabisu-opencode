import { createResource } from "solid-js"
import { builtin, locationOf } from "../builtin-server"
import { useExtension } from "../sdk"
import type definition from "./index"

/**
 * Whether the engine tidies a full conversation by itself: its own setting, kept in the person's configuration file, on
 * unless a file says otherwise. Read once `needed` holds, and again each time it comes to.
 */
export function createAutoTidy(needed: () => boolean = () => true) {
  const ctx = useExtension<typeof definition>()

  return createResource(
    () => (needed() ? builtin(ctx.servers) : undefined),
    async (server) => {
      const entries = await server.client.config.get({ location: locationOf(server) })

      return entries.reduce((on, entry) => (entry.type === "document" ? (entry.info.compaction?.auto ?? on) : on), true)
    },
    { initialValue: true },
  )
}
