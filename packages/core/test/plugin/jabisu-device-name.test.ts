import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { JabisuDeviceName } from "@opencode/core/plugin/jabisu/device-name"
import { JabisuSync } from "@opencode/core/plugin/jabisu/sync"

const ACCOUNT = { server: "http://gateway.test", accountID: "acct_1", access: "jba_1" }

/** The gateway's `/v1/device`: one connection, its name, and what the app asked. */
function gateway(name: string, options: { readonly missing?: boolean } = {}) {
  const state = { name, requests: [] as string[] }
  const http = HttpClient.make((request) =>
    HttpClientRequest.toWeb(request).pipe(
      Effect.orDie,
      Effect.flatMap((web) =>
        Effect.promise(async () => {
          state.requests.push(`${web.method} ${new URL(web.url).pathname}`)
          if (options.missing || new URL(web.url).pathname !== "/v1/device")
            return new Response("Not found", { status: 404 })
          if (web.method === "PUT") state.name = ((await web.json()) as { name: string }).name
          return Response.json({ id: "grant_1", name: state.name })
        }),
      ),
      Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
    ),
  )
  return { state, http }
}

function memory(initial: Record<string, unknown> = {}) {
  const values = new Map<string, unknown>(Object.entries(initial))
  return {
    values,
    get: (key: string) => Effect.succeed(values.get(key) as never),
    set: (key: string, value: unknown) => Effect.sync(() => void values.set(key, value)),
    remove: (key: string) => Effect.sync(() => void values.delete(key)),
    scan: () => Effect.succeed({ entries: [] as never[] }),
  }
}

const OFFICE = { [JabisuSync.keys.pc]: { kind: "office", origin: "pc", at: 0 } }
const HOME = { [JabisuSync.keys.pc]: { kind: "home", origin: "pc", at: 0 } }
const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

describe("JabisuDeviceName", () => {
  test("names the PC by its kind and the computer's own name", () => {
    expect(JabisuDeviceName.make({ kind: "office", host: "DESKTOP-ABC1234" })).toBe("사무실 PC · DESKTOP-ABC1234")
    expect(JabisuDeviceName.make({ kind: "home", host: "  my  pc " })).toBe("집 PC · my pc")
    // Before the kind is known, the kind of computer stands in; without a computer name, the label alone.
    expect(JabisuDeviceName.make({ host: "DESKTOP-ABC1234", platform: "win32" })).toBe("Windows PC · DESKTOP-ABC1234")
    expect(JabisuDeviceName.make({ kind: "home", host: "" })).toBe("집 PC")
    expect(JabisuDeviceName.make({ platform: "darwin" })).toBe("Mac")
  })

  test("leaves out the network domain and survives a system that will not say", () => {
    expect(JabisuDeviceName.host(() => "PC123.corp.example")).toBe("PC123")
    expect(JabisuDeviceName.host(() => " DESKTOP-ABC1234 ")).toBe("DESKTOP-ABC1234")
    expect(
      JabisuDeviceName.host(() => {
        throw new Error("no name")
      }),
    ).toBe("")
  })

  test("reads the PC kind a sign-in chose", () => {
    expect(JabisuDeviceName.chosen({ [JabisuSync.PC_FIELD]: "office" })).toBe("office")
    expect(JabisuDeviceName.chosen({ [JabisuSync.PC_FIELD]: "elsewhere" })).toBeUndefined()
    expect(JabisuDeviceName.chosen(undefined)).toBeUndefined()
  })

  test("renames a connection from before 1.6.1 that still carries the kind-only name, once", async () => {
    const server = gateway("Windows PC")
    const storage = memory(HOME)
    await run(JabisuDeviceName.keep({ http: server.http, storage }, ACCOUNT, "DESKTOP-ABC1234"))
    expect(server.state.name).toBe("집 PC · DESKTOP-ABC1234")
    expect(server.state.requests).toEqual(["GET /v1/device", "PUT /v1/device"])
    // The next start finds the name it sent and asks nothing.
    await run(JabisuDeviceName.keep({ http: server.http, storage }, ACCOUNT, "DESKTOP-ABC1234"))
    expect(server.state.requests).toHaveLength(2)
  })

  test("keeps a name given on the web until the name the app makes changes", async () => {
    const server = gateway("명상 집 컴퓨터")
    const storage = memory(HOME)
    await run(JabisuDeviceName.keep({ http: server.http, storage }, ACCOUNT, "DESKTOP-ABC1234"))
    expect(server.state.name).toBe("명상 집 컴퓨터")
    expect(server.state.requests).toEqual(["GET /v1/device"])
    expect(storage.values.get(JabisuDeviceName.key("acct_1"))).toEqual({ name: "집 PC · DESKTOP-ABC1234" })

    // The person turns this PC into 사무실 PC: the app's name changed, so it is sent.
    storage.values.set(JabisuSync.keys.pc, OFFICE[JabisuSync.keys.pc])
    await run(JabisuDeviceName.keep({ http: server.http, storage }, ACCOUNT, "DESKTOP-ABC1234"))
    expect(server.state.name).toBe("사무실 PC · DESKTOP-ABC1234")

    // So is a renamed computer.
    await run(JabisuDeviceName.keep({ http: server.http, storage }, ACCOUNT, "OFFICE-7"))
    expect(server.state.name).toBe("사무실 PC · OFFICE-7")
    expect(server.state.requests).toEqual(["GET /v1/device", "PUT /v1/device", "PUT /v1/device"])
  })

  test("tries again on the next start when the server has no such address yet", async () => {
    const server = gateway("Windows PC", { missing: true })
    const storage = memory(OFFICE)
    await run(JabisuDeviceName.keep({ http: server.http, storage }, ACCOUNT, "DESKTOP-ABC1234"))
    expect(storage.values.has(JabisuDeviceName.key("acct_1"))).toBe(false)
    expect(server.state.requests).toEqual(["GET /v1/device"])
  })
})
