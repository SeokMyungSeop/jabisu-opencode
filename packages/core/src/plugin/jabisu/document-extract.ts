export * as DocumentExtract from "./document-extract.js"

import { DocumentText } from "@opencode/util/document-text"
import { Effect, Result } from "effect"
import { isUtf8 } from "node:buffer"
import { Mime } from "../../mime.js"
import { ReadDocument } from "../../tool/read-document.js"

// The text 자비수 searches in a file: documents the read tool converts, and plain text files as they are. Both the
// 집현전 search and the work index read files through this one conversion.

/** A file's searchable text with the PDF pages (from 1) that have none, or why the file has no text. */
export type Extracted =
  | { readonly status: "ready"; readonly text: string; readonly blank: readonly number[] }
  | { readonly status: "unsupported" | "unreadable"; readonly reason: string }

const korean = new TextDecoder("euc-kr", { fatal: true })

/**
 * What a plain text file says. Notepad's and Excel's older Korean files, such as a CSV saved from Excel, are in code
 * page 949, and a file saved as 유니코드 starts with a mark that says it is UTF-16.
 */
function plain(bytes: Uint8Array) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes)
  if (bytes.includes(0)) return undefined
  if (isUtf8(bytes)) return new TextDecoder().decode(bytes)

  try {
    return korean.decode(bytes)
  } catch {
    // Neither, so what can be read of it as UTF-8.
    return new TextDecoder().decode(bytes)
  }
}

/** The searchable text of a file's bytes; `file` names it, for its extension. */
export const fromBytes = Effect.fn("DocumentExtract.fromBytes")(function* (
  file: string,
  bytes: Uint8Array,
): Effect.fn.Return<Extracted> {
  const format = Mime.detect(bytes) === "application/pdf" ? "pdf" : DocumentText.detect(file, bytes)

  const text = format ? undefined : plain(bytes)

  if (!format && text === undefined) return { status: "unsupported", reason: "not a document or text file" }
  const converted = format
    ? yield* Effect.tryPromise({
        try: () => ReadDocument.convert(format, bytes),
        catch: (cause) =>
          cause instanceof DocumentText.Unreadable
            ? cause.message
            : `the ${ReadDocument.LABELS[format]} could not be converted`,
      }).pipe(Effect.result)
    : Result.succeed<ReadDocument.Converted>({ text: text ?? "", blank: [] })

  if (Result.isFailure(converted)) return { status: "unreadable", reason: converted.failure }

  return { status: "ready", text: converted.success.text, blank: converted.success.blank }
})
