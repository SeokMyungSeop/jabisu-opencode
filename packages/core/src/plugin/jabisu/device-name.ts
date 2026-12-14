export * as JabisuDeviceName from "./device-name.js"

import os from "node:os"
import { Effect, Option, Schema, Semaphore } from "effect"
import type { HttpClient } from "effect/http"
import { JabisuSync } from "./sync.js"

// What the 자비수 account server shows for this PC on its approval page and in 「내 계정」: the PC kind the person chose
// and the computer's own name, as in 「사무실 PC · DESKTOP-ABC1234」 (명상, 2026-12-14). Up to 1.6.0 it was only the
// kind of computer (명상, 2026-12-08), which left every PC in the list 「Windows PC」.
//
// The person may also rename a PC on the web. So the app sends its name again only when the name it makes changes (a
// new computer name, or 집 PC turned 사무실 PC); a connection made before 1.6.1 is renamed only while it still carries
// the old kind-only name.

/** What 1.6.0 and earlier named every connection: nobody chose these, so a connection still named so may be renamed. */
export const UNNAMED: ReadonlySet<string> = new Set(["", "Windows PC", "Mac", "Linux PC"])

const KIND: Record<JabisuSync.PcKind, string> = { home: "집 PC", office: "사무실 PC" }

/** The kind of computer, for a PC whose kind (집 PC or 사무실 PC) is not known yet. */
export function platformName(platform: NodeJS.Platform = process.platform) {
  if (platform === "win32") return "Windows PC"
  if (platform === "darwin") return "Mac"
  return "Linux PC"
}

/**
 * The computer's name without its network domain, which says where the PC is connected rather than which PC it is
 * (「PC123.corp.example」 → 「PC123」); empty when the system does not say.
 */
export function host(read: () => string = os.hostname) {
  try {
    return read().trim().split(".")[0]?.trim() ?? ""
  } catch {
    return ""
  }
}

/** 「사무실 PC · DESKTOP-ABC1234」; the kind of computer stands in for an unknown PC kind, and a missing name is left out. */
export function make(input: {
  readonly kind?: JabisuSync.PcKind
  readonly host?: string
  readonly platform?: NodeJS.Platform
}) {
  const label = input.kind ? KIND[input.kind] : platformName(input.platform)
  const name = input.host?.replace(/\s+/g, " ").trim()
  return name ? `${label} · ${name}` : label
}

/** The PC kind a sign-in's answers chose, if they chose one. */
export function chosen(answer: Readonly<Record<string, unknown>> | undefined): JabisuSync.PcKind | undefined {
  const value = answer?.[JabisuSync.PC_FIELD]
  return value === "home" || value === "office" ? value : undefined
}

/** The name this app last gave the connection of an account, kept so a name given on the web is not overwritten. */
export const key = (accountID: string) => `device-name:${accountID}`

const Sent = Schema.Struct({ name: Schema.String })
const decodeSent = Schema.decodeUnknownOption(Sent)
const decodeDevice = Schema.decodeUnknownOption(Schema.Struct({ id: Schema.String, name: Schema.String }))

// Every folder's instance of the plugin asks when the app starts; one at a time, so the rest find the name sent.
const naming = Semaphore.makeUnsafe(1)

/**
 * Gives the connection this PC's name when the name the app makes is not the one it last gave. The first time, it
 * renames only a connection still carrying a kind-only name; one with any other name (the one sent at sign-in, or one
 * the person gave on the web) is only noted. A server without the address, or a cut connection, leaves it for the next
 * start.
 */
export const keep = Effect.fn("JabisuDeviceName.keep")(function* (
  deps: { readonly http: HttpClient.HttpClient; readonly storage: JabisuSync.Storage },
  account: JabisuSync.Connected,
  computer: string = host(),
) {
  return yield* naming.withPermit(
    Effect.gen(function* () {
      const name = make({ kind: (yield* JabisuSync.pc(deps.storage))?.kind, host: computer })
      const sent = Option.getOrUndefined(decodeSent(yield* deps.storage.get(key(account.accountID))))
      if (sent?.name === name) return
      const note = deps.storage.set(key(account.accountID), { name })
      if (sent === undefined) {
        const current = yield* JabisuSync.request(deps.http, "GET", `${account.server}/v1/device`, account.access)
        if (current.status !== 200) return
        const device = Option.getOrUndefined(decodeDevice(current.body))
        if (!device) return
        if (!UNNAMED.has(device.name.trim())) return yield* note
      }
      const reply = yield* JabisuSync.request(deps.http, "PUT", `${account.server}/v1/device`, account.access, { name })
      if (reply.status === 200) yield* note
    }),
  )
})
