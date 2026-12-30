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

type Ref = { readonly providerID: string; readonly id: string; readonly variant?: string }

const DEEPSEEK = { providerID: "openrouter", id: "deepseek/deepseek-v4.1-flash" }
const FREE = { providerID: "jabisu-free", id: "jabisu-free" }

/** What the engine calls some models, though it cannot use them now. */
const NAMES: Record<string, { readonly name: string; readonly provider: string }> = {
  "openrouter/deepseek/deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash", provider: "OpenRouter" },
  "deepseek/deepseek-v4.1-flash": { name: "DeepSeek V4.1 Flash (latest)", provider: "DeepSeek" },
  "openai/gpt-6.3-astra": { name: "GPT-6.3 Astra", provider: "OpenAI" },
}
const called = (item: Ref) => NAMES[`${item.providerID}/${item.id}`]

/** The window for a person whose conversations used these models, where a first one would start with `initial`. */
async function view(
  used: readonly (Ref & { readonly schedule?: string })[],
  initial?: typeof DEEPSEEK,
  offered?: readonly Ref[],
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
    ...(offered
      ? { offered: Effect.succeed(offered.map((item) => ({ ...item, name: called(item)?.name ?? item.id }))) }
      : {}),
    called: Effect.succeed(called),
  }
  const when = { type: "days", days: ["월"], times: ["09:00"] } as const
  const save = (changes: Partial<Parameters<typeof ScheduleView.save>[1]> = {}) =>
    Effect.runPromiseExit(
      ScheduleView.save(deps, { kind: "work", name: "정리", text: "정리해 줘", when, directory: root, ...changes }),
    )
  const stored = <A>(body: (store: ScheduleStore.Store) => A) => {
    const store = ScheduleStore.open(deps.global)!
    try {
      return body(store)
    } finally {
      store.close()
    }
  }
  const kept = () => stored((store) => store.list()[0]?.model)
  const list = () => Effect.runPromise(ScheduleView.list(deps))
  return {
    save,
    kept,
    list,
    /** A schedule made while its AI could be used. */
    made: (model: Ref) =>
      stored(
        (store) =>
          store.add({ kind: "work", name: "정리", text: "정리해 줘", when, directory: root, model, services: [] }, 1)
            .id,
      ),
    models: (id?: string) => Effect.runPromise(ScheduleView.models(deps, id)),
    shown: async () => (await list()).model,
  }
}

/** Why it was not kept. */
const refused = (exit: Awaited<ReturnType<Awaited<ReturnType<typeof view>>["save"]>>) => JSON.stringify(exit)

test("works with the model a first conversation would start with, before there is any", async () => {
  const it = await view([], DEEPSEEK)
  expect(await it.shown()).toBe("DeepSeek V4.1 Flash")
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
  expect(await (await view([gone], DEEPSEEK, [DEEPSEEK])).shown()).toBe("DeepSeek V4.1 Flash")
  expect((await (await view([gone], undefined, [])).save())._tag).toBe("Failure")

  for (const free of [await view([], FREE), await view([FREE], FREE), await view([])]) {
    expect(await free.shown()).toBeUndefined()
    expect((await free.save())._tag).toBe("Failure")
    expect(free.kept()).toBeUndefined()
  }
})

const HAIKU = { providerID: "openrouter", id: "anthropic/claude-haiku-5.5" }
const GONE = { providerID: "openai", id: "gpt-6.3-astra" }

test("offers the few AIs the person last talked with, the one it would take first", async () => {
  const other = (id: string) => ({ providerID: "openrouter", id: `maker/${id}` })
  const used = [FREE, GONE, { ...other("s"), schedule: "sch_1" }, HAIKU, ...["a", "b", "a", "c", "d", "e"].map(other)]
  const all = [HAIKU, DEEPSEEK, ...["a", "b", "c", "d", "e", "s"].map(other)]
  const it = await view(used, DEEPSEEK, all)
  const found = await it.models()
  // Five of them, and the one a first conversation starts with.
  expect(found.map((item) => item.id)).toEqual([HAIKU, ...["a", "b", "c", "d"].map(other), DEEPSEEK].map((m) => m.id))
  expect(found.every((item) => item.usable)).toBe(true)
  expect(found[0]?.name).toBe((await it.shown())!)
  expect(found.at(-1)).toEqual({ ...DEEPSEEK, name: "DeepSeek V4.1 Flash", usable: true })

  // Once is enough for the one that is both, and there is nothing to choose without one that may be used.
  expect(await (await view([DEEPSEEK], DEEPSEEK, all)).models()).toHaveLength(1)
  expect(await (await view([FREE, GONE], FREE, [FREE])).models()).toEqual([])
})

test("tells the AI of a schedule first, also when it cannot be used now, by the name the person knows", async () => {
  const it = await view([DEEPSEEK], DEEPSEEK, [DEEPSEEK, HAIKU])
  const id = it.made(GONE)
  expect(await it.models(id)).toEqual([
    { ...GONE, name: "GPT-6.3 Astra", usable: false },
    { ...DEEPSEEK, name: "DeepSeek V4.1 Flash", usable: true },
  ])
  expect((await it.list()).schedules[0]?.model).toBe("GPT-6.3 Astra")

  // The same AI of two services is told apart by the service, here and in the list alike.
  const direct = { providerID: "deepseek", id: "deepseek-v4.1-flash" }
  const both = await view([direct, DEEPSEEK], undefined, [direct, DEEPSEEK])
  both.made(DEEPSEEK)
  expect((await both.models()).map((item) => item.name)).toEqual([
    "DeepSeek V4.1 Flash (DeepSeek)",
    "DeepSeek V4.1 Flash (OpenRouter)",
  ])
  expect((await both.list()).schedules[0]?.model).toBe("DeepSeek V4.1 Flash (OpenRouter)")
})

test("works with the AI that is chosen, and refuses one that may not or cannot be used", async () => {
  const thinks = { ...HAIKU, variant: "high" }
  const it = await view([DEEPSEEK, thinks, FREE], DEEPSEEK, [DEEPSEEK, HAIKU, FREE])
  expect(refused(await it.save({ model: FREE }))).toContain("무료 콘솔로는")
  expect(refused(await it.save({ model: GONE }))).toContain("지금 쓸 수 없어요")
  expect(it.kept()).toBeUndefined()
  // As the person last talked with it.
  expect((await it.save({ model: HAIKU }))._tag).toBe("Success")
  expect(it.kept()).toEqual(thinks)

  const changed = await view([DEEPSEEK], DEEPSEEK, [DEEPSEEK, HAIKU, FREE])
  const id = changed.made(GONE)
  // Another name alone does not need the AI, whether the window tells which it is or not.
  for (const model of [undefined, GONE]) {
    expect((await changed.save({ id, name: "새 이름", model }))._tag).toBe("Success")
    expect(changed.kept()).toEqual(GONE)
  }
  expect(refused(await changed.save({ id, model: FREE }))).toContain("무료 콘솔로는")
  expect(changed.kept()).toEqual(GONE)
  expect((await changed.save({ id, model: HAIKU }))._tag).toBe("Success")
  expect(changed.kept()).toEqual(HAIKU)
})

test("keeps no AI with a reminder", async () => {
  const it = await view([DEEPSEEK], DEEPSEEK, [DEEPSEEK])
  expect((await it.save({ kind: "remind", model: DEEPSEEK }))._tag).toBe("Success")
  expect(it.kept()).toBeUndefined()
})
