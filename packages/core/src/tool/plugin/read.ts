export * as ReadTool from "./read.js"

import type { Context } from "@opencode/plugin/effect/plugin"
import { basename, dirname, join } from "path"
import { ToolFailure } from "@opencode/ai"
import { Effect, Schema } from "effect"
import { HttpClient } from "effect/http"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { AppProcess } from "@opencode/util/process"
import { Location } from "../../location.js"
import { FileAccess } from "../../file-access.js"
import { Integration } from "../../integration.js"
import { Model } from "../../model.js"
import { Session } from "../../session.js"
import { SessionInstructions } from "../../session/instructions.js"
import { AbsolutePath } from "../../schema.js"
import { ReadCopy } from "../read-copy.js"
import { ReadToolFileSystem } from "../read-filesystem.js"
import { Transcribe } from "../transcribe.js"
import { Environment } from "../../environment/index.js"

export const name = "read"
const FILENAME = "AGENTS.md"
const LocationInput = Schema.Struct({
  path: Schema.String.annotate({ description: "File or directory to read" }),
  offset: ReadToolFileSystem.PageInput.fields.offset.annotate({
    description: "The line or directory entry to start reading from (1-based)",
  }),
  limit: ReadToolFileSystem.PageInput.fields.limit.annotate({
    description: "The maximum number of lines or directory entries to read (defaults to and capped at 2000)",
  }),
})
export const Input = LocationInput
const Output = Schema.Union([ReadToolFileSystem.FileContent, ReadToolFileSystem.TextPage, ReadToolFileSystem.ListPage])

export const Plugin = {
  id: "opencode.tool.read",
  effect: Effect.fn("ReadTool.Plugin")(function* (ctx: Context) {
    const reader = yield* ReadToolFileSystem.Service
    const access = yield* FileAccess.Service
    const sessionInstructions = yield* SessionInstructions.Service
    const fs = yield* FSUtil.Service
    const location = yield* Location.Service
    const sessions = yield* Session.Service
    const models = yield* Model.Service
    const global = yield* Global.Service
    const transcribeDeps: Transcribe.Dependencies = {
      fs,
      global,
      http: yield* HttpClient.HttpClient,
      integrations: yield* Integration.Service,
      process: yield* AppProcess.Service,
    }

    const keep = ctx.app.channel === "jabisu" ? ReadCopy.keep(fs, ReadCopy.folder(global)) : undefined

    // A PDF reads as its text for a model without PDF input; an unknown model keeps the PDF itself.
    const pdfAsText = (sessionID: Parameters<typeof sessions.get>[0]) =>
      sessions.get(sessionID).pipe(
        Effect.flatMap((session) =>
          session.model ? models.get(session.model.providerID, session.model.id) : models.default(),
        ),
        Effect.map((model) => model !== undefined && !model.capabilities.input.some((item) => item.startsWith("pdf"))),
        Effect.orElseSucceed(() => false),
      )

    yield* ctx.tool
      .transform((editor) =>
        editor.add({
          name,
          options: { codemode: false },
          description: `Read the contents of a file or directory. Supports text files, images, PDFs, and documents. Images and PDFs are presented directly to the model; Word, Excel, PowerPoint (also the older .doc, .xls and .ppt) and Hangul (HWP, HWPX) documents, and PDFs for models without PDF input, are converted to text and read like text files. The text of a Word document ends with its notes, comments and headers, that of a sheet with the comments on its cells, and that of a slide with its speaker notes; hidden sheets are in it too. So read on to the end of a long one instead of opening the file with a program to look for them. Line numbers here are not a sheet's own: its title takes a line and rows without a value are left out, so go by the row that stands beside each comment. In these texts a line that begins with ${ReadToolFileSystem.CONTINUED}goes on from the one before it, since a line of a table can be longer than what is shown as one; nothing is left out there. Audio and video recordings read as a timestamped transcript when the user has turned on audio transcription; a long recording takes minutes the first time. Each text line is prefixed by its 1-based line number as <line>: <content>. The prefix is for reference and is not part of the file content. Directory entries are returned one per line. Use offset and limit to read large files or directories in sections. Prefer one larger read over many small slices, and use grep to find specific content in large files.`,
          input: Input,
          output: Output,
          execute: (input, context) => {
            return Effect.gen(function* () {
              const read = (target: FileAccess.Target) =>
                reader.read(
                  target.absolute,
                  target.resource,
                  { offset: input.offset, limit: input.limit },
                  {
                    pdfAsText: pdfAsText(context.sessionID),
                    ...(keep ? { copy: (text) => keep(context.sessionID, text) } : {}),
                    transcript: (path) =>
                      Transcribe.transcript(transcribeDeps, path).pipe(
                        Effect.mapError(
                          (error) =>
                            new ReadToolFileSystem.DocumentError({ resource: target.resource, reason: error.reason }),
                        ),
                      ),
                  },
                )

              const requested = yield* access.authorizeRead(input.path, context)
              const result = yield* read(requested).pipe(
                Effect.map((content) => ({ content, target: requested, path: input.path })),
                Effect.catchIf(
                  (error) => error instanceof Environment.NotFound,
                  () =>
                    Effect.gen(function* () {
                      const alternate = yield* alternatePath(requested.absolute).pipe(
                        Effect.orElseSucceed(() => undefined),
                      )
                      if (!alternate) return yield* missing(input.path, requested.absolute)
                      const target = yield* access.authorizeRead(alternate, context, { siblingOf: requested })
                      const content = yield* read(target).pipe(
                        Effect.catchIf(
                          (error) => error instanceof Environment.NotFound,
                          () => missing(input.path, requested.absolute),
                        ),
                      )
                      if (content.type === "list-page") return yield* missing(input.path, requested.absolute)
                      return {
                        content,
                        target,
                        path: join(dirname(input.path), basename(alternate)),
                      }
                    }),
                ),
              )
              // After a successful read, discover nearby AGENTS.md walking up to the Location
              // root exclusive and inject them as durable synthetic instructions. For a
              // directory listing the walk starts at the directory itself (so its own AGENTS.md
              // is discovered); for a file it starts at the file's dirname. External reads are
              // skipped, and discovery failures never fail the read.
              yield* Effect.gen(function* () {
                if (result.target.externalDirectory !== undefined) return
                const resolved = yield* fs.resolve(result.target.absolute)
                const root = yield* fs.resolve(location.directory)
                // The Location and its ancestors are already supplied by initial instructions,
                // even when an upward walk from elsewhere in the project cannot reach root.
                const discovered = yield* fs.up({
                  targets: [FILENAME],
                  start: result.content.type === "list-page" ? resolved : dirname(resolved),
                  stop: root,
                  type: "file",
                })
                const candidates = (yield* Effect.forEach(discovered, fs.resolve)).filter(
                  (file) => !FSUtil.contains(dirname(file), root) && file !== resolved,
                )
                if (candidates.length === 0) return
                yield* sessionInstructions.load({ sessionID: context.sessionID, paths: candidates })
              }).pipe(
                Effect.catch(() => Effect.void),
                Effect.catchDefect(() => Effect.void),
              )
              if (
                result.content.type === "file" &&
                result.content.encoding === "base64" &&
                !ReadToolFileSystem.MEDIA_MIMES.has(result.content.mime)
              )
                return yield* Effect.fail(new ReadToolFileSystem.BinaryFileError({ resource: result.target.resource }))
              return { output: result.content, path: result.path }
            }).pipe(
              Effect.map((result) => ({
                output: result.output,
                content: toModelContent(result.path, input.offset, result.output),
                metadata: { truncated: result.output.type === "file" ? false : result.output.truncated },
              })),
              Effect.mapError((error) => {
                if (error instanceof ToolFailure) return error
                const message =
                  error instanceof ReadToolFileSystem.BinaryFileError ||
                  error instanceof ReadToolFileSystem.DocumentError ||
                  error instanceof ReadToolFileSystem.MediaIngestLimitError ||
                  error instanceof ReadToolFileSystem.OffsetOutOfRangeError ||
                  error instanceof ReadToolFileSystem.PathKindError
                    ? error.message
                    : `Unable to read ${input.path}`
                return new ToolFailure({ message, error })
              }),
            )
          },
        }),
      )
      .pipe(Effect.orDie)

    const alternatePath = Effect.fn("ReadTool.alternatePath")(function* (absolute: string) {
      const canonical = (name: string) =>
        name
          .normalize("NFC")
          .replace(/[\u00a0\u202f]/g, " ")
          .replace(/[\u2018\u2019]/g, "'")
      const base = canonical(basename(absolute))
      const matches = (yield* reader.list(AbsolutePath.make(dirname(absolute)))).filter(
        (entry) => entry.type === "file" && canonical(entry.name) === base,
      )
      if (matches.length !== 1) return
      return join(dirname(absolute), matches[0].name)
    })

    const missing = Effect.fn("ReadTool.missing")(function* (input: string, absolute: string) {
      const base = basename(input).toLowerCase()
      const suggestions = yield* fs.readDirectory(dirname(absolute)).pipe(
        Effect.map((entries) =>
          entries
            .filter((entry) => {
              const candidate = entry.toLowerCase()
              return candidate.includes(base) || base.includes(candidate)
            })
            .map((entry) => join(dirname(input), entry))
            .slice(0, 3),
        ),
        Effect.orElseSucceed(() => [] as string[]),
      )
      const message =
        suggestions.length === 0
          ? `File not found: ${input}`
          : `File not found: ${input}\n\nDid you mean one of these?\n${suggestions.join("\n")}`
      return yield* new ToolFailure({ message })
    })
  }),
}

export const toModelContent = (path: string, offset: number | undefined, output: typeof Output.Type) => {
  if (output.type === "file" && output.encoding === "base64")
    return [
      {
        type: "text",
        text:
          (output.mime === "application/pdf" ? "PDF read successfully" : "Image read successfully") +
          (output.copy === undefined
            ? ""
            : `\n[Its text is also in ${output.copy} (UTF-8 with a byte order mark: encoding="utf-8-sig" in Python). When asked to count, add up or compare what it says, go through that file with a program at once, before counting any of it by eye. For all else look at the PDF itself: scans, ticks, charts and the lines of tables are not in that file.]`),
      },
      {
        type: "file",
        uri: `data:${output.mime};base64,${output.content}`,
        mime: output.mime,
        name: path,
      },
    ] as const

  if (output.type === "list-page") {
    const start = offset || 1
    const content = [
      output.entries.length === 0
        ? `Read directory ${path}, 0 entries`
        : `Read directory ${path}, entries ${start}-${start + output.entries.length - 1}`,
    ]
    output.entries.forEach((entry) => content.push(entry.path))
    if (output.truncated && output.next !== undefined)
      content.push(`[Output truncated. Continue reading with offset: ${output.next}]`)
    return content.join("\n")
  }

  const start = output.type === "text-page" ? output.offset : 1
  // Pages already join selected lines; a trailing newline represents a selected blank line.
  const text = output.type === "file" ? output.content.replace(/\n$/, "") : output.content
  const lines = output.content === "" ? [] : text.split("\n")
  const subject =
    output.type === "text-page" && output.document !== undefined ? `${output.document} ${path} as text` : `file ${path}`
  const content = [
    lines.length === 0 ? `Read ${subject}, 0 lines` : `Read ${subject}, lines ${start}-${start + lines.length - 1}`,
  ]
  lines.forEach((line, index) => content.push(`${start + index}: ${line}`))
  if (output.type === "text-page" && output.copy !== undefined && start === 1)
    content.push(
      `[All of this text is also in ${output.copy} (UTF-8 with a byte order mark: encoding="utf-8-sig" in Python). To count, add up or compare what it says, go through that file with a program instead of taking the document apart. It is only the text: to change the document, open the document itself.]`,
    )
  if (output.type === "text-page" && output.truncated && output.next !== undefined)
    content.push(
      `[Output truncated. Continue reading with offset: ${output.next}${output.document === undefined ? "" : ". What is not above, such as comments and notes, is there."}]`,
    )
  return content.join("\n")
}
