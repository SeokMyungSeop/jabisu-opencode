import type { PermissionRequest } from "@opencode/client/promise"

/** What a request is explained as. One only a person may answer says what is at stake, not only which tool asks. */
export function permissionKind(request: Pick<PermissionRequest, "action" | "attended" | "metadata" | "resources">) {
  const kind = request.metadata?.kind
  if (kind === "session_move" || kind === "worktree_remove") return kind
  if (!request.attended) return request.action
  if (kind === "file_remove") return kind
  if (request.action === "shell") return "shell_change"
  // Inside the 작업실 only its own settings are asked about; a file outside is named by its full path.
  if (request.action === "edit")
    return request.resources.every((file) => !/^(?:[a-z]:|[\\/])/i.test(file)) ? "edit_settings" : "edit_outside"
  return request.action
}

/** A line a person reads before answering; a folder or a changed file is said to be one. */
export type PermissionDetail = { readonly text: string; readonly label?: "folder" | "changed" }

/**
 * What a person reads before answering. A command is shown whole, with the folder it starts in, since a part of it does
 * not say where it goes; a tool that deletes or moves files names each with where it goes, and then what else it changes.
 */
export function permissionDetails(
  request: Pick<PermissionRequest, "attended" | "metadata" | "resources">,
): PermissionDetail[] {
  const { command, workdir, removed } = request.metadata ?? {}
  const resources = request.resources.map((text) => ({ text }))
  if (!request.attended) return resources
  if (typeof command === "string")
    return [{ text: command }, ...(typeof workdir === "string" ? [{ text: workdir, label: "folder" as const }] : [])]
  if (!Array.isArray(removed)) return resources
  const gone = removed.flatMap((item) => {
    if (typeof item !== "object" || item === null || !("file" in item) || typeof item.file !== "string") return []
    return [{ file: item.file, to: "to" in item && typeof item.to === "string" ? item.to : undefined }]
  })
  return [
    ...gone.map(({ file, to }) => ({ text: to === undefined ? file : `${file} → ${to}` })),
    ...resources
      .filter(({ text }) => !gone.some((item) => item.file === text || item.to === text))
      .map(({ text }) => ({ text, label: "changed" as const })),
  ]
}
