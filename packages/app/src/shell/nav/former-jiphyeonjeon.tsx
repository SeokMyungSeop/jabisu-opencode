import { Schema } from "effect"
import { createEffect } from "solid-js"
import { addProject } from "@/home/projects/add"
import { Persistence } from "@/runtime/persistence/schema"
import { Persist, persisted } from "@/runtime/persistence/storage"
import { ServerConnection, useServers } from "@/runtime/server/registry"
import { useServerCtx } from "@/runtime/server/runtime"

const MovedSchema = Persistence.struct({ done: Schema.Boolean })

/**
 * 1.7 took 집현전 out. One a person made before is a folder with its conversations and papers, which the list on the left
 * had left out, so each becomes a 작업실 there. It happens once: one taken off the list afterwards stays off.
 */
export function FormerJiphyeonjeon() {
  const servers = useServers()
  const server = () => servers.visible.find((conn) => ServerConnection.builtin(conn))
  const ctx = useServerCtx(server)

  const [moved, setMoved, , ready] = persisted(Persist.global("jabisu.jiphyeonjeon.moved"), MovedSchema, {
    done: false,
  })

  createEffect(() => {
    const current = ctx()

    if (!current || !ready() || moved.done) return
    void current.sdk.api.jabisu.jiphyeonjeon
      .list({})
      .then(({ items }) => {
        for (const item of items) addProject(current, item.directory)
        setMoved("done", true)
      })
      .catch(() => undefined)
  })

  return null
}
