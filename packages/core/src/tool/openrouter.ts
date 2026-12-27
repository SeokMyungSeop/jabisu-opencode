export * as OpenRouter from "./openrouter.js"

import { Cause, Duration, Effect, Option, Schedule, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import type { Credential } from "../credential.js"
import { Integration } from "../integration.js"

// 자비수 asks OpenRouter directly for work outside a chat, such as transcripts and suggested instructions, with the
// key of the user's OpenRouter connection.

const ENDPOINT = "https://openrouter.ai/api/v1/chat/completions"
const MODELS = "https://openrouter.ai/api/v1/models"
const IMAGES = "https://openrouter.ai/api/v1/images"
// Io Net serves some models without audio input; providers that keep request data are left out.
const PROVIDER = { ignore: ["io-net"], data_collection: "deny" }

const Completion = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({
      message: Schema.Struct({ content: Schema.NullOr(Schema.String) }),
      finish_reason: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  usage: Schema.optional(Schema.Struct({ cost: Schema.optional(Schema.Number) })),
})

// OpenRouter's own account of a refused request.
const Refusal = Schema.fromJsonString(Schema.Struct({ error: Schema.Struct({ message: Schema.String }) }))

// What the user can do about a refusal, by status.
const ADVICE: Record<number, string> = {
  401: "the OpenRouter key was refused; reconnect OpenRouter in Settings",
  402: "the OpenRouter account has no credit left; add credit at openrouter.ai",
  413: "the request is too large for the model's provider",
  429: "too many requests; try again in a few minutes",
}

/** Why OpenRouter gave no reply, with what the user can do about it. */
export class OpenRouterError extends Schema.TaggedError<OpenRouterError>()("OpenRouter.OpenRouterError", {
  message: Schema.String,
}) {}

export type Content =
  | string
  | ReadonlyArray<
      | { readonly type: "text"; readonly text: string }
      | { readonly type: "input_audio"; readonly input_audio: { readonly data: string; readonly format: string } }
    >

/** The integration whose key these requests use. */
export const ID = Integration.ID.make("openrouter")

/** The key a connection resolved to, else `OPENROUTER_API_KEY`; undefined when there is neither. */
export const keyOf = (value: Credential.Value | undefined) =>
  value?.type === "key" ? value.key : process.env.OPENROUTER_API_KEY

/** The key of the user's OpenRouter connection. */
export const key = Effect.fn("OpenRouter.key")(function* (integrations: Integration.Interface) {
  const connection = yield* integrations.connection.active(ID)
  const value = connection
    ? yield* integrations.connection.resolve(connection).pipe(Effect.orElseSucceed(() => undefined))
    : undefined
  return keyOf(value)
})

// OpenRouter's catalogue says which models cannot answer without reasoning and which efforts they take.
const Catalogue = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      reasoning: Schema.optional(
        Schema.Struct({
          mandatory: Schema.optional(Schema.Boolean),
          supported_efforts: Schema.optional(Schema.Array(Schema.String)),
        }),
      ),
    }),
  ),
})
const EFFORTS = ["minimal", "low", "medium", "high"]

export type Reasoning = { readonly enabled: false } | { readonly effort: string }

/**
 * What to ask of a model's reasoning: none, or the least effort when OpenRouter's catalogue says it cannot be turned
 * off. Without the catalogue, reasoning is turned off, and a model that needs it says so in its refusal.
 */
export const reasoning = Effect.fn("OpenRouter.reasoning")(function* (http: HttpClient.HttpClient, model: string) {
  const catalogue = yield* HttpClientRequest.get(MODELS).pipe(
    http.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(Catalogue)),
    Effect.timeout("30 seconds"),
    Effect.option,
  )
  const info = Option.getOrUndefined(catalogue)?.data.find((entry) => entry.id === model)?.reasoning
  if (!info?.mandatory) return { enabled: false } satisfies Reasoning
  return { effort: EFFORTS.find((effort) => info.supported_efforts?.includes(effort)) ?? "low" } satisfies Reasoning
})

/**
 * Sends one request; a refusal fails with what OpenRouter said and what the user can do about it. Its words may reach a
 * model and the conversation, so the key is never in them: a broken copy of one, which the HTTP client would quote, is
 * refused here.
 */
const post = Effect.fnUntraced(function* (
  client: HttpClient.HttpClient,
  input: { readonly url: string; readonly key: string; readonly body: string },
) {
  const key = input.key.trim()
  if (!/^[\x21-\x7e]+$/.test(key))
    return yield* new OpenRouterError({
      message:
        "the saved OpenRouter key is a broken copy: it holds a space, a line break or a letter no key has; connect OpenRouter again in Settings",
    })
  const hide = (text: string) => text.replaceAll(key, "[key]")
  const response = yield* HttpClientRequest.post(input.url).pipe(
    HttpClientRequest.setHeaders({ authorization: `Bearer ${key}`, "x-title": "Jabisu" }),
    HttpClientRequest.bodyText(input.body, "application/json"),
    client.execute,
    Effect.mapError(
      (error) =>
        new OpenRouterError({
          message: `the connection to OpenRouter failed (${hide(error.cause instanceof Error ? error.cause.message : error.message)}); check the internet connection and try again`,
        }),
    ),
  )
  if (response.status >= 400) {
    const text = yield* response.text.pipe(Effect.orElseSucceed(() => ""))
    const said = Option.match(Schema.decodeUnknownOption(Refusal)(text), {
      onNone: () => text.replace(/\s+/g, " ").trim().slice(0, 200),
      onSome: (refusal) => refusal.error.message,
    })
    const advice =
      ADVICE[response.status] ??
      (response.status >= 500 ? "OpenRouter or the model's provider had a problem; try again later" : undefined)
    return yield* new OpenRouterError({
      message: [`OpenRouter answered HTTP ${response.status}${said ? ` "${hide(said)}"` : ""}`, advice]
        .filter(Boolean)
        .join("; "),
    })
  }
  return response
})

/** One reply from a model, with reasoning turned off unless asked for, and what OpenRouter charged for it. */
export const complete = Effect.fn("OpenRouter.complete")(function* (
  http: HttpClient.HttpClient,
  input: {
    readonly key: string
    readonly model: string
    readonly content: Content
    readonly timeout: Duration.Input
    readonly reasoning?: Reasoning
  },
) {
  const body = JSON.stringify({
    model: input.model,
    provider: PROVIDER,
    reasoning: input.reasoning ?? { enabled: false },
    usage: { include: true },
    messages: [{ role: "user", content: input.content }],
  })
  // A dropped connection, a rate limit or a provider outage is often over a few seconds later.
  const client = http.pipe(
    HttpClient.retryTransient({
      retryOn: "errors-and-responses",
      times: 3,
      schedule: Schedule.exponential("2 seconds").pipe(Schedule.jittered),
    }),
  )
  const completion = yield* Effect.gen(function* () {
    const response = yield* post(client, { url: ENDPOINT, key: input.key, body })
    return yield* HttpClientResponse.schemaBodyJson(Completion)(response).pipe(
      Effect.mapError(() => new OpenRouterError({ message: "OpenRouter's reply could not be read" })),
    )
  }).pipe(
    Effect.timeout(input.timeout),
    // A request that hangs is usually answered at once when sent again.
    Effect.retry({ times: 1, while: Cause.isTimeoutError }),
    Effect.mapError((error) =>
      Cause.isTimeoutError(error)
        ? new OpenRouterError({ message: "OpenRouter did not answer, even when asked twice; try again later" })
        : error,
    ),
  )
  const choice = completion.choices[0]
  return {
    text: choice?.message.content ?? "",
    cost: completion.usage?.cost,
    // Why the model stopped when it did not finish, such as `length` or a provider's `content_filter`.
    stopped: choice?.finish_reason && choice.finish_reason !== "stop" ? choice.finish_reason : undefined,
  }
})

const Pictures = Schema.Struct({
  data: Schema.Array(Schema.Struct({ b64_json: Schema.String, media_type: Schema.optional(Schema.String) })),
  usage: Schema.optional(Schema.Struct({ cost: Schema.optional(Schema.Number) })),
})

/**
 * One picture from an image model, as the bytes the provider made: they carry its marks that an AI drew them. Only a
 * finished picture is charged, so a request is sent once and never again on its own.
 */
export const picture = Effect.fn("OpenRouter.picture")(function* (
  http: HttpClient.HttpClient,
  input: {
    readonly key: string
    readonly model: string
    readonly prompt: string
    readonly aspect: string
    readonly quality: string
    readonly timeout: Duration.Input
  },
) {
  const body = JSON.stringify({
    model: input.model,
    prompt: input.prompt,
    aspect_ratio: input.aspect,
    quality: input.quality,
    output_format: "png",
    n: 1,
  })
  const pictures = yield* post(http, { url: IMAGES, key: input.key, body }).pipe(
    Effect.flatMap((response) =>
      HttpClientResponse.schemaBodyJson(Pictures)(response).pipe(
        Effect.mapError(() => new OpenRouterError({ message: "OpenRouter's reply could not be read" })),
      ),
    ),
    Effect.timeout(input.timeout),
    Effect.mapError((error) =>
      Cause.isTimeoutError(error)
        ? new OpenRouterError({ message: "OpenRouter did not answer in time; try again later" })
        : error,
    ),
  )
  const made = pictures.data[0]
  if (!made) return yield* new OpenRouterError({ message: "OpenRouter made no picture; describe it another way" })
  return {
    bytes: new Uint8Array(Buffer.from(made.b64_json, "base64")),
    type: made.media_type ?? "image/png",
    cost: pictures.usage?.cost,
  }
})
