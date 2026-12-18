import type { QuizMode, QuizQuestion } from "@/lib/molecules/quiz"

/** One answered question, kept exactly as the student saw it. */
export interface RecordedBiomoleculeAnswer {
  question: QuizQuestion
  /** The option key chosen in easy mode; null for a skipped/open answer. */
  selectedKey: string | null
  correct: boolean
}

export interface BiomoleculeResponseEntry {
  id: string
  completedAt: string
  categorySlug: string
  /** Leaderboard scope captured at the time (topic slug for "all" runs). */
  scope: string
  categoryName: string
  mode: QuizMode
  correct: number
  total: number
  answers: RecordedBiomoleculeAnswer[]
}

const KEY_PREFIX = "biocal:biomolecules:responses:v1:"
/** Keep the most recent sessions; localStorage is not an archive. */
const MAX_ENTRIES = 20

function storageKey(userId: string): string {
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

function isEntry(value: unknown): value is BiomoleculeResponseEntry {
  if (typeof value !== "object" || value === null) return false
  const entry = value as Partial<BiomoleculeResponseEntry>
  return (
    typeof entry.id === "string" &&
    typeof entry.completedAt === "string" &&
    typeof entry.categorySlug === "string" &&
    typeof entry.categoryName === "string" &&
    (entry.scope === undefined || typeof entry.scope === "string") &&
    (entry.mode === "easy" || entry.mode === "hard") &&
    typeof entry.correct === "number" &&
    typeof entry.total === "number" &&
    Array.isArray(entry.answers)
  )
}

/** Most recent first. Corrupt or foreign data is ignored, never thrown. */
export function loadResponseHistory(
  userId: string | null | undefined,
  storage?: Storage,
): BiomoleculeResponseEntry[] {
  const store = safeStorage(storage)
  if (!userId || !store) return []
  try {
    const raw = store.getItem(storageKey(userId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter(isEntry) : []
  } catch {
    return []
  }
}

/**
 * Prepend a finished session, deduplicate by id, and cap the list. Returns
 * the persisted list so a caller can update state without rereading.
 */
export function appendResponseHistory(
  userId: string | null | undefined,
  entry: BiomoleculeResponseEntry,
  storage?: Storage,
): BiomoleculeResponseEntry[] {
  const existing = loadResponseHistory(userId, storage)
  const next = [entry, ...existing.filter((item) => item.id !== entry.id)].slice(0, MAX_ENTRIES)
  const store = safeStorage(storage)
  if (userId && store) {
    try {
      store.setItem(storageKey(userId), JSON.stringify(next))
    } catch {
      // Quota/private mode: the session still counts in memory.
    }
  }
  return next
}

export function clearResponseHistory(userId: string | null | undefined, storage?: Storage): void {
  const store = safeStorage(storage)
  if (!userId || !store) return
  try {
    store.removeItem(storageKey(userId))
  } catch {
    // Nothing to do.
  }
}

/** The questions a student got wrong, ready to be replayed as a session. */
export function missedQuestions(entry: BiomoleculeResponseEntry): QuizQuestion[] {
  return entry.answers.filter((answer) => !answer.correct).map((answer) => answer.question)
}
