export * as JabisuAccount from "./account.js"

import { createHash } from "node:crypto"
import { Clock, Duration, Effect, FiberHandle, Option, Schema, Scope, Semaphore, Stream } from "effect"
import type { IntegrationOAuthMethodRegistration } from "@opencode/plugin/effect/integration"
import type { Form } from "@opencode/schema/form"
import { JabisuSyncRpc } from "@opencode/schema/jabisu-sync"
import { define } from "@opencode/plugin/effect/plugin"
import type { SessionHttpResponse } from "@opencode/plugin/effect/session"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { App } from "../../app.js"
import { Bus } from "../../bus.js"
import { Credential } from "../../credential.js"
import { Integration } from "../../integration.js"
import { IntegrationConnection } from "../../integration/connection.js"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Session } from "../../session.js"
import { SessionCompaction } from "../../session/compaction.js"
import { SessionTransfer } from "../../session/transfer.js"
import { JabisuDeviceName } from "./device-name.js"
import { JabisuReceive } from "./receive.js"
import { JabisuSync } from "./sync.js"
import { JabisuSyncSettings } from "./sync-settings.js"

// 자비수 계정: the person signs in to 명상's relay server (gateway) the way the ChatGPT and OpenCode Console sign-ins
// work (OAuth device flow, RFC 8628), and the server decides which models the account may use. A free account sees
// 자비수 무료; once paid on the web it sees 자비수 기본·꼼꼼 without signing in again, so the list is read from the
// server rather than fixed here, and read again whenever the plan may have changed.

export const ID = "jabisu-account"
export const NAME = "자비수 계정"
/** The public 자비수 account server (명상, 2026-12-09: from the build that shows 대화 연동). */
export const DEFAULT_SERVER = "https://account.sejong-nexus.ai.kr"
/** Names another server instead, such as a test server; one that is not HTTP(S) leaves 자비수 계정 out. */
export const ENV = "JABISU_ACCOUNT_URL"
export const SIGNED_OUT = "자비수 계정을 다시 연결해 주세요"
/** The plan the server reports on every signed-in answer; a change means the model list changed. */
export const PLAN_HEADER = "x-jabisu-plan"
/** Which conversation a request belongs to, as {@link conversationTag} gives it. */
export const SESSION_HEADER = "X-Jabisu-Session"
const methodID = Integration.MethodID.make("device")
// A plan changed on the web reaches an idle app within this long.
const RECHECK = Duration.minutes(3)
// A rejection is explained from at most one model-list check this often, however many requests failed.
const RECHECK_REJECTED = Duration.seconds(30)
const FETCH_TIMEOUT = Duration.seconds(15)
const CONTEXT = 400_000
const OUTPUT = 32_000

const Device = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
  verification_uri_complete: Schema.String,
  expires_in: Schema.Number,
  interval: Schema.Number,
})
const Token = Schema.Struct({ access_token: Schema.String, refresh_token: Schema.String, expires_in: Schema.Number })
const Pending = Schema.Struct({ error: Schema.String })
const DeviceToken = Schema.Union([Token, Pending])
const InvalidGrant = Schema.Struct({ error: Schema.Literal("invalid_grant") })
const User = Schema.Struct({
  id: Schema.String,
  email: Schema.String,
  name: Schema.optional(Schema.NullOr(Schema.String)),
})
const Listing = Schema.Struct({
  id: Schema.String,
  name: Schema.optional(Schema.String),
  context_length: Schema.optional(Schema.Number),
  max_output_tokens: Schema.optional(Schema.Number),
  /** Tokens at which the server wants the conversation summarized, below the model's window. */
  compact_at: Schema.optional(Schema.Number),
})
const Models = Schema.Struct({ data: Schema.Array(Listing) })

export type Listing = typeof Listing.Type
/** What the server says the account may use now. */
type Listed = { readonly models: readonly Listing[] | undefined; readonly plan: string | undefined }
const NONE: Listed = { models: undefined, plan: undefined }

/** The connection's sign-in ended on the server (refresh token used up, revoked or expired): only a new sign-in helps. */
export class SignedOutError extends Schema.TaggedError<SignedOutError>()("JabisuAccount.SignedOut", {}) {
  override get message() {
    return `${SIGNED_OUT}.`
  }
}

// Words for the device sign-in's endings, shown where the connect dialog reports a failed attempt.
const ENDED: Record<string, string> = {
  access_denied: "브라우저에서 연결을 취소했어요. 다시 연결해 주세요.",
  expired_token: "연결 시간이 지났어요. 다시 연결해 주세요.",
  invalid_grant: "연결 코드가 더는 쓸 수 없어요. 다시 연결해 주세요.",
}

/** A stand-in for a conversation's id: the same for every request of the conversation, and not the id itself. */
export function conversationTag(sessionID: string) {
  return createHash("sha256").update(`jabisu-session:${sessionID}`).digest("hex").slice(0, 16)
}

/**
 * The input limit that makes the engine summarize a conversation once it reaches `compactAt` tokens, found with the
 * engine's own rule (so a change to that rule carries over), or undefined when the window alone already summarizes no
 * later than that. The largest such limit is used, so the summary never comes later than the server asked.
 */
export function inputFor(limit: { readonly context: number; readonly output: number }, compactAt: number | undefined) {
  if (compactAt === undefined || !Number.isFinite(compactAt) || compactAt <= 0) return undefined
  const at = (input: number) => SessionCompaction.calculateCeiling({ ...limit, input }, undefined)
  if (at(limit.context) <= compactAt) return undefined
  let low = 1
  let high = limit.context
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (at(middle) <= compactAt) low = middle
    else high = middle - 1
  }
  return low
}

/**
 * The server's base URL without a trailing slash: the one the environment names, else the public one; undefined when
 * the environment names one that is not HTTP(S), which is a mistake to show rather than to replace.
 */
export function server(env: NodeJS.ProcessEnv = process.env) {
  const input = env[ENV]?.trim()
  if (!input) return DEFAULT_SERVER
  try {
    const url = new URL(input)
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`
  } catch {
    return undefined
  }
}

/** What the connect method asks first, and what it does with the answers once the account is connected. */
export type Questions = {
  readonly form: ReturnType<typeof JabisuSync.form>
  /** What the server shows for this PC on its approval page and in 「내 계정」, from the answers and what is known. */
  readonly name: (answer: Form.Answer | undefined) => Effect.Effect<string>
  readonly connected: (answer: Form.Answer, account: JabisuSync.Connected) => Effect.Effect<void>
}

// Each refresh token works once: the server cuts a connection whose used token comes back. Refreshes therefore run
// one at a time, and a caller still holding the token that was just exchanged gets the result of that exchange. Every
// 작업실 open in the engine runs its own copy of this plugin over the same saved sign-in, so the lock and the last
// exchange belong to the engine, not to a copy: on 2026-12-14 two copies waking together sent the same token twice and
// the server signed the PC out.
const once = Semaphore.makeUnsafe(1)
const exchanged = new Map<string, Credential.OAuth>()

/** The connect method: a device sign-in on the server, and the refresh that keeps the connection alive. */
export function oauth(http: HttpClient.HttpClient, base: string, questions?: Questions) {
  return {
    integrationID: Integration.ID.make(ID),
    method: {
      id: methodID,
      type: "oauth",
      label: "자비수 계정으로 로그인",
      ...(questions?.form ? { form: questions.form } : {}),
    },
    authorize: (answer) =>
      Effect.gen(function* () {
        const name = questions
          ? yield* questions.name(answer)
          : JabisuDeviceName.make({ host: JabisuDeviceName.host() })
        const device = yield* post(http, `${base}/auth/device/code`, { device_name: name }, Device)
        const url = yield* Effect.try({
          try: () => {
            const url = new URL(device.verification_uri_complete, `${base}/`)
            if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error("expected HTTP(S)")
            return url
          },
          catch: (cause) =>
            new Error(
              `자비수 계정 연결 주소가 올바르지 않아요: ${cause instanceof Error ? cause.message : String(cause)}`,
            ),
        })
        return {
          mode: "auto" as const,
          url: url.href,
          instructions: `브라우저에 나온 코드가 ${device.user_code}인지 확인하고 「연결하기」를 눌러 주세요.`,
          callback: poll(http, base, device.device_code, Duration.seconds(device.interval)).pipe(
            Effect.tap((credential) => {
              const account = connected(credential, base)
              return questions && account ? questions.connected(answer ?? {}, account) : Effect.void
            }),
          ),
        }
      }),
    refresh: (credential) =>
      once.withPermit(
        Effect.gen(function* () {
          const done = exchanged.get(credential.refresh)
          if (done) return done
          const response = yield* send(http, `${serverOf(credential, base)}/auth/device/token`, {
            grant_type: "refresh_token",
            refresh_token: credential.refresh,
          })
          if (response.status === 400) {
            const body = yield* HttpClientResponse.schemaBodyJson(InvalidGrant)(response).pipe(Effect.option)
            if (Option.isSome(body)) return yield* new SignedOutError()
          }
          const token = yield* HttpClientResponse.filterStatusOk(response).pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(Token)),
          )
          const next = Credential.OAuth.make({
            ...credential,
            access: token.access_token,
            refresh: token.refresh_token,
            expires: (yield* Clock.currentTimeMillis) + token.expires_in * 1000,
          })
          exchanged.clear()
          exchanged.set(credential.refresh, next)
          return next
        }),
      ),
    label: (credential) => (typeof credential.metadata?.email === "string" ? credential.metadata.email : undefined),
  } satisfies IntegrationOAuthMethodRegistration
}

type Connection = Parameters<typeof IntegrationConnection.key>[0]
type Snapshot<C extends Connection = Connection> = {
  readonly connection: C | undefined
  readonly models: readonly Listing[] | undefined
  readonly plan: string | undefined
}

export const Plugin = define<
  | HttpClient.HttpClient
  | Bus.Service
  | Session.Service
  | SessionTransfer.Service
  | FSUtil.Service
  | Global.Service
  | Scope.Scope
>({
  id: "jabisu.account",
  effect: Effect.fn(function* (ctx) {
    if (ctx.app.channel !== "jabisu") return
    const base = server()
    if (!base) return
    const bus = yield* Bus.Service
    const sessions = yield* Session.Service
    const transfer = yield* SessionTransfer.Service
    const fs = yield* FSUtil.Service
    const { home } = yield* Global.Service
    const client = yield* HttpClient.HttpClient
    const http = HttpClient.mapRequest(client, HttpClientRequest.setHeader("User-Agent", App.useragent(ctx.app)))
    const scope = yield* Scope.Scope
    const loading = Semaphore.makeUnsafe(1)
    type Active = NonNullable<Effect.Success<ReturnType<typeof ctx.integration.connection.active>>>
    type State = Snapshot<Active>
    let snapshot: State = { connection: undefined, models: undefined, plan: undefined }
    // When the last model-list load started, so a burst of rejected answers shares one check.
    let checked = Number.NEGATIVE_INFINITY

    // The PC kind is asked once per PC; the answer is kept with this plugin's data, not with the account.
    const known = yield* JabisuSync.pc(ctx.storage)
    const questions: Questions = {
      form: JabisuSync.form(known?.kind),
      name: (answer) =>
        JabisuSync.pc(ctx.storage).pipe(
          Effect.map((pc) => pc?.kind),
          Effect.orElseSucceed(() => undefined),
          Effect.map((kind) =>
            JabisuDeviceName.make({ kind: JabisuDeviceName.chosen(answer) ?? kind, host: JabisuDeviceName.host() }),
          ),
        ),
      connected: (answer, account) =>
        JabisuSync.remember({ http, storage: ctx.storage }, answer, account).pipe(
          Effect.catchCause((cause) => Effect.logWarning("failed to record the 자비수 account's answers", { cause })),
          Effect.andThen(
            JabisuDeviceName.keep({ http, storage: ctx.storage }, account).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("failed to name this PC on the 자비수 account", { cause }),
              ),
            ),
          ),
        ),
    }
    yield* ctx.integration.transform((editor) => {
      editor.update(ID, (integration) => {
        integration.name = NAME
      })
      editor.method.update(oauth(http, base, questions))
    })

    const load = Effect.fn("JabisuAccount.load")(function* () {
      checked = yield* Clock.currentTimeMillis
      const connection = yield* ctx.integration.connection.active(ID)
      if (!connection) return { connection, models: undefined, plan: undefined } satisfies State
      const status = (status: IntegrationConnection.Status | undefined) =>
        ctx.integration.connection.status({ integrationID: ID, connection, status })
      return yield* ctx.integration.connection.resolve(connection).pipe(
        Effect.flatMap(
          (credential): Effect.Effect<Listed, unknown> =>
            credential?.type === "oauth"
              ? models(http, serverOf(credential, base), credential.access)
              : Effect.succeed(NONE),
        ),
        Effect.tap(() => status(undefined)),
        Effect.map((listed): State => ({ connection, ...listed })),
        Effect.catch((cause) =>
          Effect.gen(function* () {
            if (signedOut(cause)) yield* status({ status: "needs_auth", message: SIGNED_OUT })
            yield* Effect.logWarning("failed to load the 자비수 account's models", { cause })
            // A server that is briefly away keeps the list the connection had; a different connection starts empty.
            return (
              IntegrationConnection.key(connection) === IntegrationConnection.key(snapshot.connection)
                ? { ...snapshot, connection }
                : { connection, models: undefined, plan: undefined }
            ) satisfies State
          }),
        ),
      )
    })

    // Read before the catalog is built, so a connected app starts with its models.
    snapshot = yield* load()

    yield* ctx.provider.transform((providers) => {
      providers.update(ID, (provider) => {
        provider.name = NAME
        provider.integrationID = Integration.ID.make(ID)
        provider.activation = "auto"
        provider.package = "@opencode/ai/providers/openai-compatible"
        provider.settings = { baseURL: `${base}/v1`, provider: ID }
      })
      for (const listed of snapshot.models ?? [])
        providers.models.update(ID, listed.id, (model) => {
          model.name = listed.name ?? listed.id
          model.capabilities = { tools: true, input: ["text"], output: ["text"] }
          const limit = { context: listed.context_length ?? CONTEXT, output: listed.max_output_tokens ?? OUTPUT }
          const input = inputFor(limit, listed.compact_at)
          model.limit = input === undefined ? limit : { ...limit, input }
        })
    })

    // The server counts only the person's own questions, which it tells from the engine's request kind. It also chooses
    // how hard the model thinks once per question and keeps that for the question's tool steps, which it tells apart by
    // a stand-in for the conversation: a digest, so the server never learns the conversation's own id.
    yield* ctx.session.hook(
      "model.request",
      (event) =>
        Effect.sync(() => {
          event.headers["X-Jabisu-Kind"] = event.kind
          event.headers[SESSION_HEADER] = conversationTag(event.sessionID)
        }),
      { providerID: ID },
    )

    const apply = Effect.fn("JabisuAccount.apply")(function* (next: State) {
      snapshot = next
      yield* ctx.provider.reload()
    })
    const refresh = () => loading.withPermit(load().pipe(Effect.flatMap(apply)))
    // `plan` is the one an answer reported: answers that arrive together share the first check it causes.
    const check = (maxAge = Duration.zero, plan?: string): Effect.Effect<void> =>
      loading.withPermit(
        Effect.gen(function* () {
          if (plan !== undefined && plan === snapshot.plan) return
          if ((yield* Clock.currentTimeMillis) - checked < Duration.toMillis(maxAge)) return
          const next = yield* load()
          if (fingerprint(next) !== fingerprint(snapshot)) yield* apply(next)
        }),
      )

    // A payment or its end shows in the plan the server sends with every answer, and a refused 기본·꼼꼼 or a cut
    // connection in the status; either way the list is read again in the background, not in the answer's way.
    yield* ctx.session.hook(
      "http.response",
      (event: SessionHttpResponse) =>
        Effect.gen(function* () {
          const plan = event.response.headers.get(PLAN_HEADER)
          const changed = plan !== null && plan !== snapshot.plan
          const rejected = event.response.status === 401 || event.response.status === 403
          if (!changed && !rejected) return
          yield* (changed ? check(Duration.zero, plan) : check(RECHECK_REJECTED)).pipe(
            Effect.forkIn(scope, { startImmediately: true }),
          )
        }),
      { providerID: ID },
    )

    // Only while connected: a signed-out app runs no timer.
    const polling = yield* FiberHandle.make<void, never>()
    const poll = Effect.fnUntraced(function* () {
      if (!snapshot.connection) return yield* FiberHandle.clear(polling)
      yield* FiberHandle.run(polling, Effect.sleep(RECHECK).pipe(Effect.andThen(check()), Effect.forever), {
        onlyIfMissing: true,
      })
    })
    // 대화 연동: the conversations of this folder that may be kept go to the account after every turn.
    const account = ctx.integration.connection.active(ID).pipe(
      Effect.flatMap((connection) =>
        connection ? ctx.integration.connection.resolve(connection) : Effect.succeed(undefined),
      ),
      Effect.map((credential) => (credential?.type === "oauth" ? connected(credential, base) : undefined)),
      Effect.orElseSucceed(() => undefined),
    )
    // This PC's name on the account: checked when the app starts (a renamed computer, a connection from before 1.6.1),
    // when the connection changes, and when the PC kind changes. Nothing waits for it.
    const rename = account.pipe(
      Effect.flatMap((connected) =>
        connected ? JabisuDeviceName.keep({ http, storage: ctx.storage }, connected) : Effect.void,
      ),
      Effect.catchCause((cause) => Effect.logWarning("failed to name this PC on the 자비수 account", { cause })),
      Effect.forkIn(scope, { startImmediately: true }),
      Effect.asVoid,
    )
    const shared = { http, storage: ctx.storage, sessions, account, home }
    const sync = yield* JabisuSync.start({
      ...shared,
      bus,
      location: ctx.location,
      receive: JabisuReceive.receive({ ...shared, transfer, fs }),
    })

    // A look at this PC's conversations can take long the first time after agreeing (every conversation already here),
    // so nothing waits for it.
    const catchUp = sync.catchUp().pipe(Effect.forkIn(scope, { startImmediately: true }), Effect.asVoid)

    // 「설정 › 계정」 asks this PC's state and passes the person's choices; the page reaches the default folder's instance.
    const settings: JabisuSyncSettings.Dependencies = { ...shared, catchUp }
    const reason = (error: unknown) =>
      error instanceof JabisuSyncSettings.SettingsError ? error.reason : "대화 연동 설정을 바꾸지 못했어요."
    yield* ctx.rpc
      .register(JabisuSyncRpc.Definition, {
        status: (_input, call) =>
          JabisuSyncSettings.status(settings).pipe(
            Effect.mapError((error) => call.error("refused", reason(error), {})),
          ),
        who: (_input, call) =>
          JabisuSyncSettings.who(settings).pipe(Effect.mapError((error) => call.error("refused", reason(error), {}))),
        marks: (_input, call) =>
          JabisuSyncSettings.marks(settings).pipe(Effect.mapError((error) => call.error("refused", reason(error), {}))),
        choose: (input, call) =>
          JabisuSyncSettings.choose(settings, input).pipe(
            Effect.mapError((error) => call.error("refused", reason(error), {})),
          ),
        turn: (input, call) =>
          JabisuSyncSettings.turn(settings, input.on).pipe(
            Effect.mapError((error) => call.error("refused", reason(error), {})),
          ),
        look: (input, call) =>
          JabisuSyncSettings.look(settings, input.sessions).pipe(
            Effect.mapError((error) => call.error("refused", reason(error), {})),
          ),
        move: (input, call) =>
          JabisuSyncSettings.move(settings, input).pipe(
            Effect.mapError((error) => call.error("refused", reason(error), {})),
          ),
        kind: (input, call) =>
          JabisuSyncSettings.kind(settings, input.kind).pipe(
            Effect.tap(() => rename),
            Effect.mapError((error) => call.error("refused", reason(error), {})),
          ),
      })
      .pipe(Effect.catchCause((cause) => Effect.logWarning("the 「설정 › 계정」 page cannot reach this PC", { cause })))

    yield* bus.subscribe(Credential.Event.Switched).pipe(
      Stream.filter((event) => event.data.integrationID === Integration.ID.make(ID)),
      Stream.runForEach(() => refresh().pipe(Effect.andThen(poll()), Effect.andThen(catchUp), Effect.andThen(rename))),
      Effect.forkScoped({ startImmediately: true }),
    )
    yield* poll()
    yield* catchUp
    yield* rename
  }),
})

/** The models the account may use now and its plan, as the server lists them. */
function models(http: HttpClient.HttpClient, base: string, token: string): Effect.Effect<Listed, unknown> {
  return HttpClient.withScope(http)
    .execute(
      HttpClientRequest.get(`${base}/v1/models`).pipe(
        HttpClientRequest.acceptJson,
        HttpClientRequest.bearerToken(token),
      ),
    )
    .pipe(
      Effect.flatMap((response) =>
        Effect.gen(function* () {
          if (response.status === 401) return yield* new SignedOutError()
          const listed = yield* HttpClientResponse.filterStatusOk(response).pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(Models)),
          )
          return { models: listed.data, plan: response.headers[PLAN_HEADER] } satisfies Listed
        }),
      ),
      Effect.scoped,
      Effect.timeoutOrElse({
        duration: FETCH_TIMEOUT,
        orElse: () => Effect.fail(new Error("자비수 계정 서버가 답하지 않아요")),
      }),
    )
}

function poll(http: HttpClient.HttpClient, base: string, deviceCode: string, interval: Duration.Duration) {
  const loop = (wait: Duration.Duration): Effect.Effect<Credential.OAuth, unknown> =>
    Effect.gen(function* () {
      yield* Effect.sleep(wait)
      const result = yield* post(
        http,
        `${base}/auth/device/token`,
        { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: deviceCode },
        DeviceToken,
        false,
      )
      if ("access_token" in result) return yield* credential(http, base, result)
      if (result.error === "authorization_pending") return yield* loop(wait)
      if (result.error === "slow_down") return yield* loop(Duration.sum(wait, Duration.seconds(5)))
      return yield* Effect.fail(new Error(ENDED[result.error] ?? `자비수 계정 연결에 실패했어요 (${result.error}).`))
    })
  return loop(interval)
}

function credential(http: HttpClient.HttpClient, base: string, token: typeof Token.Type) {
  return Effect.gen(function* () {
    const user = yield* HttpClient.filterStatusOk(http)
      .execute(
        HttpClientRequest.get(`${base}/api/user`).pipe(
          HttpClientRequest.acceptJson,
          HttpClientRequest.bearerToken(token.access_token),
        ),
      )
      .pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(User)))
    return Credential.OAuth.make({
      type: "oauth" as const,
      methodID,
      access: token.access_token,
      refresh: token.refresh_token,
      expires: (yield* Clock.currentTimeMillis) + token.expires_in * 1000,
      metadata: { server: base, accountID: user.id, email: user.email, ...(user.name ? { name: user.name } : {}) },
    })
  })
}

/** The account a credential belongs to, with its token, or undefined for a credential without an account. */
function connected(credential: Credential.Value, fallback: string): JabisuSync.Connected | undefined {
  if (credential.type !== "oauth") return undefined
  const accountID = credential.metadata?.accountID
  if (typeof accountID !== "string" || !accountID) return undefined
  const email = credential.metadata?.email
  return {
    server: serverOf(credential, fallback),
    accountID,
    access: credential.access,
    ...(typeof email === "string" && email ? { email } : {}),
  }
}

/** The server a credential signed in to; one saved before the server moved keeps working with the current one. */
function serverOf(credential: Credential.Value, fallback: string) {
  return typeof credential.metadata?.server === "string" ? credential.metadata.server : fallback
}

function signedOut(cause: unknown) {
  return (
    cause instanceof SignedOutError ||
    (cause instanceof Integration.AuthorizationError && cause.cause instanceof SignedOutError)
  )
}

function fingerprint(value: Snapshot) {
  return JSON.stringify([IntegrationConnection.key(value.connection), value.plan, value.models])
}

function post<S extends Schema.Top>(
  http: HttpClient.HttpClient,
  url: string,
  body: Record<string, string>,
  schema: S,
  statusOk = true,
) {
  return send(http, url, body).pipe(
    Effect.flatMap((response) => (statusOk ? HttpClientResponse.filterStatusOk(response) : Effect.succeed(response))),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
  )
}

function send(http: HttpClient.HttpClient, url: string, body: Record<string, string>) {
  return HttpClientRequest.post(url).pipe(
    HttpClientRequest.acceptJson,
    HttpClientRequest.schemaBodyJson(Schema.Record(Schema.String, Schema.String))(body),
    Effect.flatMap((request) => http.execute(request)),
    // A refresh holds the engine-wide lock, so a server that never answers must not hold every 작업실 with it.
    Effect.timeoutOrElse({
      duration: FETCH_TIMEOUT,
      orElse: () => Effect.fail(new Error("자비수 계정 서버가 답하지 않아요")),
    }),
  )
}
