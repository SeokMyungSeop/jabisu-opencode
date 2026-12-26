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

/** What a person reads before answering: the whole command, since a part of it does not say which folder it went to. */
export function permissionDetails(request: Pick<PermissionRequest, "attended" | "metadata" | "resources">) {
  const { command, removed } = request.metadata ?? {}
  if (!request.attended) return request.resources
  if (typeof command === "string") return [command]
  if (Array.isArray(removed)) return removed.filter((file) => typeof file === "string")
  return request.resources
}
