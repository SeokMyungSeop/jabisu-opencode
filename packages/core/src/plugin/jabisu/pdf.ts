export * as JabisuPdf from "./pdf.js"

import { Message, type ContentPart, type Media } from "@opencode/ai"
import type { Context as PluginContext } from "@opencode/plugin/effect/plugin"
import type { SessionRequest } from "@opencode/plugin/effect/session"
import type { Content } from "@opencode/schema/tool"
import type { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { Hash } from "@opencode/util/hash"
import { Effect } from "effect"
import { ReadCopy } from "../../tool/read-copy.js"
import { ReadToolFileSystem } from "../../tool/read-filesystem.js"

// A PDF that a person drops into a conversation goes to a model that takes in PDFs with each message from then on, and
// no tool reads it. A provider refuses all of a request with one it cannot open, so a PDF that is locked or cut short
// left every later question without an answer too.

const PDF = "application/pdf"

/** How many are kept in mind, with their text, so that one is not taken apart again for each step of an answer. */
const KNOWN = 8

interface Dependencies {
  readonly fs: FSUtil.Interface
  readonly global: Pick<Global.Interface, "tmp">
}

/** What is known of a PDF: why it cannot be read, or its text, which one of only pictures has none of. */
type Seen = { readonly refused: string } | { readonly text?: string; readonly rest: boolean }

const encoded = (media: Media.Asset) => {
  if (media.source.type === "base64") return media.source.data
  return media.source.type === "bytes" ? Buffer.from(media.source.data).toString("base64") : undefined
}

/** As much of a text as the read tool shows at once, to the end of a line. */
const shown = (text: string) => {
  const bytes = Buffer.from(text)
  if (bytes.length <= ReadToolFileSystem.MAX_READ_BYTES) return text
  const end = bytes.lastIndexOf("\n", ReadToolFileSystem.MAX_READ_BYTES)
  return bytes.subarray(0, end > 0 ? end : ReadToolFileSystem.MAX_READ_BYTES).toString()
}

/** Gives a model the PDFs of a conversation in a way it can take them, and the text of a long one to count in. */
export const install = Effect.fn("JabisuPdf.install")(function* (
  ctx: Pick<PluginContext, "model" | "session">,
  deps: Dependencies,
) {
  const keep = ReadCopy.keep(deps.fs, ReadCopy.folder(deps.global))
  const known = new Map<string, Seen>()

  const look = Effect.fnUntraced(function* (data: string, name: string) {
    const key = Hash.fast(data)
    const seen =
      known.get(key) ??
      (yield* ReadToolFileSystem.pdfText(Buffer.from(data, "base64"), name).pipe(
        Effect.map((pdf): Seen => ({ text: pdf?.text, rest: pdf?.broken === "rest" })),
        Effect.catch((error) => Effect.succeed<Seen>({ refused: error.reason })),
      ))
    known.delete(key)
    known.set(key, seen)
    if (known.size > KNOWN) known.delete(known.keys().next().value!)
    return seen
  })

  /** What stands in for a PDF the model cannot take in, or nothing for one it can. */
  const instead = Effect.fnUntraced(function* (seen: Seen, name: string, sessionID: string, takes: boolean) {
    if ("refused" in seen) return `ERROR: Cannot read "${name}": ${seen.refused}. Inform the user.`
    if (seen.text === undefined || (takes && !seen.rest)) return
    const text = shown(seen.text)
    if (text === seen.text) return `The PDF "${name}" as text:\n\n${text}`
    const copy = yield* keep(sessionID, seen.text)
    return `The PDF "${name}" as text:\n\n${text}\n\n[This is only its beginning. ${copy ? `All of the text is in ${copy}: read that file from there on, and count or add up with a program that goes through it.` : "Say that the rest could not be shown."}]`
  })

  const suit = Effect.fnUntraced(
    function* (event: SessionRequest) {
      const held = (part: ContentPart) =>
        part.type === "media"
          ? part.media.mediaType === PDF
          : part.type === "tool-result" &&
            part.result.type === "content" &&
            part.result.value.some((item: Content) => item.type === "file" && item.mime === PDF)
      if (!event.messages.some((message) => message.content.some(held))) return
      // One that is not known is taken for one that sees PDFs, and the engine says itself when it does not.
      const takes = yield* ctx.model.list().pipe(
        Effect.map(({ data }) => {
          const model = data.find((item) => item.providerID === event.model.providerID && item.id === event.model.id)
          return model?.capabilities.input.some((item) => item.startsWith("pdf")) ?? true
        }),
        Effect.catchCause(() => Effect.succeed(true)),
      )

      event.messages = yield* Effect.forEach(event.messages, (message) =>
        Effect.gen(function* () {
          if (!message.content.some(held)) return message
          const content = yield* Effect.forEach(message.content, (part) =>
            Effect.gen(function* () {
              if (!held(part)) return [part]
              if (part.type === "media") {
                const data = encoded(part.media)
                if (data === undefined) return [part]
                const name = part.filename ?? "PDF"
                const seen = yield* look(data, name)
                const text = yield* instead(seen, name, event.sessionID, takes)
                if (text !== undefined) return [Message.text(text)]
                // A program would leave out the pages that are not in the text of one, and count too few.
                if ("refused" in seen || !seen.text || !ReadToolFileSystem.long(seen.text)) return [part]
                const copy = yield* keep(event.sessionID, seen.text)
                return copy ? [part, Message.text(`Attached PDF "${name}": ${ReadCopy.beside(copy)}`)] : [part]
              }
              if (part.type !== "tool-result" || part.result.type !== "content") return [part]
              // The read tool has told of the text of these.
              const value = yield* Effect.forEach(part.result.value, (item: Content) =>
                Effect.gen(function* () {
                  if (item.type !== "file" || item.mime !== PDF || !item.uri.startsWith("data:")) return item
                  const name = item.name ?? "PDF"
                  const seen = yield* look(item.uri.slice(item.uri.indexOf(",") + 1), name)
                  const text = yield* instead(seen, name, event.sessionID, takes)
                  return text === undefined ? item : ({ type: "text", text } satisfies Content)
                }),
              )
              return [{ ...part, result: { ...part.result, value } }]
            }),
          )
          return new Message({ ...message, content: content.flat() })
        }),
      )
    },
    Effect.catchCause((cause) => Effect.logWarning("failed to look at the PDFs of a conversation", { cause })),
  )

  yield* ctx.session.hook("context", suit)
  yield* ctx.session.hook("compaction", suit)
  yield* ctx.session.hook("generate", suit)
})
