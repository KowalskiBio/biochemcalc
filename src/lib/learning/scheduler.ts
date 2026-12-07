/**
 * A small, explainable Leitner-style review scheduler for the two learning
 * sections ("calculations" and "biomolecules").
 *
 * Design rules:
 * - Pure: every function receives the current time (`now`) and never reads the
 *   clock, storage, or the network. Same input always produces the same output.
 * - Serializable: review state is plain data with ISO 8601 date strings, so it
 *   can be persisted as JSON next to the item it belongs to.
 * - Defensive: malformed dates never throw. A state with an unreadable
 *   `dueAt`, or a read performed with an unreadable `now`, is treated as due
 *   immediately (better one extra review than a silently skipped one). Writes
 *   with an unreadable `now` fall back to the Unix epoch so they stay
 *   deterministic and the item becomes due on any real clock.
 * - Opaque context: an item may carry a `context` record (template id, topic,
 *   prompt, ...). The scheduler never reads or mutates it.
 */

/** The two places a reviewable item can come from. */
export type Section = "calculations" | "biomolecules"

/** Stable caller-defined identity of an item inside its section. */
export type ItemKey = string

/** Opaque per-item data carried through the scheduler untouched. */
export type ReviewContext = Readonly<Record<string, unknown>>

/** Anything a caller may use to express a point in time. */
export type DateInput = Date | number | string

/**
 * Leitner box state for one item.
 *
 * `dueAt` and `lastAnsweredAt` are ISO 8601 strings (or null before the first
 * answer). `intervalDays` is the current box size; `successStreak` counts
 * consecutive correct answers. `lastCorrect` is null until the first answer.
 */
export interface ReviewState {
  readonly dueAt: string
  readonly intervalDays: number
  readonly successStreak: number
  readonly lastCorrect: boolean | null
  readonly lastAnsweredAt: string | null
}

/** A reviewable item plus the state the scheduler needs for it. */
export interface ReviewItem<Context extends ReviewContext = ReviewContext> {
  readonly section: Section
  readonly itemKey: ItemKey
  readonly context: Context
  readonly state: ReviewState
}

/** Counts for a dashboard/summary line. */
export interface ReviewSummary {
  readonly due: number
  readonly total: number
  readonly mastered: number
}

/** Milliseconds in one day. */
export const DAY_MS = 24 * 60 * 60 * 1000

/** Wrong answers come back after this many minutes. */
export const WRONG_ANSWER_DELAY_MINUTES = 10

/** Wrong answers come back after this many milliseconds. */
export const WRONG_ANSWER_DELAY_MS = WRONG_ANSWER_DELAY_MINUTES * 60 * 1000

/**
 * Box sizes in days. The nth consecutive correct answer moves the item to
 * `REVIEW_INTERVAL_DAYS[n - 1]`; beyond the last box the interval stays at 35
 * days while the success streak keeps growing.
 */
export const REVIEW_INTERVAL_DAYS = [1, 3, 7, 16, 35] as const

/** The largest box: reaching it means the item counts as mastered. */
export const MASTERED_INTERVAL_DAYS = REVIEW_INTERVAL_DAYS[REVIEW_INTERVAL_DAYS.length - 1]

/** A full run through every box also counts as mastered. */
export const MASTERED_SUCCESS_STREAK = REVIEW_INTERVAL_DAYS.length

/** ECMAScript's maximum valid Date value (8.64e15 ms either side of epoch). */
const MAX_DATE_MS = 8_640_000_000_000_000

function toTimestamp(value: DateInput): number {
  if (value instanceof Date) {
    return value.getTime()
  }
  if (typeof value === "number") {
    return value
  }
  if (typeof value === "string") {
    return Date.parse(value)
  }
  return Number.NaN
}

function isValidTimestamp(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) <= MAX_DATE_MS
}

/**
 * Normalize a caller-provided `now` for write operations. Invalid values fall
 * back to the Unix epoch, keeping writes deterministic and making the item due
 * on any real clock rather than losing the review.
 */
function normalizeNow(now: DateInput): number {
  const timestamp = toTimestamp(now)
  return isValidTimestamp(timestamp) ? timestamp : 0
}

function toIso(timestamp: number): string {
  return new Date(timestamp).toISOString()
}

function normalizeCount(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
}

/**
 * Box size (in days) after `successStreak` consecutive correct answers.
 * Returns 0 before any success; caps at 35 days once the last box is reached.
 */
export function intervalDaysForStreak(successStreak: number): number {
  const streak = normalizeCount(successStreak)
  if (streak === 0) {
    return 0
  }
  const index = Math.min(streak, REVIEW_INTERVAL_DAYS.length) - 1
  return REVIEW_INTERVAL_DAYS[index]
}

/** Create the state for a never-answered item: due immediately, box 0. */
export function createReviewState(now: DateInput): ReviewState {
  return {
    dueAt: toIso(normalizeNow(now)),
    intervalDays: 0,
    successStreak: 0,
    lastCorrect: null,
    lastAnsweredAt: null,
  }
}

/**
 * Apply one answer to an existing state.
 *
 * - Wrong: back to box 0, due in 10 minutes, success streak reset.
 * - Correct: advance one box (1, 3, 7, 16, 35 days, then stay at 35) and
 *   extend the success streak.
 *
 * The input state is not mutated.
 */
export function updateReviewState(
  state: ReviewState,
  correct: boolean,
  now: DateInput,
): ReviewState {
  const nowMs = normalizeNow(now)
  const lastAnsweredAt = toIso(nowMs)

  if (!correct) {
    return {
      dueAt: toIso(nowMs + WRONG_ANSWER_DELAY_MS),
      intervalDays: 0,
      successStreak: 0,
      lastCorrect: false,
      lastAnsweredAt,
    }
  }

  const successStreak = normalizeCount(state.successStreak) + 1
  const intervalDays = intervalDaysForStreak(successStreak)
  return {
    dueAt: toIso(nowMs + intervalDays * DAY_MS),
    intervalDays,
    successStreak,
    lastCorrect: true,
    lastAnsweredAt,
  }
}

/**
 * Convenience for the common flow: create state on the first answer, otherwise
 * update the stored state.
 */
export function recordReviewAnswer(
  state: ReviewState | null | undefined,
  correct: boolean,
  now: DateInput,
): ReviewState {
  return updateReviewState(state ?? createReviewState(now), correct, now)
}

/**
 * Whether an item should be reviewed at `now`.
 *
 * An unreadable `dueAt` or `now` counts as due so a broken date cannot hide an
 * item from the queue.
 */
export function isDue(state: ReviewState, now: DateInput): boolean {
  const dueAt = toTimestamp(state.dueAt)
  const nowMs = toTimestamp(now)
  if (!isValidTimestamp(dueAt) || !isValidTimestamp(nowMs)) {
    return true
  }
  return dueAt <= nowMs
}

/** Whether an item has reached the top box (or a full correct run). */
export function isMastered(state: ReviewState): boolean {
  return (
    normalizeCount(state.intervalDays) >= MASTERED_INTERVAL_DAYS ||
    normalizeCount(state.successStreak) >= MASTERED_SUCCESS_STREAK
  )
}

/** Due items, preserving the caller's order. */
export function getDueItems<Item extends ReviewItem>(
  items: readonly Item[],
  now: DateInput,
): Item[] {
  return items.filter((item) => isDue(item.state, now))
}

function compareText(a: string, b: string): number {
  if (a < b) {
    return -1
  }
  if (a > b) {
    return 1
  }
  return 0
}

function dueSortKey(state: ReviewState): number {
  const dueAt = toTimestamp(state.dueAt)
  return isValidTimestamp(dueAt) ? dueAt : Number.NEGATIVE_INFINITY
}

/**
 * Deterministic queue order: earliest due first, then section, then item key
 * (both by code point, so the order does not depend on locale). Items with an
 * unreadable `dueAt` sort first because they are treated as due immediately.
 *
 * The input array is not mutated.
 */
export function sortDueItems<Item extends ReviewItem>(items: readonly Item[]): Item[] {
  return [...items].sort((a, b) => {
    const aDue = dueSortKey(a.state)
    const bDue = dueSortKey(b.state)
    if (aDue < bDue) {
      return -1
    }
    if (aDue > bDue) {
      return 1
    }
    const bySection = compareText(a.section, b.section)
    if (bySection !== 0) {
      return bySection
    }
    return compareText(a.itemKey, b.itemKey)
  })
}

/** Due items in deterministic queue order. */
export function getDueItemsSorted<Item extends ReviewItem>(
  items: readonly Item[],
  now: DateInput,
): Item[] {
  return sortDueItems(getDueItems(items, now))
}

/** Summarize a list of states. */
export function summarizeReviewStates(
  states: readonly ReviewState[],
  now: DateInput,
): ReviewSummary {
  let due = 0
  let mastered = 0
  for (const state of states) {
    if (isDue(state, now)) {
      due += 1
    }
    if (isMastered(state)) {
      mastered += 1
    }
  }
  return { due, total: states.length, mastered }
}

/** Summarize a list of items. */
export function summarizeReviewItems(items: readonly ReviewItem[], now: DateInput): ReviewSummary {
  let due = 0
  let mastered = 0
  for (const item of items) {
    if (isDue(item.state, now)) {
      due += 1
    }
    if (isMastered(item.state)) {
      mastered += 1
    }
  }
  return { due, total: items.length, mastered }
}
