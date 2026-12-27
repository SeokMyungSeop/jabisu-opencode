import type { FormAnswer } from "@opencode/client/promise"

/** What the person has picked and typed, per question. */
type Given = {
  readonly answers: readonly (readonly string[] | undefined)[]
  readonly custom: readonly (string | undefined)[]
  readonly customOn: readonly (boolean | undefined)[]
}

/** The answers in the person's own words, which are asked about before they go to an AI company; options are the AI's. */
export const typedAnswers = (given: Given) =>
  given.custom.flatMap((text, index) => (given.customOn[index] && text?.trim() ? [text.trim()] : []))

/** The reply the engine takes, with what the person typed passed through `typed`. */
export function questionAnswer(
  questions: readonly { readonly key: string; readonly multiple: boolean }[],
  given: Given,
  typed: (text: string) => string,
): FormAnswer {
  return Object.fromEntries(
    questions.flatMap(({ key, multiple }, index) => {
      const custom = given.customOn[index] ? given.custom[index]?.trim() : undefined
      const answers = (given.answers[index] ?? []).map((text) => (text === custom ? typed(text) : text))

      return answers.length === 0 ? [] : [[key, multiple ? answers : answers[0]]]
    }),
  )
}
