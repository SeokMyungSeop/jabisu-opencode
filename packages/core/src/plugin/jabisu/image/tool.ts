export * as ImageTool from "./tool.js"

import { ToolFailure } from "@opencode/ai"
import { Clock, Effect, Schema, Semaphore } from "effect"
import { HttpClient } from "effect/http"
import type { Tool } from "../../../tool.js"
import { OpenRouter } from "../../../tool/openrouter.js"

// 「말로 시켜 그림 만들기」 (명상, 2026-12-14): an image model paints what words describe, for posters, covers and cards;
// drawings whose words and numbers must be exact stay with 「행정 그림 그리기」. It runs on the person's own OpenRouter key.

export const name = "make_image"

/** What the picture is asked under, each time: it costs the person money, so no saved or automatic yes answers it. */
export const ACTION = "make_image"

// Tried on 2026-12-27 against google/gemini-nano-banana-3 with two Korean posters: both spelled every word right, and
// this one was larger, faster and a little cheaper.
export const MODEL = "openai/gpt-image-2.6-flare"
const QUALITY = "medium"

const ASPECT = { landscape: "3:2", portrait: "2:3", square: "1:1" } as const

/** The most tries one conversation gets in an hour, so a model that keeps trying cannot run up a bill. */
export const HOURLY = 10
const HOUR = 60 * 60 * 1000

type Context = Pick<Tool.Context, "sessionID" | "agent" | "messageID" | "id">

export interface Dependencies {
  readonly http: HttpClient.HttpClient
  /** The person's OpenRouter key; undefined without a connection. */
  readonly key: Effect.Effect<string | undefined>
  /** Asks the person whether to pay for one. */
  readonly ask: (context: Context) => Effect.Effect<void, ToolFailure>
  /** Settles that the file may be written, so no picture is paid for that cannot be kept. */
  readonly approve: (file: string, context: Context) => Effect.Effect<void, ToolFailure>
  readonly write: (file: string, bytes: Uint8Array) => Effect.Effect<string, ToolFailure>
  /** Whether a file is already there, so an earlier picture is never written over. */
  readonly exists: (file: string) => Effect.Effect<boolean>
}

export const Input = Schema.Struct({
  prompt: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "What the picture shows: subject, style, colors, layout and empty space. No personal details.",
  }),
  words: Schema.optional(Schema.Array(Schema.String)).annotate({
    description: "Every line of text in the picture, exactly as it must be spelled; short lines only. Omit for none.",
  }),
  shape: Schema.optional(Schema.Literals(["landscape", "portrait", "square"])).annotate({
    description: "Default landscape",
  }),
  file: Schema.String.annotate({ description: "Where to save it, such as 그림/설명회 포스터.png" }),
})

export const Output = Schema.Struct({ file: Schema.String, cost: Schema.optional(Schema.Number) })

/** The request for the image model: the scene, then the words it must copy, or that there are none. */
export function request(input: Pick<typeof Input.Type, "prompt" | "words">) {
  const words = (input.words ?? []).map((line) => line.trim()).filter(Boolean)

  if (words.length === 0) return `${input.prompt}\n\nWrite no text in the picture.`

  return [
    input.prompt,
    "",
    "Write exactly this text and nothing else, spelled as given:",
    ...words.map((line) => `"${line}"`),
  ].join("\n")
}

/** The name a new picture gets when the asked one is taken: 「포스터.png」, 「포스터 (2).png」, … */
const free = Effect.fnUntraced(function* (file: string, exists: Dependencies["exists"]) {
  const base = file.replace(/\.png$/i, "")

  for (let index = 1; index < 100; index++) {
    const candidate = index === 1 ? `${base}.png` : `${base} (${index}).png`

    if (!(yield* exists(candidate))) return candidate
  }

  return yield* new ToolFailure({ message: `Too many pictures are named ${base}; choose another name` })
})

export function tool(deps: Dependencies) {
  const tries = new Map<string, number[]>()
  // Pictures finished together look for a free name one after another.
  const saving = Semaphore.makeUnsafe(1)

  const recent = (session: string, now: number) => (tries.get(session) ?? []).filter((at) => now - at < HOUR)
  const full = (session: string, now: number) =>
    recent(session, now).length < HOURLY
      ? Effect.void
      : new ToolFailure({
          message: `돈이 많이 나가지 않게, 한 대화에서 1시간에 ${HOURLY}장까지만 만들어요. (Stop here and tell the user.)`,
        })

  return {
    name,
    options: { codemode: false },
    description:
      "Paint one picture from words with an image model and save it as a PNG in the 작업실: posters, covers, cards, illustrations. It costs the user about 60 won a picture on their own OpenRouter key, so make one, show it, and make another only when asked. For diagrams, charts, tables or many exact words, draw an SVG instead (admin-graphics skill). Never picture a real person, and put no personal details in the prompt.",
    input: Input,
    output: Output,
    execute: (input: typeof Input.Type, context?: Context) =>
      Effect.gen(function* () {
        if (!context) return yield* new ToolFailure({ message: "This session cannot save files." })
        if (!/\.png$/i.test(input.file)) return yield* new ToolFailure({ message: "file must end in .png" })
        const key = yield* deps.key
        if (!key)
          return yield* new ToolFailure({
            message:
              "그림을 만들려면 내 OpenRouter 키가 있어야 해요. 「설정 › 공급자」에서 OpenRouter를 연결해 주세요. (No OpenRouter connection; an SVG drawing needs none.)",
          })
        yield* full(context.sessionID, yield* Clock.currentTimeMillis)
        yield* deps.approve(input.file, context)
        yield* deps.ask(context)
        // Counted before it is sent, so pictures asked for together cannot all pass under the limit.
        const now = yield* Clock.currentTimeMillis
        yield* full(context.sessionID, now)
        tries.set(context.sessionID, [...recent(context.sessionID, now), now])
        const picture = yield* OpenRouter.picture(deps.http, {
          key,
          model: MODEL,
          prompt: request(input),
          aspect: ASPECT[input.shape ?? "landscape"],
          quality: QUALITY,
          timeout: "3 minutes",
        }).pipe(
          Effect.mapError((error) => new ToolFailure({ message: `그림을 만들지 못했어요: ${error.message}`, error })),
        )
        // The bytes are kept as they came: the provider's mark that an AI made it is inside them.
        const saved = yield* free(input.file, deps.exists).pipe(
          Effect.flatMap((file) => deps.write(file, picture.bytes)),
          saving.withPermit,
        )

        return {
          output: { file: saved, cost: picture.cost },
          content: [
            `Saved ${saved}${picture.cost === undefined ? "" : ` (OpenRouter charged $${picture.cost.toFixed(3)})`}.`,
            ...(input.words?.length ? ["Look at it with the read tool and check every Korean letter."] : []),
            "Tell the user in Korean that an AI made this picture, and that saying so is recommended where it is posted.",
          ].join("\n"),
        }
      }),
  }
}
