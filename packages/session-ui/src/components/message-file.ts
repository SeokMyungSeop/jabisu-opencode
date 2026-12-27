import { bundledLanguagesInfo } from "shiki"
import { getFilename } from "@opencode/util/path"
import type { PromptFileAttachment } from "@opencode/client/promise"

export function attached(file: PromptFileAttachment) {
  if (file.mention) return false

  if (file.source.type === "inline") return true

  return file.source.uri.startsWith("data:") || file.source.uri.startsWith("blob:")
}

// language metadata only; grammars stay behind shiki's lazy imports
const LANGUAGE_NAMES = new Map<string, string>(
  bundledLanguagesInfo.flatMap((info) =>
    [info.id, ...(info.aliases ?? [])].map((alias): [string, string] => [alias, info.name]),
  ),
)

const FOLDER = "inode/directory"

/** The words for an attachment whose name says nothing about its type. */
export const typeKey = (mime: string) => (mime === FOLDER ? "ui.common.folder" : "ui.common.file")

// attachments carry text/plain for all text files, so the label comes from the extension;
// filename may be an absolute path, so extract the basename before looking for one
export function typeLabel(filename: string, mime: string, fallback: string) {
  if (mime === "application/pdf") return "PDF"

  // A dot in a folder's name starts no extension.
  if (mime === FOLDER) return fallback
  const base = getFilename(filename)
  // idx 0 is a dotfile like .gitignore, not an extension
  const idx = base.lastIndexOf(".")
  const suffix = idx <= 0 ? "" : base.slice(idx + 1).toLowerCase()

  if (!suffix) return fallback

  return LANGUAGE_NAMES.get(suffix) ?? suffix.toUpperCase()
}
