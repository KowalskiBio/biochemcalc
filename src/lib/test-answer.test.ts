import { describe, expect, it } from "vitest"
import {
  countCompleteAnswers,
  findInvalidOpenAnswers,
  isAnswerComplete,
  mergeAnswers,
  parseTestNumber,
  validateOpenAnswer,
} from "@/lib/test-answer"
import type { PracticeQuestion, TestAnswer } from "@/lib/types"

const open = (
  attemptId: string,
  slots = 1,
): Pick<PracticeQuestion, "attemptId" | "mode" | "answerSlots"> => ({
  attemptId,
  mode: "open",
  answerSlots: Array.from({ length: slots }, (_, index) => ({
    symbol: slots > 1 ? `x${index}` : undefined,
    unit: undefined,
    numericOptions: undefined,
    significantDigits: undefined,
  })),
})

const closed = (
  attemptId: string,
): Pick<PracticeQuestion, "attemptId" | "mode" | "answerSlots"> => ({
  attemptId,
  mode: "closed",
  answerSlots: [
    { symbol: undefined, unit: undefined, numericOptions: [1, 2], significantDigits: undefined },
  ],
})

describe("parseTestNumber", () => {
  it("accepts decimal commas and the rendered minus sign", () => {
    expect(parseTestNumber("1,5")).toBe(1.5)
    expect(parseTestNumber(" −2,25 ")).toBe(-2.25)
  })

  it("rejects blank and non-finite values", () => {
    expect(parseTestNumber("")).toBeNull()
    expect(parseTestNumber("abc")).toBeNull()
    expect(parseTestNumber("Infinity")).toBeNull()
  })
})

describe("answer completeness", () => {
  it("counts closed answers by selected option", () => {
    expect(isAnswerComplete(closed("a"), { selectedOption: 2 })).toBe(true)
    expect(isAnswerComplete(closed("a"), {})).toBe(false)
  })

  it("requires every open slot to contain a finite number", () => {
    expect(isAnswerComplete(open("a", 2), { answers: ["1", "2,5"] })).toBe(true)
    expect(isAnswerComplete(open("a", 2), { answers: ["1", ""] })).toBe(false)
    expect(isAnswerComplete(open("a", 2), { answers: ["1", "x"] })).toBe(false)
  })

  it("does not count partially filled answers", () => {
    const questions = [open("a", 2), open("b")]
    expect(
      countCompleteAnswers(questions, {
        a: { answers: ["1", ""] },
        b: { answers: ["3"] },
      }),
    ).toBe(1)
  })
})

describe("validateOpenAnswer", () => {
  it("distinguishes incomplete from invalid input", () => {
    expect(validateOpenAnswer(open("a", 2), { answers: ["1", ""] })).toMatchObject({
      complete: false,
      valid: true,
    })
    expect(validateOpenAnswer(open("a", 2), { answers: ["1", "x"] })).toMatchObject({
      complete: true,
      valid: false,
    })
  })
})

describe("findInvalidOpenAnswers", () => {
  it("ignores deliberately skipped questions", () => {
    expect(findInvalidOpenAnswers([open("a")], {})).toEqual([])
    expect(findInvalidOpenAnswers([open("a")], { a: { answers: [""] } })).toEqual([])
  })

  it("reports partially filled and malformed answers with their index", () => {
    expect(
      findInvalidOpenAnswers([open("a", 2), open("b")], {
        a: { answers: ["1", ""] },
        b: { answers: ["x"] },
      }),
    ).toEqual([
      { attemptId: "a", index: 0, reason: "incomplete" },
      { attemptId: "b", index: 1, reason: "invalid" },
    ])
  })
})

describe("mergeAnswers", () => {
  it("keeps existing answers and overrides the saved ones", () => {
    const current: Record<string, TestAnswer> = { a: { answers: ["1"] }, b: { answers: ["2"] } }
    expect(mergeAnswers(current, { b: { answers: ["3"] } })).toEqual({
      a: { answers: ["1"] },
      b: { answers: ["3"] },
    })
  })
})
