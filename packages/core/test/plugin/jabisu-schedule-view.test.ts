import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { ScheduleStore } from "@opencode/core/plugin/jabisu/schedule/store"
import { ScheduleView } from "@opencode/core/plugin/jabisu/schedule/view"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Effect } from "effect"

const folders: string[] = []

afterEach(() => {
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true, maxRetries: 5 })
})

const DEEPSEEK = { providerID: "openrouter", id: "deepseek/deepseek-v4.1-flash" }
const FREE = { providerID: "jabisu-free", id: "jabisu-free" }

/** The window for a person whose conversations used these models, where a first one would start with `initial`. */
async function view(
  used: readonly (typeof DEEPSEEK & { readonly schedule?: string })[],
  initial?: typeof DEEPSEEK,
  offered?: readonly (typeof DEEPSEEK)[],
) {
  const root = mkdtempSync(path.join(os.tmpdir(), "jabisu-view-"))
  folders.push(root)
  const deps: ScheduleView.Dependencies = {
    fs: await Effect.runPromise(FSUtil.Service.pipe(Effect.provide(LayerNode.compile(FSUtil.node)))),
    global: { data: path.join(root, "data"), config: path.join(root, "config") },
    // SAFETY: the window looks up the last conversations; it uses nothing else here.
    sessions: {
      list: ({ limit = 50, cursor = 0 }: { limit?: number; cursor?: number }) =>
        Effect.succeed({
          data: used
            .slice(cursor, cursor + limit)
            .map(({ schedule, ...model }) => ({ model, ...(schedule ? { metadata: { schedule } } : {}) })),
          cursor: { next: cursor + limit },
        }),
    } as unknown as ScheduleView.Dependencies["sessions"],
    initial: Effect.succeed(initial),
    ...(offered ? { offered: Effect.succeed(offered) } : {}),
  }
  const when = { type: "days", days: ["월"], times: ["09:00"] } as const
  const save = () =>
    Effect.runPromiseExit(
      ScheduleView.save(deps, { kind: "work", name: "정리", text: "정리해 줘", when, directory: root }),
    )
  const kept = () => {
    const store = ScheduleStore.open(deps.global)!
    const [schedule] = store.list()
    store.close()
    return schedule?.model
  }
  return { save, kept, shown: async () => (await Effect.runPromise(ScheduleView.list(deps))).model }
}

test("works with the model a first conversation would start with, before there is any", async () => {
  const it = await view([], DEEPSEEK)
  expect(await it.shown()).toBe("deepseek-v4.1-flash")
  expect((await it.save())._tag).toBe("Success")
  expect(it.kept()).toEqual(DEEPSEEK)
})

test("keeps to the model last used, and never works with the free console", async () => {
  const used = { providerID: "anthropic", id: "claude-haiku-5.5" }
  // A schedule went on with another since, which the person did not choose.
  const it = await view([FREE, { ...DEEPSEEK, schedule: "sch_1" }, used], DEEPSEEK)
  expect(await it.shown()).toBe("claude-haiku-5.5")
  expect((await it.save())._tag).toBe("Success")
  expect(it.kept()).toEqual(used)

  // One that comes round every half hour begins hundreds of conversations between two of the person's.
  const often = Array.from({ length: 700 }, () => ({ ...DEEPSEEK, schedule: "sch_1" }))
  expect(await (await view([...often, used], DEEPSEEK)).shown()).toBe("claude-haiku-5.5")
  expect(await (await view(often, FREE)).shown()).toBeUndefined()

  // One that was taken away, or whose key was, would only fail, and again when the schedule is made anew.
  const gone = { providerID: "openai", id: "gpt-6.3-astra" }
  const without = await view([gone, used], DEEPSEEK, [used, DEEPSEEK])
  expect(await without.shown()).toBe("claude-haiku-5.5")
  expect((await without.save())._tag).toBe("Success")
  expect(without.kept()).toEqual(used)
  expect(await (await view([gone], DEEPSEEK, [DEEPSEEK])).shown()).toBe("deepseek-v4.1-flash")
  expect((await (await view([gone], undefined, [])).save())._tag).toBe("Failure")

  for (const free of [await view([], FREE), await view([FREE], FREE), await view([])]) {
    expect(await free.shown()).toBeUndefined()
    expect((await free.save())._tag).toBe("Failure")
    expect(free.kept()).toBeUndefined()
  }
})
