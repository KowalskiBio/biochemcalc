import type {
  Biomolecule,
  PeptidovkaTest,
  PeptidovkaTestAttemptSummary,
} from "@/lib/biomolecules-api"
import { regradePeptidovkaAttempt } from "@/lib/peptides/test"
import type { StudentAnalytics, TestAnalytics } from "./biomolecule-analytics"

export interface PeptidovkaAnalyticsSource {
  test: PeptidovkaTest
  attempts: readonly PeptidovkaTestAttemptSummary[]
}

export interface PeptidovkaOverviewAnalytics {
  /** Every attempt row, including unsubmitted drafts. */
  attempts: number
  /** Attempts the student actually finished. */
  submitted: number
  /** Submitted attempts that can still be regraded against the library. */
  verifiable: number
  correct: number
  total: number
  byTest: TestAnalytics[]
  students: StudentAnalytics[]
}

function rate(value: { correct: number; total: number }): number {
  return value.total === 0 ? 0 : value.correct / value.total
}

/** Weakest first; on equal rate, the more-answered row first. */
function byWeakness(
  a: { correct: number; total: number },
  b: { correct: number; total: number },
): number {
  return rate(a) - rate(b) || b.total - a.total
}

/**
 * Section-wide Peptidovka analytics. Each submitted attempt is regraded from
 * its server-issued seed and typed answers, so teacher statistics never trust
 * the score claimed by the browser.
 */
export function aggregatePeptidovkaTests(
  sources: readonly PeptidovkaAnalyticsSource[],
  molecules: readonly Biomolecule[],
): PeptidovkaOverviewAnalytics {
  const students = new Map<string, StudentAnalytics>()
  const byTest: TestAnalytics[] = []
  let attempts = 0
  let submitted = 0
  let verifiable = 0
  let correct = 0
  let total = 0

  for (const source of sources) {
    let testCorrect = 0
    let testTotal = 0
    let testSubmitted = 0
    let testVerifiable = 0

    for (const attempt of source.attempts) {
      attempts += 1
      if (attempt.submittedAt === null) continue
      submitted += 1
      testSubmitted += 1

      const regraded = regradePeptidovkaAttempt(
        source.test,
        attempt.seed,
        attempt.detailJson,
        molecules,
      )
      if (regraded === null) continue
      verifiable += 1
      testVerifiable += 1
      correct += regraded.correct
      total += regraded.total
      testCorrect += regraded.correct
      testTotal += regraded.total

      const student = students.get(attempt.userId) ?? {
        userId: attempt.userId,
        username: attempt.username,
        correct: 0,
        total: 0,
      }
      student.correct += regraded.correct
      student.total += regraded.total
      students.set(attempt.userId, student)
    }

    if (testSubmitted > 0) {
      byTest.push({
        testId: source.test.id,
        title: source.test.title,
        submitted: testSubmitted,
        verifiable: testVerifiable,
        correct: testCorrect,
        total: testTotal,
      })
    }
  }

  return {
    attempts,
    submitted,
    verifiable,
    correct,
    total,
    byTest: byTest.sort((a, b) => byWeakness(a, b) || a.title.localeCompare(b.title, "cs")),
    students: [...students.values()].sort(
      (a, b) => byWeakness(a, b) || a.username.localeCompare(b.username, "cs"),
    ),
  }
}
