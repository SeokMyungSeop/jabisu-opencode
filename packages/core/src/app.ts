export * as App from "./app.js"

import { Context, Layer } from "effect"
import { makeGlobalNode } from "@opencode/util/effect/app-node"

export interface Info {
  readonly name: string
  readonly version: string
  readonly channel: string
}

export const Metadata = Context.Reference<Info>("@opencode/App", {
  defaultValue: () => make(),
})

export function make(input: Partial<Info> = {}): Info {
  return {
    name: input.name ?? "opencode",
    version: input.version ?? "unknown",
    channel: input.channel ?? "unknown",
  }
}

export function useragent(app: Info) {
  return `opencode/${app.channel}/${app.version}/${app.name}`
}

/**
 * Whether OpenCode's free models are left out. 자비수 has a free console of its own, and OpenCode's refuse its version
 * numbers, so a person who connected nothing would only get an error from them.
 */
export function hidesFreeModels(app: Info) {
  return (
    app.channel === "jabisu" || ["1", "true"].includes(process.env.OPENCODE_DISABLE_FREE_MODELS?.toLowerCase() ?? "")
  )
}

/**
 * Whether the settings a folder brings with it count, which may name programs that start as soon as it is opened. In
 * 자비수 a folder is where papers and archives from others are put, and no one is asked whether to trust one, so only
 * the person's own settings do. What its AGENTS.md says is still read, as it starts nothing.
 */
export function heedsFolders(app: Partial<Info> | undefined) {
  return app?.channel !== "jabisu"
}

export const layer = (input?: Partial<Info>) => Layer.succeed(Metadata, make(input))

export const configured = (input?: Partial<Info>) =>
  makeGlobalNode({ service: Metadata, layer: layer(input), deps: [] })

export const node = configured()
