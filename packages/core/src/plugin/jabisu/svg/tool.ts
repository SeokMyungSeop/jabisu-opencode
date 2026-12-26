export * as SvgTool from "./tool.js"

import { ToolFailure } from "@opencode/ai"
import { Effect, Schema } from "effect"
import type { Tool } from "../../../tool.js"
import type { LawTools } from "../law/tools.js"
import { SvgPng } from "./png.js"

// The PNG half of 「행정 그림 그리기」: the model writes the drawing as an SVG file in the 작업실 (an ordinary edit),
// then this draws it as a PNG next to it for 한글 and slides, with the same approval as any edit.

export const name = "svg_png"

/** The largest SVG drawn, in bytes; a drawing for a document is far smaller. */
export const MAX_SVG = 5 * 1024 * 1024

type Context = Pick<Tool.Context, "sessionID" | "agent" | "messageID" | "id">

export interface Dependencies {
  /** Opens a file the user may let this session read, with the same approval as the read tool. */
  readonly open: (
    file: string,
    context: Context,
  ) => Effect.Effect<{ readonly size: number; readonly text: Effect.Effect<string, ToolFailure> }, ToolFailure>
  readonly save: LawTools.Save
}

export const Input = Schema.Struct({
  svg: Schema.String.annotate({ description: "The .svg file to draw, as written in the 작업실" }),
  width: Schema.optional(Schema.Number).annotate({
    description: `Width of the PNG in pixels (default ${SvgPng.WIDTH}, a full A4 text width at 300 dpi; about 1000 for half a page, 3000 for a full slide)`,
  }),
  file: Schema.optional(Schema.String).annotate({
    description: "Where to save the PNG; by default next to the SVG with the same name",
  }),
})

export const Output = Schema.Struct({
  file: Schema.String,
  width: Schema.Number,
  height: Schema.Number,
  warnings: Schema.Array(Schema.String),
})

export function tool(deps: Dependencies) {
  return {
    name,
    options: { codemode: false },
    description:
      "Draw an SVG file from the 작업실 as a PNG for 한글 documents and slides: drawn on this PC with its Korean fonts, on white, at 300 dpi, and saved next to the SVG (or as `file`) with the same approval as any edit. It reports text that runs past the drawing's edges and SVG features older 한글 versions do not draw. Look at the PNG with the read tool afterwards.",
    input: Input,
    output: Output,
    execute: (input: typeof Input.Type, context?: Context) =>
      Effect.gen(function* () {
        if (!context) return yield* new ToolFailure({ message: "This session cannot save files." })
        if (!/\.svg$/i.test(input.svg)) return yield* new ToolFailure({ message: "svg must be an .svg file" })
        const file = input.file ?? input.svg.replace(/\.svg$/i, ".png")
        if (!/\.png$/i.test(file)) return yield* new ToolFailure({ message: "file must end in .png" })
        if (input.width !== undefined && !(input.width >= 16))
          return yield* new ToolFailure({ message: "width must be at least 16 pixels" })

        const opened = yield* deps.open(input.svg, context)
        if (opened.size > MAX_SVG)
          return yield* new ToolFailure({
            message:
              "그림 파일(SVG)이 5 MB보다 커서 그리지 않았어요. 그림을 나누어 그려 주세요. (The SVG is larger than 5 MB; split the drawing.)",
          })
        const svg = yield* opened.text
        const drawn = yield* Effect.tryPromise({
          try: () => SvgPng.draw(svg, input.width ?? SvgPng.WIDTH),
          catch: (error) =>
            new ToolFailure({
              message: `The SVG could not be drawn: ${error instanceof Error ? error.message : String(error)}`,
            }),
        })
        const saved = yield* deps.save(file, drawn.png, context)
        const lines = [
          `Saved ${saved} (${drawn.width}×${drawn.height} px, ${SvgPng.DPI} dpi).`,
          ...(drawn.warnings.length
            ? ["Fix these in the SVG and draw it again:", ...drawn.warnings.map((each) => `- ${each}`)]
            : []),
          "Look at the PNG with the read tool before showing it: boxes (□) instead of Hangul, overlapping or cut text mean the SVG needs fixing.",
        ]

        return {
          output: { file: saved, width: drawn.width, height: drawn.height, warnings: [...drawn.warnings] },
          content: lines.join("\n"),
        }
      }),
  }
}
