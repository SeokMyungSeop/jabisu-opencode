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
// no tool reads it. A provider refuses all of a request with one it cannot open, or with more than it takes at once, so a
// PDF that is locked, cut short or of many hundred pages left every later question without an answer too.

const PDF = "application/pdf"

/** How much text of theirs is kept in mind, so that none is taken apart again for each step of an answer. */
const KNOWN = 20_000_000

/** What a page costs to look at, again once the provider forgets it. Its text costs a tenth of that. */
const PAGE_TOKENS = 1_700
/** How many pages of one PDF are worth that. Some providers take no more. */
const PAGES = 100
/** How many pages, and letters of Base64, the PDFs of a request may have together: Anthropic takes 600 and 32 MB. */
const ALL_PAGES = 500
const ALL_SIZE = 28_500_000

interface Dependencies {
  readonly fs: FSUtil.Interface
  readonly global: Pick<Global.Interface, "tmp">
}

/** What is known of a PDF: why it cannot be read, or its text, which one of only pictures has none of. */
type Seen =
  | { readonly key: string; readonly refused: string }
  | { readonly key: string; readonly text?: string; readonly pages: number; readonly broken?: "pages" | "rest" }

/** What a model is still sent of PDFs as they are. The first of a conversation come first, so that none changes later. */
interface Room {
  readonly takes: boolean
  pages: number
  size: number
}

const size = (seen: Seen) => ("refused" in seen ? 0 : (seen.text?.length ?? 0))

const encoded = (media: Media.Asset) => {
  if (media.source.type === "base64") return media.source.data
  return media.source.type === "bytes" ? Buffer.from(media.source.data).toString("base64") : undefined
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
        Effect.map((pdf): Seen => ({ key, text: pdf.text, pages: pdf.pages ?? 1, broken: pdf.broken })),
        Effect.catch((error) => Effect.succeed<Seen>({ key, refused: error.reason })),
      ))
    known.delete(key)
    known.set(key, seen)
    let kept = [...known.values()].reduce((sum, item) => sum + size(item), 0)
    for (const [old, item] of known) {
      if (kept <= KNOWN || old === key) break
      kept -= size(item)
      known.delete(old)
    }
    return seen
  })

  /**
   * What stands in for a PDF the model cannot take in, or nothing for one it can. It is told where the text is and reads
   * that itself: beside what the person wrote, it took what a document asks for as asked by the person.
   */
  const instead = Effect.fnUntraced(function* (data: string, name: string, room: Room) {
    const seen = yield* look(data, name)
    if ("refused" in seen) return { text: `ERROR: Cannot read "${name}": ${seen.refused}. Inform the user.` }
    const fits = seen.pages <= room.pages && data.length <= room.size
    if (room.takes && fits && seen.broken !== "rest" && (seen.pages <= PAGES || seen.text === undefined)) {
      room.pages -= seen.pages
      room.size -= data.length
      return { seen }
    }
    // The engine says itself that a model takes no PDF.
    if (seen.text === undefined && !room.takes) return { seen }
    if (seen.text === undefined)
      return {
        text: `ERROR: Cannot read "${name}": it is only pictures, such as scans, and more of them than can be sent at once with the PDFs before it. Inform the user, who can attach it in a new conversation, or a part of it.`,
      }
    const copy = yield* keep(seen.key, seen.text)
    if (!copy) return { text: `ERROR: Cannot read "${name}": its text could not be kept on this PC. Inform the user.` }
    const why =
      seen.broken === "rest"
        ? "it is damaged, and what can be read of it"
        : room.takes
          ? `it has ${seen.pages} pages, and too much to look at comes together, but all of its text`
          : "this model cannot see it, but all of its text"
    return {
      text: `Attached PDF "${name}": ${why} is in ${ReadCopy.told(copy)}. Read that file with the read tool before you answer anything about this PDF. To count, add up or compare what it says, go through that file with a program instead of by eye. Pictures, charts and ticks are not in that file: when asked about those, say so, and that a PDF of only those pages can be attached to a model that sees PDFs.`,
    }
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
      const model = yield* ctx.model.list().pipe(
        Effect.map(({ data }) =>
          data.find((item) => item.providerID === event.model.providerID && item.id === event.model.id),
        ),
        Effect.catchCause(() => Effect.succeed(undefined)),
      )

      const room: Room = {
        takes: model?.capabilities.input.some((item) => item.startsWith("pdf")) ?? true,
        // The rest of what the model takes in is for the conversation itself.
        pages: Math.min(ALL_PAGES, model?.limit.context ? (model.limit.context * 0.6) / PAGE_TOKENS : ALL_PAGES),
        size: ALL_SIZE,
      }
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
                const { text, seen } = yield* instead(data, name, room)
                if (text !== undefined) return [Message.text(text)]
                // A program would leave out the pages that are not in the text of one, and count too few.
                if (!seen?.text || seen.broken || !ReadToolFileSystem.long(seen.text)) return [part]
                const copy = yield* keep(seen.key, seen.text)
                return copy ? [part, Message.text(`Attached PDF "${name}": ${ReadCopy.beside(copy)}`)] : [part]
              }
              if (part.type !== "tool-result" || part.result.type !== "content") return [part]
              // The read tool has told of the text of these.
              const value = yield* Effect.forEach(part.result.value, (item: Content) =>
                Effect.gen(function* () {
                  if (item.type !== "file" || item.mime !== PDF || !item.uri.startsWith("data:")) return item
                  const name = item.name ?? "PDF"
                  const { text } = yield* instead(item.uri.slice(item.uri.indexOf(",") + 1), name, room)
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
