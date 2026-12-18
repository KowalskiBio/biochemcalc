import type { PracticeQuestion, TestAnswer } from "@/lib/types"

/** Parse the numeric text a student typed, accepting Czech decimal commas. */
export function parseTestNumber(raw: string): number | null {
  const normalized = raw
    .trim()
    .replace(/\u2212/g, "-")
    .replace(",", ".")
  if (normalized.length === 0) return null
  const value = Number(normalized)
  return Number.isFinite(value) ? value : null
}

export interface AnswerValidation {
  /** The answer has something in every required slot. */
  complete: boolean
  /** Every filled slot parses as a finite number. */
  valid: boolean
  parsed: number[]
}

/**
 * Validate one open answer against its question. Closed answers are validated
 * by their selected option, not by this helper.
 */
export function validateOpenAnswer(
  question: Pick<PracticeQuestion, "answerSlots">,
  answer: TestAnswer | undefined,
): AnswerValidation {
  const raw = question.answerSlots.map((_, index) => answer?.answers?.[index] ?? "")
  const parsed = raw.map(parseTestNumber)
  return {
    complete: raw.every((value) => value.trim() !== ""),
    // Blank slots are an incompleteness problem, not malformed input. That
    // distinction lets the finalizer explain "fill every field" separately
    // from "this is not a number".
    valid: raw.every((value, index) => value.trim() === "" || parsed[index] !== null),
    parsed: parsed.map((value) => value ?? Number.NaN),
  }
}

/** An answer is present when every slot holds a non-empty valid value. */
export function isAnswerComplete(
  question: Pick<PracticeQuestion, "mode" | "answerSlots">,
  answer: TestAnswer | undefined,
): boolean {
  if (!answer) return false
  if (question.mode === "closed") return answer.selectedOption != null
  const validation = validateOpenAnswer(question, answer)
  return validation.complete && validation.valid
}

/**
 * Count only complete, parseable answers. A half-filled or malformed answer
 * must not silently disappear from the student's final review.
 */
export function countCompleteAnswers(
  questions: readonly Pick<PracticeQuestion, "attemptId" | "mode" | "answerSlots">[],
  answers: Readonly<Record<string, TestAnswer>>,
): number {
  return questions.filter((question) => isAnswerComplete(question, answers[question.attemptId]))
    .length
}

/** Merge one batch of saved answers over the current draft map. */
export function mergeAnswers(
  current: Readonly<Record<string, TestAnswer>>,
  incoming: Readonly<Record<string, TestAnswer>>,
): Record<string, TestAnswer> {
  return { ...current, ...incoming }
}

export interface UnsavedAnswerIssue {
  attemptId: string
  index: number
  reason: "incomplete" | "invalid"
}

/**
 * Find answered-but-unusable open questions before finalization. Skipped
 * questions are intentionally not issues: leaving a question blank is valid.
 */
export function findInvalidOpenAnswers(
  questions: readonly Pick<PracticeQuestion, "attemptId" | "mode" | "answerSlots">[],
  answers: Readonly<Record<string, TestAnswer>>,
): UnsavedAnswerIssue[] {
  const issues: UnsavedAnswerIssue[] = []
  questions.forEach((question, index) => {
    if (question.mode !== "open") return
    const answer = answers[question.attemptId]
    if (!answer?.answers?.some((value) => value.trim() !== "")) return
    const validation = validateOpenAnswer(question, answer)
    if (!validation.valid) {
      issues.push({ attemptId: question.attemptId, index, reason: "invalid" })
    } else if (!validation.complete) {
      issues.push({ attemptId: question.attemptId, index, reason: "incomplete" })
    }
  })
  return issues
}
