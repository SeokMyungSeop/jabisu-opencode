import { expect, test } from "bun:test"
import { coverPersonal } from "@opencode/util/personal-details"
import { questionAnswer, typedAnswers } from "./question-answer"

test("covers what the person typed to the AI's questions, and leaves its options alone", () => {
  const questions = [
    { key: "contact", multiple: false },
    { key: "places", multiple: true },
    { key: "skipped", multiple: false },
    { key: "picked", multiple: false },
  ]
  const given = {
    answers: [["010-9999-8888"], ["주민센터 010-1111-2222", "101동 1203호로"], [], ["없음"]],
    custom: [" 010-9999-8888 ", "101동 1203호로", undefined, "010-3333-4444"],
    customOn: [true, true, false, false],
  }

  // A text typed and then given up for an option is not sent, so it is not asked about.
  expect(typedAnswers(given)).toEqual(["010-9999-8888", "101동 1203호로"])
  expect(questionAnswer(questions, given, coverPersonal)).toEqual({
    contact: "○○○-○○○○-○○○○",
    places: ["주민센터 010-1111-2222", "○○○동 ○○○○호로"],
    picked: "없음",
  })
  expect(questionAnswer(questions, given, (text) => text)).toMatchObject({ contact: "010-9999-8888" })
})
