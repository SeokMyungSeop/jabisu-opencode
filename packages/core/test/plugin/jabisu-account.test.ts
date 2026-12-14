import { describe, expect, test } from "bun:test"
import { Clock, Effect } from "effect"
import { TestClock } from "effect/testing"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Agent } from "@opencode/core/agent"
import { Credential } from "@opencode/core/credential"
import { Integration } from "@opencode/core/integration"
import { Model } from "@opencode/core/model"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginHost } from "@opencode/core/plugin/host"
import { JabisuAccount } from "@opencode/core/plugin/jabisu/account"
import { JabisuDeviceName } from "@opencode/core/plugin/jabisu/device-name"
import { JabisuSync } from "@opencode/core/plugin/jabisu/sync"
import { Provider } from "@opencode/core/provider"
import { Session } from "@opencode/core/session"
import { SessionCompaction } from "@opencode/core/session/compaction"
import { withEnv } from "../fixture/env"
import { drain } from "../lib/clock"
import { testEffect } from "../lib/effect"
import { PluginTestLayer } from "./fixture"

const it = testEffect(PluginTestLayer)
const integrationID = Integration.ID.make(JabisuAccount.ID)
const providerID = Provider.ID.make(JabisuAccount.ID)
const methodID = Integration.MethodID.make("device")

const addPlugin = (channel = "jabisu") =>
  Effect.gen(function* () {
    const plugin = yield* Plugin.Service
    const host = yield* PluginHost.make(plugin)
    yield* JabisuAccount.Plugin.effect({ ...host, app: { ...host.app, channel } })
  })

// Periodic checks run on TestClock, but a loopback request takes real time that `drain` does not wait for.
// Calling the server's handler in-process keeps each request within `drain`.
// Each request is also noted with the test clock's time, so waits between asks can be checked exactly.
const inProcess = (server: { fetch: (request: Request) => Response | Promise<Response>; state?: { sent: string[] } }) =>
  Effect.provideService(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Clock.currentTimeMillis.pipe(
        Effect.tap((time) => Effect.sync(() => server.state?.sent.push(`${new URL(request.url).pathname}@${time}`))),
        Effect.andThen(HttpClientRequest.toWeb(request)),
        Effect.orDie,
        Effect.flatMap((web) => Effect.promise(async () => server.fetch(web))),
        Effect.map((response) => HttpClientResponse.fromWeb(request, response)),
      ),
    ),
  )

const NAMES: Record<string, string> = {
  "jabisu-free": "자비수 무료",
  "jabisu-basic": "자비수 기본",
  "jabisu-careful": "자비수 꼼꼼",
}

/** A stand-in for 명상's gateway, speaking the promises in its README. */
function gateway(options: { waits?: string[]; refused?: string; beta?: boolean } = {}) {
  const state = {
    plan: "free" as "free" | "paid",
    waits: [...(options.waits ?? [])],
    requests: [] as string[],
    sent: [] as string[],
    // Bodies the app started a sign-in with.
    started: [] as unknown[],
    refreshes: 0,
    // Refresh tokens that still work; one used twice cuts the connection, as the gateway does.
    live: new Set<string>(),
    issued: 0,
    revoked: false,
    authorization: [] as (string | null)[],
    // Notices the app agreed to when turning keeping conversations on.
    agreed: [] as unknown[],
    // The name the connection carries, as the sign-in gave it or the app or the web changed it.
    device: "",
  }
  const tokens = () => {
    state.issued++
    const refresh = `jbr_${state.issued}`
    state.live.add(refresh)
    return { token_type: "Bearer", access_token: `jba_${state.issued}`, refresh_token: refresh, expires_in: 3600 }
  }
  const fetch = async (request: Request) => {
    const url = new URL(request.url)
    state.requests.push(`${request.method} ${url.pathname}`)
    if (url.pathname === "/auth/device/code") {
      const body = (await request.json()) as { device_name?: string }
      state.started.push(body)
      state.device = body.device_name ?? ""
      return Response.json({
        device_code: "jbd_device",
        user_code: "BCDF-GHJK",
        verification_uri: `${url.origin}/device`,
        verification_uri_complete: "/device?code=BCDF-GHJK",
        expires_in: 600,
        interval: 5,
      })
    }
    if (url.pathname === "/auth/device/token") {
      const form = (await request.json()) as Record<string, string>
      if (form.grant_type === "refresh_token") {
        state.refreshes++
        if (!state.live.delete(form.refresh_token ?? "")) {
          state.revoked = true
          return Response.json({ error: "invalid_grant" }, { status: 400 })
        }
        return Response.json(tokens())
      }
      if (form.device_code !== "jbd_device") return Response.json({ error: "invalid_grant" }, { status: 400 })
      const wait = state.waits.shift()
      if (wait) return Response.json({ error: wait }, { status: 400 })
      if (options.refused) return Response.json({ error: options.refused }, { status: 400 })
      return Response.json(tokens())
    }
    state.authorization.push(request.headers.get("authorization"))
    if (state.revoked)
      return Response.json(
        { error: { type: "jabisu_signed_out", message: "자비수 계정 연결이 끊겼어요." } },
        { status: 401 },
      )
    const headers = { "x-jabisu-plan": state.plan }
    if (url.pathname === "/v1/sync/on") {
      const body = (await request.json()) as { notice?: string }
      state.agreed.push(body)
      if (body.notice !== JabisuSync.NOTICE)
        return Response.json(
          { error: { type: "jabisu_sync_notice", message: "지금 안내에 동의해야 해요." } },
          { status: 409 },
        )
      return Response.json({ enabled: true, notice: JabisuSync.NOTICE }, { headers })
    }
    if (url.pathname === "/v1/device") {
      if (request.method === "PUT") state.device = ((await request.json()) as { name: string }).name
      return Response.json({ id: "grant_1", name: state.device }, { headers })
    }
    if (url.pathname === "/api/user")
      return Response.json({ id: "acct_1", email: "test@jabisu.kr", name: "시험", plan: state.plan }, { headers })
    if (url.pathname === "/v1/models") {
      const ids = state.plan === "paid" ? ["jabisu-basic", "jabisu-careful"] : ["jabisu-free"]
      const data = ids.map((id) => ({ id, name: NAMES[id], context_length: 400000, max_output_tokens: 32000 }))
      // 자비수 베타 holds 0.5M tokens and is summarized from 0.4M.
      const beta = {
        id: "jabisu-beta",
        name: "자비수 베타",
        context_length: 500000,
        max_output_tokens: 32000,
        compact_at: 400000,
      }
      return Response.json(
        { object: "list", data: options.beta && state.plan === "free" ? [...data, beta] : data },
        { headers },
      )
    }
    return new Response("Not found", { status: 404 })
  }
  return { state, fetch }
}

const URL_ENV = { [JabisuAccount.ENV]: "http://gateway.test/" }

const listed = () =>
  Effect.gen(function* () {
    const models = yield* Model.Service
    const result = []
    for (const id of Object.keys(NAMES)) {
      const model = yield* models.get(providerID, Model.ID.make(id))
      if (model) result.push(`${id}:${model.name}`)
    }
    return result
  })

// The engine remembers the last token exchange across every copy of the plugin, so a test that refreshes uses a
// refresh token no other test exchanged.
const connected = (expires = Number.MAX_SAFE_INTEGER, refresh = "jbr_0") =>
  Effect.gen(function* () {
    const credentials = yield* Credential.Service
    return yield* credentials.create({
      integrationID,
      value: Credential.OAuth.make({
        type: "oauth",
        methodID,
        access: "jba_0",
        refresh,
        expires,
        metadata: { server: "http://gateway.test", accountID: "acct_1", email: "test@jabisu.kr" },
      }),
    })
  })

const respond = (kind: "primary" | "title", response: Response) =>
  Effect.gen(function* () {
    const hooks = yield* PluginHooks.Service
    return yield* hooks.trigger("session", "http.response", {
      sessionID: Session.ID.make("ses_account"),
      agent: Agent.ID.make("build"),
      model: Model.Ref.make({ providerID, id: Model.ID.make("jabisu-basic") }),
      kind,
      request: new Request("http://gateway.test/v1/chat/completions"),
      response,
    })
  })

describe("JabisuAccount", () => {
  test("uses the public server unless the environment names another", () => {
    expect(JabisuAccount.server({})).toBe("https://account.sejong-nexus.ai.kr")
    expect(JabisuAccount.server({ [JabisuAccount.ENV]: "  " })).toBe(JabisuAccount.DEFAULT_SERVER)
    expect(JabisuAccount.server({ [JabisuAccount.ENV]: "http://127.0.0.1:4327/" })).toBe("http://127.0.0.1:4327")
    expect(JabisuAccount.server({ [JabisuAccount.ENV]: "ftp://gateway.test" })).toBeUndefined()
  })

  it.effect("is not offered with a server that is not HTTP(S) or off the jabisu channel", () =>
    Effect.gen(function* () {
      const integrations = yield* Integration.Service
      const providers = yield* Provider.Service
      yield* withEnv(URL_ENV, () => addPlugin("latest"))
      yield* withEnv({ [JabisuAccount.ENV]: "ftp://gateway.test" }, () => addPlugin())
      expect(yield* integrations.get(integrationID)).toBeUndefined()
      expect(yield* providers.get(providerID)).toBeUndefined()
    }),
  )

  it.effect("connects through the device sign-in, waiting and slowing down as told, and lists the free model", () => {
    const server = gateway({ waits: ["authorization_pending", "slow_down"] })
    return withEnv(URL_ENV, () =>
      Effect.gen(function* () {
        yield* addPlugin().pipe(inProcess(server))
        const integrations = yield* Integration.Service
        // A PC that was never asked is asked its kind before the sign-in.
        expect((yield* integrations.get(integrationID))?.methods).toEqual([
          { id: methodID, type: "oauth", label: "자비수 계정으로 로그인", form: JabisuSync.form(undefined) },
        ])
        expect(yield* listed()).toEqual([])

        const attempt = yield* integrations.oauth
          .connect({ integrationID, methodID, answer: { pc: "office" } })
          .pipe(inProcess(server))
        expect(attempt.url).toBe("http://gateway.test/device?code=BCDF-GHJK")
        expect(attempt.instructions).toBe("브라우저에 나온 코드가 BCDF-GHJK인지 확인하고 「연결하기」를 눌러 주세요.")
        const status = () => integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })
        for (let round = 0; round < 40 && (yield* status()).status === "pending"; round++) yield* drain
        expect((yield* status()).status).toBe("complete")

        // The first ask waits the interval; slow_down adds five seconds before the next.
        const times = server.state.sent.flatMap((item) => {
          const [path, time] = item.split("@")
          return path === "/auth/device/code" || path === "/auth/device/token" ? [Number(time)] : []
        })
        const start = times[0] ?? 0
        expect(times.map((time) => time - start)).toEqual([0, 5000, 10000, 20000])
        // The PC kind chosen before the sign-in names the PC, with the computer's own name (명상, 2026-12-14).
        const name = JabisuDeviceName.make({ kind: "office", host: JabisuDeviceName.host() })
        expect(server.state.started).toEqual([{ device_name: name }])
        // The name the sign-in gave is only noted afterwards, not sent again.
        expect(server.state.requests.filter((item) => item.endsWith("/v1/device"))).toEqual(["GET /v1/device"])
        expect(server.state.device).toBe(name)

        const credentials = yield* Credential.Service
        expect((yield* credentials.list(integrationID))[0]?.value).toMatchObject({
          type: "oauth",
          access: "jba_1",
          refresh: "jbr_1",
          metadata: { server: "http://gateway.test", accountID: "acct_1", email: "test@jabisu.kr", name: "시험" },
        })
        const connection = (yield* integrations.get(integrationID))?.connections[0]
        expect(connection?.type === "credential" ? connection.label : undefined).toBe("test@jabisu.kr")
        expect(yield* listed()).toEqual(["jabisu-free:자비수 무료"])
        expect(server.state.authorization.at(-1)).toBe("Bearer jba_1")
        expect(required(yield* (yield* Provider.Service).get(providerID))).toMatchObject({
          name: "자비수 계정",
          package: "@opencode/ai/providers/openai-compatible",
          settings: { baseURL: "http://gateway.test/v1" },
        })
      }),
    )
  })

  it.effect("asks the kind of PC once, and keeps conversations only once 내 PC agrees to the notice", () => {
    const server = gateway()
    return withEnv(URL_ENV, () =>
      Effect.gen(function* () {
        const integrations = yield* Integration.Service
        const signIn = (answer: Record<string, string>) =>
          Effect.gen(function* () {
            const attempt = yield* integrations.oauth.connect({ integrationID, methodID, answer })
            const status = () => integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })
            for (let round = 0; round < 40 && (yield* status()).status === "pending"; round++) yield* drain
            return (yield* status()).status
          })
        yield* addPlugin()

        // An unanswered question stops the sign-in before the server is asked anything.
        const missing = yield* integrations.oauth.connect({ integrationID, methodID, answer: {} }).pipe(Effect.flip)
        expect(String(missing)).toContain("pc")
        expect(server.state.requests).toEqual([])

        expect(yield* signIn({ pc: "home", sync: "on" })).toBe("complete")
        expect(server.state.agreed).toEqual([{ notice: JabisuSync.NOTICE }])
        expect(server.state.authorization.at(-1)).toBe("Bearer jba_1")

        // The app started again asks only whether to keep conversations, now that the PC's kind is known.
        yield* addPlugin()
        const methods = (yield* integrations.get(integrationID))?.methods
        expect(methods?.[0]?.type === "oauth" ? methods[0].form?.map((field) => field.key) : undefined).toEqual([
          JabisuSync.SYNC_FIELD,
        ])
        expect(yield* signIn({ sync: "off" })).toBe("complete")
        expect(server.state.agreed).toHaveLength(1)
      }).pipe(inProcess(server)),
    )
  })

  for (const [error, message] of [
    ["access_denied", "브라우저에서 연결을 취소했어요. 다시 연결해 주세요."],
    ["expired_token", "연결 시간이 지났어요. 다시 연결해 주세요."],
  ] as const)
    it.effect(`ends a device sign-in the server answers with ${error}`, () => {
      const server = gateway({ refused: error })
      return withEnv(URL_ENV, () =>
        Effect.gen(function* () {
          yield* addPlugin().pipe(inProcess(server))
          const integrations = yield* Integration.Service
          const attempt = yield* integrations.oauth
            .connect({ integrationID, methodID, answer: { pc: "office" } })
            .pipe(inProcess(server))
          yield* TestClock.adjust("5 seconds")
          yield* drain
          expect(yield* integrations.oauth.status({ integrationID, attemptID: attempt.attemptID })).toMatchObject({
            status: "failed",
            message: message,
          })
          expect(yield* (yield* Credential.Service).list(integrationID)).toEqual([])
        }),
      )
    })

  it.effect("exchanges an expiring token once however many requests need it, and keeps the new refresh token", () => {
    const server = gateway()
    server.state.live.add("jbr_0")
    return withEnv(URL_ENV, () =>
      Effect.gen(function* () {
        const credential = yield* connected(0)
        yield* addPlugin().pipe(inProcess(server))
        yield* drain
        const integrations = yield* Integration.Service
        const active = required(yield* integrations.connection.active(integrationID))
        const resolved = yield* Effect.all(
          Array.from({ length: 5 }, () => integrations.connection.resolve(active)),
          { concurrency: "unbounded" },
        ).pipe(inProcess(server))
        expect(server.state.refreshes).toBe(1)
        expect(server.state.revoked).toBe(false)
        expect(new Set(resolved.map((value) => (value?.type === "oauth" ? value.refresh : undefined)))).toEqual(
          new Set(["jbr_1"]),
        )
        expect((yield* (yield* Credential.Service).get(credential.id))?.value).toMatchObject({
          access: "jba_1",
          refresh: "jbr_1",
        })
        expect(yield* listed()).toEqual(["jabisu-free:자비수 무료"])
      }),
    )
  })

  it.effect("exchanges a token once when several 작업실 refresh the same sign-in together", () => {
    const server = gateway()
    server.state.live.add("jbr_together")
    const credential = Credential.OAuth.make({
      type: "oauth",
      methodID,
      access: "jba_0",
      refresh: "jbr_together",
      expires: 0,
      metadata: { server: "http://gateway.test", accountID: "acct_1", email: "test@jabisu.kr" },
    })
    return Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      // One copy of the plugin per open 작업실, each with its own method object.
      const copies = Array.from({ length: 3 }, () => JabisuAccount.oauth(http, "http://gateway.test"))
      const refreshed = yield* Effect.all(
        copies.map((copy) => copy.refresh(credential)),
        { concurrency: "unbounded" },
      )
      expect(server.state.refreshes).toBe(1)
      expect(server.state.revoked).toBe(false)
      expect(new Set(refreshed.map((value) => value.refresh))).toEqual(new Set(["jbr_1"]))
    }).pipe(inProcess(server))
  })

  it.effect("asks to connect again when the refresh token is refused, keeping the credential", () => {
    const server = gateway()
    return withEnv(URL_ENV, () =>
      Effect.gen(function* () {
        const credential = yield* connected(0, "jbr_refused")
        yield* addPlugin().pipe(inProcess(server))
        yield* drain
        const integrations = yield* Integration.Service
        expect((yield* integrations.get(integrationID))?.connections[0]?.status).toEqual({
          status: "needs_auth",
          message: JabisuAccount.SIGNED_OUT,
        })
        expect((yield* (yield* Credential.Service).get(credential.id))?.value).toMatchObject({ refresh: "jbr_refused" })
        expect(yield* listed()).toEqual([])
      }),
    )
  })

  it.effect(
    "asks to connect again when the person disconnects the app on the web, from the next refused answer",
    () => {
      const server = gateway()
      return withEnv(URL_ENV, () =>
        Effect.gen(function* () {
          yield* connected()
          yield* addPlugin().pipe(inProcess(server))
          yield* drain
          const integrations = yield* Integration.Service
          const status = () => integrations.get(integrationID).pipe(Effect.map((item) => item?.connections[0]?.status))
          expect(yield* status()).toBeUndefined()

          // 「내 계정」 › 끊기: the access token is refused at once, before it would expire.
          server.state.revoked = true
          yield* TestClock.adjust("30 seconds")
          const body = { error: { type: "jabisu_signed_out", message: "자비수 계정 연결이 끊겼어요." } }
          const answer = yield* respond("primary", Response.json(body, { status: 401 }))
          expect(yield* Effect.promise(() => answer.response.json())).toEqual(body)
          yield* drain
          expect(yield* status()).toEqual({ status: "needs_auth", message: JabisuAccount.SIGNED_OUT })
        }).pipe(inProcess(server)),
      )
    },
  )

  it.effect("follows the plan from free to paid and back without signing in again", () => {
    const server = gateway()
    return withEnv(URL_ENV, () =>
      Effect.gen(function* () {
        yield* connected()
        yield* addPlugin().pipe(inProcess(server))
        yield* drain
        expect(yield* listed()).toEqual(["jabisu-free:자비수 무료"])

        // A payment shows in the plan on the next answer.
        server.state.plan = "paid"
        const answer = yield* respond(
          "primary",
          new Response("data: [DONE]\n\n", { headers: { "x-jabisu-plan": "paid" } }),
        ).pipe(inProcess(server))
        expect(answer.response.status).toBe(200)
        yield* drain
        expect(yield* listed()).toEqual(["jabisu-basic:자비수 기본", "jabisu-careful:자비수 꼼꼼"])

        // An idle app notices the plan ending on its next check.
        server.state.plan = "free"
        yield* TestClock.adjust("3 minutes")
        yield* drain
        expect(yield* listed()).toEqual(["jabisu-free:자비수 무료"])
      }).pipe(inProcess(server)),
    )
  })

  it.effect(
    "reads the list again when 기본 is refused, at most once in 30 seconds, and leaves the refusal as sent",
    () => {
      const server = gateway()
      return withEnv(URL_ENV, () =>
        Effect.gen(function* () {
          yield* connected()
          server.state.plan = "paid"
          yield* addPlugin().pipe(inProcess(server))
          yield* drain
          expect(yield* listed()).toEqual(["jabisu-basic:자비수 기본", "jabisu-careful:자비수 꼼꼼"])
          const before = server.state.requests.filter((item) => item === "GET /v1/models").length

          server.state.plan = "free"
          const body = { error: { type: "jabisu_paid_only", message: "유료 요금제에서 쓸 수 있어요." } }
          const refused = () =>
            respond("primary", Response.json(body, { status: 403, headers: { "x-should-retry": "false" } })).pipe(
              Effect.flatMap((event) =>
                Effect.promise(async () => [event.response.status, await event.response.json()]),
              ),
            )
          yield* TestClock.adjust("30 seconds")
          expect(yield* refused()).toEqual([403, body])
          expect(yield* refused()).toEqual([403, body])
          yield* drain
          expect(server.state.requests.filter((item) => item === "GET /v1/models").length).toBe(before + 1)
          expect(yield* listed()).toEqual(["jabisu-free:자비수 무료"])
        }).pipe(inProcess(server)),
      )
    },
  )

  it.effect("sets the input limit so the engine summarizes exactly where the server asks, and nowhere else", () => {
    const server = gateway({ beta: true })
    return withEnv(URL_ENV, () =>
      Effect.gen(function* () {
        yield* connected()
        yield* addPlugin().pipe(inProcess(server))
        yield* drain
        const models = yield* Model.Service
        const beta = required(yield* models.get(providerID, Model.ID.make("jabisu-beta")))
        expect(beta.name).toBe("자비수 베타")
        expect(beta.limit).toMatchObject({ context: 500000, output: 32000 })
        expect(SessionCompaction.calculateCeiling(beta.limit, undefined)).toBe(400000)
        const free = required(yield* models.get(providerID, Model.ID.make("jabisu-free")))
        expect(free.limit).toEqual({ context: 400000, output: 32000 })
      }).pipe(inProcess(server)),
    )
  })

  it.effect(
    "leaves the input limit alone when the server's point is missing, invalid or not before the engine's own",
    () =>
      Effect.sync(() => {
        const limit = { context: 500000, output: 32000 }
        expect(JabisuAccount.inputFor(limit, undefined)).toBeUndefined()
        expect(JabisuAccount.inputFor(limit, 0)).toBeUndefined()
        expect(JabisuAccount.inputFor(limit, Number.NaN)).toBeUndefined()
        expect(JabisuAccount.inputFor(limit, 450000)).toBeUndefined()
        for (const at of [100000, 250000, 399999, 400000, 424999]) {
          const input = JabisuAccount.inputFor(limit, at)
          expect(SessionCompaction.calculateCeiling({ ...limit, input }, undefined)).toBeLessThanOrEqual(at)
          expect(SessionCompaction.calculateCeiling({ ...limit, input: (input ?? 0) + 1 }, undefined)).toBeGreaterThan(
            at,
          )
        }
      }),
  )

  it.effect("tells the server which kind of request each one is, only for its own provider", () =>
    withEnv(URL_ENV, () =>
      Effect.gen(function* () {
        const server = gateway()
        yield* addPlugin().pipe(inProcess(server))
        const hooks = yield* PluginHooks.Service
        const request = (provider: Provider.ID, kind: "primary" | "title") =>
          hooks.trigger("session", "model.request", {
            sessionID: Session.ID.make("ses_account"),
            agent: Agent.ID.make("build"),
            model: Model.Ref.make({ providerID: provider, id: Model.ID.make("jabisu-free") }),
            kind,
            headers: {},
          })
        // The conversation is named by a stand-in: the same for its every request, never its own id.
        const tag = JabisuAccount.conversationTag("ses_account")
        expect(tag).toMatch(/^[0-9a-f]{16}$/)
        expect(tag).not.toContain("ses_account")
        expect(JabisuAccount.conversationTag("ses_other")).not.toBe(tag)
        expect((yield* request(providerID, "title")).headers).toEqual({
          "X-Jabisu-Kind": "title",
          [JabisuAccount.SESSION_HEADER]: tag,
        })
        expect((yield* request(providerID, "primary")).headers).toEqual({
          "X-Jabisu-Kind": "primary",
          [JabisuAccount.SESSION_HEADER]: tag,
        })
        expect((yield* request(Provider.ID.openai, "primary")).headers).toEqual({})
      }),
    ),
  )
})

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("Expected value")
  return value
}
