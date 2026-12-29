import { JABISU } from "@opencode/ui/logo"
import type { ServerCtx } from "@/runtime/server/runtime"

export function addProject(context: ServerCtx, directory: string) {
  if (context.projects.list().some((project) => project.worktree === directory)) return

  const location = { directory }

  void context.sdk.api.file
    .list({ path: ".", location })
    .then(() => context.sdk.api.location.get({ location }))
    .then((value) => context.sync.child(directory, { bootstrap: false })[1]("project", value.project.id))
    // A 작업실 folder brought from another PC may carry its conversations; 자비수 reads them in as it is added.
    .then(() => (JABISU ? context.sdk.api.jabisu.workroom.unpack({ directory }) : undefined))
    .then((unpacked) => unpacked?.brought.forEach((id) => void context.data.session.message.reload(id).catch(() => {})))
    .catch(() => undefined)
  context.projects.open(directory)
}

export function addProjects(context: ServerCtx, directories: string[]) {
  const directory = directories[0]

  if (!directory) return

  directories.forEach((item) => addProject(context, item))
  context.projects.touch(directory)

  return directory
}
