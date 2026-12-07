import type {
  PracticeQuestion,
  StartTestInput,
  TestAnswer,
  TestResults,
  TestReviewItem,
  TestSessionView,
} from "@/lib/types"

/**
 * Everything needed to survive a reload in the middle of a fixed test: the
 * server session and its questions, the student's unsubmitted answers, the
 * measured clock offset, and (after finishing) the results/review payload.
 * Stored per account on this device; never sent anywhere.
 */
export interface StoredTestRun {
  session: TestSessionView
  input?: StartTestInput
  answers: Record<string, TestAnswer>
  /** Server clock minus device clock, measured when the session arrived. */
  clockOffsetMs?: number
  results?: TestResults
  review?: TestReviewItem[]
  /**
   * The first answer sent for each attempt. Usually this is also the answer
   * in `answers`; it matters when a response is lost, the student edits the
   * question, and a retry then reports that the server already graded the
   * original submission. The review must show that original answer.
   */
  submittedAnswers?: Record<string, TestAnswer>
  /**
   * Attempts the server has already graded, even when the verdict itself was
   * lost. They stay locked across reloads; the review may only know that the
   * original answer counted, not whether it was correct.
   */
  gradedAttemptIds?: string[]
  /** Submissions that failed and need an explicit retry or waiver. */
  failedAttemptIds?: string[]
  /** Why each submission failed, so a reload can still explain the retry. */
  failures?: { attemptId: string; message: string }[]
}

const KEY_PREFIX = "biocal:calculations:test-run:v1:"

function key(userId: string): string {
  return `${KEY_PREFIX}${userId}`
}

function safeStorage(storage?: Storage): Storage | null {
  if (storage) return storage
  try {
    return typeof localStorage === "undefined" ? null : localStorage
  } catch {
    return null
  }
}

function isRun(value: unknown): value is StoredTestRun {
  if (typeof value !== "object" || value === null) return false
  const run = value as Partial<StoredTestRun>
  return (
    typeof run.session === "object" &&
    run.session !== null &&
    typeof (run.session as TestSessionView).sessionId === "string" &&
    Array.isArray((run.session as TestSessionView).questions) &&
    typeof run.answers === "object" &&
    run.answers !== null
  )
}

export function loadTestRun(
  userId: string | null | undefined,
  storage?: Storage,
): StoredTestRun | null {
  const store = safeStorage(storage)
  if (!userId || !store) return null
  try {
    const raw = store.getItem(key(userId))
    if (!raw) return null
    const parsed: unknown = JSON.parse(raw)
    return isRun(parsed) ? parsed : null
  } catch {
    return null
  }
}

export function saveTestRun(
  userId: string | null | undefined,
  run: StoredTestRun,
  storage?: Storage,
): void {
  const store = safeStorage(storage)
  if (!userId || !store) return
  try {
    store.setItem(key(userId), JSON.stringify(run))
  } catch {
    // Quota/private mode: the in-memory session keeps working.
  }
}

export function clearTestRun(userId: string | null | undefined, storage?: Storage): void {
  const store = safeStorage(storage)
  if (!userId || !store) return
  try {
    store.removeItem(key(userId))
  } catch {
    // Nothing to do.
  }
}

/** Draft answers belong to their session, not to a newer test. */
export function answersForRun(
  run: StoredTestRun | null,
  sessionId: string | undefined,
): Record<string, TestAnswer> {
  if (!run || run.session.sessionId !== sessionId) return {}
  return run.answers
}

export function questionById(
  questions: readonly PracticeQuestion[],
  attemptId: string,
): PracticeQuestion | undefined {
  return questions.find((question) => question.attemptId === attemptId)
}
