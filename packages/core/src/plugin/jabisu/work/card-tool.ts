export * as WorkCard from "./card-tool.js"

import type { FSUtil } from "@opencode/util/fs-util"
import type { Global } from "@opencode/util/global"
import { Clock, Effect, Schema } from "effect"
import { WorkDuties } from "./duties.js"
import { WorkIndex } from "./index.js"
import { WorkProfile } from "./profile.js"
import { WorkSettings } from "./settings.js"

export const name = "work_card"

export const Input = Schema.Struct({
  duty: Schema.optional(Schema.String).annotate({
    description:
      "One duty of the user's work profile, by its name or part of it, for that duty's files. Leave it out for every duty at a glance and the subjects no duty names.",
  }),
})

const File = Schema.Struct({ path: Schema.String, modified: Schema.String })

export const Output = Schema.Struct({
  state: Schema.Literals(["ready", "no-profile", "no-index", "no-duty"]),
  duties: Schema.Array(
    Schema.Struct({
      kind: Schema.Literals(["main", "cover", "related"]),
      name: Schema.String,
      files: Schema.Number,
      more: Schema.optional(Schema.Boolean),
      recent: Schema.Array(File),
    }),
  ),
  repeats: Schema.Array(Schema.Struct({ name: Schema.String, months: Schema.Array(Schema.String) })),
  unclaimed: Schema.Array(Schema.Struct({ word: Schema.String, files: Schema.Number, examples: Schema.Array(File) })),
})

const KIND = { main: "주업무", cover: "대행", related: "관련 업무" } as const

const day = (at: number) => {
  const date = new Date(at)
  const two = (value: number) => String(value).padStart(2, "0")

  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
}

const shown = (files: readonly WorkIndex.Hit[], limit: number) =>
  files.slice(0, limit).map((file) => ({ path: file.path, modified: day(file.modified) }))

const STATE = {
  "no-profile":
    "The user has no work profile yet, so there are no duties to look up. Offer to make one from the duty assignment table (work-profile skill).",
  "no-index":
    "No work folders are indexed yet. Ask the user to add folders in Settings → Preferences (환경 설정) → 업무 비서.",
  "no-duty": "The profile names no such duty. These are its duties:",
} as const

export function toModelContent(result: typeof Output.Type) {
  const duties = result.duties.flatMap((duty) => [
    `- [${KIND[duty.kind]}] ${duty.name}: ${duty.more ? "at least " : ""}${duty.files} files`,
    ...duty.recent.map((file) => `  - ${file.modified} ${file.path}`),
  ])

  if (result.state !== "ready") return [STATE[result.state], ...duties].join("\n")

  return [
    "Files are matched to duties by words in names and text, so each match is a guess: say so, and let the user confirm.",
    ...duties,
    ...(result.repeats.length
      ? [
          "",
          "Documents that come back in several months:",
          ...result.repeats.map((item) => `- ${item.name}: ${item.months.join(", ")}`),
        ]
      : []),
    ...(result.unclaimed.length
      ? [
          "",
          "Subjects of recent documents that no duty names (ask whether they became the user's work):",
          ...result.unclaimed.map(
            (item) => `- ${item.word}: ${item.files} files, e.g. ${item.examples.map((file) => file.path).join(" | ")}`,
          ),
        ]
      : []),
  ].join("\n")
}

/** The tool behind 「업무 카드」: what the user's own files say about each of their duties, from the local index. */
export function tool(deps: {
  readonly fs: Pick<FSUtil.Interface, "readFileStringSafe">
  readonly global: Pick<Global.Interface, "home" | "data" | "config">
}) {
  return {
    name,
    options: { codemode: false },
    description:
      "What the user's own files show about their duties, for a 업무 카드 or for getting back into a duty: each duty of the work profile with its files, documents that come back every month or year, and subjects of recent documents that no duty names. From the local index only; use it with the work-card skill.",
    input: Input,
    output: Output,
    execute: (input: typeof Input.Type) =>
      Effect.gen(function* () {
        const none = { duties: [], repeats: [], unclaimed: [] }
        const profile = yield* deps.fs
          .readFileStringSafe(WorkProfile.file(deps.global))
          .pipe(Effect.orElseSucceed(() => undefined))
        const duties = profile ? WorkDuties.parse(profile) : []

        if (duties.length === 0) return { state: "no-profile", ...none } satisfies typeof Output.Type
        const now = yield* Clock.currentTimeMillis
        const db = WorkIndex.reader(deps.global)

        if (!db) return { state: "no-index", ...none } satisfies typeof Output.Type

        try {
          const wanted = input.duty?.replace(/\s+/g, "").toLowerCase()
          const asked = wanted
            ? duties.filter((duty) =>
                [duty.name, ...duty.parts].some((text) => text.replace(/\s+/g, "").toLowerCase().includes(wanted)),
              )
            : duties

          if (asked.length === 0)
            return {
              ...none,
              state: "no-duty",
              duties: duties.map((duty) => ({ kind: duty.kind, name: duty.name, files: 0, recent: [] })),
            } satisfies typeof Output.Type
          const notes = [WorkProfile.file(deps.global), WorkProfile.cards(deps.global)].map(WorkSettings.key)
          const own = (file: string) =>
            notes.some((note) => WorkSettings.key(file) === note || WorkSettings.key(file).startsWith(`${note}\\`))
          const traces = asked.map((duty) => WorkDuties.trace(db, duty, own))

          return {
            state: "ready",
            duties: traces.map(({ duty, files, more }) => ({
              kind: duty.kind,
              name: duty.name,
              files: files.length,
              ...(more ? { more } : {}),
              recent: shown(files, wanted ? 25 : 3),
            })),
            repeats: WorkDuties.repeats(traces.flatMap((trace) => trace.files)),
            unclaimed: wanted
              ? []
              : WorkDuties.unclaimed(db, duties, now).map((subject) => ({
                  word: subject.word,
                  files: subject.files.length,
                  examples: shown(subject.files, 3),
                })),
          } satisfies typeof Output.Type
        } finally {
          db.close()
        }
      }).pipe(Effect.map((output) => ({ output, content: toModelContent(output) }))),
  }
}
