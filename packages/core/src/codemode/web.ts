export * as CodeModeWeb from "./web.js"

import { Extension } from "@opencode/codemode"
import { Effect } from "effect"

const TIMEOUT_MS = 30_000
export const MAX_REDIRECTS = 20
const redirectStatuses = new Set([301, 302, 303, 307, 308])

export type Init = {
  readonly method?: string
  readonly headers?: Record<string, string> | Array<[string, string]>
  readonly body?: string | Uint8Array<ArrayBuffer> | URLSearchParams
}

/** The webfetch rules a request meets, so a URL denied to the webfetch tool is denied to a program too. */
export type Guard<R = never> = {
  /** Asks for the URL the program named. */
  readonly ask: (url: string, init: Init) => Effect.Effect<void, unknown, R>
  /** Fails when a rule denies the URL a redirect leads to; never asks. */
  readonly redirect: (url: string, from: string, init: Init) => Effect.Effect<void, unknown, R>
}

const fetch = <R>(guard: Guard<R>, input: string | URL, init: Init) =>
  Effect.gen(function* () {
    // Rules are matched against the URL that is requested, so `HTTPS://EVIL.COM` meets a rule for `https://evil.com/*`.
    const parsed = URL.parse(String(input))
    if (parsed === null) return yield* Effect.fail(new TypeError(`fetch received an invalid URL: ${String(input)}`))
    if (parsed.protocol === "file:") return yield* Effect.fail(new Error("fetch cannot be used for filesystem access."))
    // `https://user@evil.com` would slip past a rule for `https://evil.com/*`.
    if (parsed.username || parsed.password)
      return yield* Effect.fail(new TypeError("fetch cannot be used with credentials in the URL."))
    // The fragment is never sent, and would keep a rule for the exact URL from matching.
    parsed.hash = ""
    const url = parsed.href
    yield* guard.ask(url, init)

    // The time a person takes to answer is not part of the request.
    const signal = AbortSignal.timeout(TIMEOUT_MS)
    // Redirects are followed here so each new URL meets the rules before it is requested.
    const follow = (
      target: string,
      request: Init,
      redirects: number,
    ): Effect.Effect<{ response: Response; url: string; redirects: number }, unknown, R> =>
      Effect.tryPromise({
        try: () => globalThis.fetch(target, { ...request, redirect: "manual", signal }),
        catch: (error) => error,
      }).pipe(
        Effect.flatMap((response) => {
          const location = response.headers.get("location")
          if (!redirectStatuses.has(response.status) || location === null)
            return Effect.succeed({ response, url: target, redirects })
          if (redirects >= MAX_REDIRECTS)
            return Effect.fail(new Error(`Too many redirects (more than ${MAX_REDIRECTS})`))
          const next = URL.parse(location, target)
          if (next === null) return Effect.fail(new Error("fetch cannot follow a redirect to an invalid URL."))
          if (next.protocol !== "http:" && next.protocol !== "https:")
            return Effect.fail(new Error(`fetch cannot follow a redirect to ${next.protocol} URLs.`))
          if (next.username || next.password)
            return Effect.fail(new Error("fetch cannot follow a redirect with credentials in the URL."))
          next.hash = ""
          return guard
            .redirect(next.href, url, init)
            .pipe(Effect.andThen(follow(next.href, redirected(request, response.status, target, next), redirects + 1)))
        }),
      )
    const result = yield* follow(url, init, 0)
    return yield* Effect.tryPromise({ try: () => read(result), catch: (error) => error })
  })

// The request a browser sends after a redirect: 303, and 301/302 after a POST, become a GET without a body, and
// credentials are not sent to another origin.
const redirected = (request: Init, status: number, from: string, to: URL): Init => {
  const method = request.method?.toUpperCase() ?? "GET"
  const toGet = status === 303 ? method !== "HEAD" : (status === 301 || status === 302) && method === "POST"
  const headers = new Headers(request.headers)
  if (toGet)
    ["content-type", "content-length", "content-encoding", "content-language", "content-location"].forEach((name) =>
      headers.delete(name),
    )
  if (new URL(from).origin !== to.origin)
    ["authorization", "cookie", "proxy-authorization"].forEach((name) => headers.delete(name))
  return {
    method: toGet ? "GET" : request.method,
    headers: Array.from(headers),
    body: toGet ? undefined : request.body,
  }
}

const read = async (result: { response: Response; url: string; redirects: number }) => {
  const response = result.response
  const bytes = await response.bytes()
  const headers = Object.fromEntries(response.headers)
  const text = () => new TextDecoder().decode(bytes)
  return {
    url: result.url,
    status: response.status,
    statusText: response.statusText,
    ok: response.ok,
    redirected: result.redirects > 0,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
      has: (name: string) => name.toLowerCase() in headers,
      entries: () => Object.entries(headers),
    },
    text: async () => text(),
    json: async () => JSON.parse(text()) as unknown,
    bytes: async () => bytes,
  }
}

export const extension = <R>(guard: Guard<R>) =>
  Extension.make({
    name: "web",
    globals: { fetch: (input: string | URL, init: Init = {}) => fetch(guard, input, init) },
  })

/** What to show for a fetch call: its method and URL. */
export const display = (args: ReadonlyArray<unknown>) => {
  const [input, init] = args as [string | URL, Init | undefined]
  return { method: typeof init?.method === "string" ? init.method.toUpperCase() : "GET", url: String(input) }
}
