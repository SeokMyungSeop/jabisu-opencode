import type { PermissionRequest } from "@opencode/client/promise"

/** What a request is explained as. One only a person may answer says what is at stake, not only which tool asks. */
export function permissionKind(request: Pick<PermissionRequest, "action" | "attended" | "metadata">) {
  if (request.metadata?.kind === "session_move") return "session_move"
  if (!request.attended) return request.action
  if (request.action === "shell") return "shell_change"
  if (request.action === "edit") return "edit_outside"
  return request.action
}
