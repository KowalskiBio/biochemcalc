import type {
  Biomolecule,
  BiomoleculeTest,
  BiomoleculeTestAttemptSummary,
} from "@/lib/biomolecules-api"
import type { QuizMolecule, QuizQuestion, QuizQuestionType } from "@/lib/molecules/quiz"
import { regradeTestAttempt } from "@/lib/molecules/test"

export interface AnalyticsFraction {
  correct: number
  total: number
}

export interface TypeAnalytics extends AnalyticsFraction {
  type: QuizQuestionType
}

export interface MoleculeAnalytics extends AnalyticsFraction {
  moleculeId: string
  name: string
}

export interface ConfusionAnalytics {
  type: QuizQuestionType
  selectedKey: string
  selectedName: string
  correctKey: string
  correctName: string
  count: number
}

export interface StudentAnalytics extends AnalyticsFraction {
  userId: string
  username: string
}

export interface TestAnalytics extends AnalyticsFraction {
  testId: string
  title: string
  submitted: number
  verifiable: number
}

export interface BiomoleculeTestAnalyticsSource {
  test: AnalyticsTest & Pick<BiomoleculeTest, "id" | "title">
  attempts: readonly BiomoleculeTestAttemptSummary[]
}

export interface BiomoleculeAnalytics {
  /** Every attempt row, including unsubmitted drafts. */
  attempts: number
  /** Attempts the student actually finished. */
  submitted: number
  /** Submitted attempts that can still be regraded against the library. */
  verifiable: number
  correct: number
  total: number
  byType: TypeAnalytics[]
  byMolecule: MoleculeAnalytics[]
  confusions: ConfusionAnalytics[]
  students: StudentAnalytics[]
}

export interface BiomoleculeOverviewAnalytics extends BiomoleculeAnalytics {
  /** One row per test with at least one submission in the selected range. */
  byTest: TestAnalytics[]
}

type AnalyticsTest = Pick<
  BiomoleculeTest,
  "categorySlugs" | "moleculeIds" | "questionTypes" | "questionCount"
>

function fraction(map: Map<string, AnalyticsFraction>, key: string): AnalyticsFraction {
  const existing = map.get(key)
  if (existing) return existing
  const created = { correct: 0, total: 0 }
  map.set(key, created)
  return created
}

function correctOption(question: QuizQuestion) {
  return question.options.find((option) => option.correct)
}

/**
 * The quiz engine's molecule shape, rebuilt from the teacher's library. Used
 * only to resolve ids to display names in the report; regrading itself uses
 * the canonical adapter inside `regradeTestAttempt`.
 */
function quizPool(molecules: readonly Biomolecule[]): QuizMolecule[] {
  return molecules.map((molecule) => ({
    id: molecule.slug,
    name: molecule.name,
    smiles: molecule.smiles,
    categorySlug: molecule.categorySlug,
    oneLetter: molecule.traits.oneLetter,
  }))
}

function optionName(question: QuizQuestion, key: string | null, pool: readonly QuizMolecule[]) {
  if (key === null) return "—"
  const option = question.options.find((candidate) => candidate.key === key)
  if (!option) return key
  const molecule = pool.find((candidate) => candidate.id === option.moleculeId)
  return molecule?.name ?? key
}

function rate(fraction: AnalyticsFraction): number {
  return fraction.total === 0 ? 0 : fraction.correct / fraction.total
}

/** Weakest first; on equal rate, the more-answered bucket first. */
function byWeakness(a: AnalyticsFraction, b: AnalyticsFraction): number {
  return rate(a) - rate(b) || b.total - a.total
}

/**
 * Aggregate regraded per-question rows from every submitted attempt. Attempts
 * that cannot be verified against the current molecule library are counted in
 * `submitted` but not `verifiable`, so a class report never silently hides
 * the fact that some submissions no longer match the material.
 */
export function aggregateBiomoleculeAttempts(
  test: AnalyticsTest,
  attempts: readonly BiomoleculeTestAttemptSummary[],
  molecules: Biomolecule[],
): BiomoleculeAnalytics {
  const byType = new Map<QuizQuestionType, AnalyticsFraction>()
  const byMolecule = new Map<string, AnalyticsFraction>()
  const confusions = new Map<string, ConfusionAnalytics>()
  const students = new Map<string, StudentAnalytics>()
  const pool = quizPool(molecules)
  let correct = 0
  let total = 0
  let submitted = 0
  let verifiable = 0

  for (const attempt of attempts) {
    if (attempt.submittedAt === null) continue
    submitted += 1
    const regraded = regradeTestAttempt(test, attempt.seed, attempt.detailJson, molecules)
    if (regraded === null) continue
    verifiable += 1
    correct += regraded.correct
    total += regraded.total

    const student = students.get(attempt.userId) ?? {
      userId: attempt.userId,
      username: attempt.username,
      correct: 0,
      total: 0,
    }
    student.correct += regraded.correct
    student.total += regraded.total
    students.set(attempt.userId, student)

    for (const row of regraded.rows) {
      const type = fraction(byType, row.question.type)
      type.total += 1
      if (row.correct) type.correct += 1

      const target = fraction(byMolecule, row.question.targetId)
      target.total += 1
      if (row.correct) target.correct += 1

      if (row.correct) continue
      const expected = correctOption(row.question)
      const selected = row.question.options.find((option) => option.key === row.selectedKey)
      // Option keys (A/B/C…) repeat across questions; group by the actual
      // selected and expected molecules so class-wide confusions never merge
      // two different pairs that happened to use the same letters.
      const key = `${row.question.type}\u0000${selected?.moleculeId ?? row.selectedKey ?? ""}\u0000${expected?.moleculeId ?? expected?.key ?? ""}`
      const existing = confusions.get(key)
      if (existing) {
        existing.count += 1
      } else {
        confusions.set(key, {
          type: row.question.type,
          selectedKey: row.selectedKey ?? "",
          selectedName: optionName(row.question, row.selectedKey, pool),
          correctKey: expected?.key ?? "",
          correctName: optionName(row.question, expected?.key ?? null, pool),
          count: 1,
        })
      }
    }
  }

  const nameOf = (id: string) => pool.find((molecule) => molecule.id === id)?.name ?? id

  return {
    attempts: attempts.length,
    submitted,
    verifiable,
    correct,
    total,
    byType: [...byType]
      .map(([type, value]) => ({ type, ...value }))
      .sort((a, b) => byWeakness(a, b) || a.type.localeCompare(b.type)),
    byMolecule: [...byMolecule]
      .map(([moleculeId, value]) => ({ moleculeId, name: nameOf(moleculeId), ...value }))
      .sort((a, b) => byWeakness(a, b) || a.name.localeCompare(b.name)),
    confusions: [...confusions.values()].sort(
      (a, b) => b.count - a.count || a.selectedName.localeCompare(b.selectedName),
    ),
    students: [...students.values()].sort(
      (a, b) => byWeakness(a, b) || a.username.localeCompare(b.username),
    ),
  }
}

/**
 * Section-wide variant of `aggregateBiomoleculeAttempts`. Each test is
 * regraded independently (its own seed and material snapshot semantics), then
 * the verified rows are merged into class-level type/molecule/student tables.
 */
export function aggregateBiomoleculeTests(
  sources: readonly BiomoleculeTestAnalyticsSource[],
  molecules: Biomolecule[],
): BiomoleculeOverviewAnalytics {
  const byType = new Map<QuizQuestionType, AnalyticsFraction>()
  const byMolecule = new Map<string, AnalyticsFraction>()
  const confusions = new Map<string, ConfusionAnalytics>()
  const students = new Map<string, StudentAnalytics>()
  const byTest: TestAnalytics[] = []
  let attempts = 0
  let submitted = 0
  let verifiable = 0
  let correct = 0
  let total = 0

  const addFraction = (
    map: Map<string, AnalyticsFraction>,
    key: string,
    value: AnalyticsFraction,
  ) => {
    const target = fraction(map, key)
    target.correct += value.correct
    target.total += value.total
  }

  for (const source of sources) {
    const part = aggregateBiomoleculeAttempts(source.test, source.attempts, molecules)
    attempts += part.attempts
    submitted += part.submitted
    verifiable += part.verifiable
    correct += part.correct
    total += part.total

    if (part.submitted > 0) {
      byTest.push({
        testId: source.test.id,
        title: source.test.title,
        submitted: part.submitted,
        verifiable: part.verifiable,
        correct: part.correct,
        total: part.total,
      })
    }

    for (const row of part.byType) addFraction(byType, row.type, row)
    for (const row of part.byMolecule) addFraction(byMolecule, row.moleculeId, row)

    for (const row of part.students) {
      const existing = students.get(row.userId)
      if (existing) {
        existing.correct += row.correct
        existing.total += row.total
      } else {
        students.set(row.userId, { ...row })
      }
    }

    for (const row of part.confusions) {
      const key = `${row.type}\u0000${row.selectedName}\u0000${row.correctName}`
      const existing = confusions.get(key)
      if (existing) {
        existing.count += row.count
      } else {
        confusions.set(key, { ...row })
      }
    }
  }

  const nameOf = (id: string) => molecules.find((molecule) => molecule.slug === id)?.name ?? id

  return {
    attempts,
    submitted,
    verifiable,
    correct,
    total,
    byType: [...byType]
      .map(([type, value]) => ({ type, ...value }))
      .sort((a, b) => byWeakness(a, b) || a.type.localeCompare(b.type)),
    byMolecule: [...byMolecule]
      .map(([moleculeId, value]) => ({ moleculeId, name: nameOf(moleculeId), ...value }))
      .sort((a, b) => byWeakness(a, b) || a.name.localeCompare(b.name)),
    confusions: [...confusions.values()].sort(
      (a, b) => b.count - a.count || a.selectedName.localeCompare(b.selectedName),
    ),
    students: [...students.values()].sort(
      (a, b) => byWeakness(a, b) || a.username.localeCompare(b.username),
    ),
    byTest: byTest.sort((a, b) => byWeakness(a, b) || a.title.localeCompare(b.title, "cs")),
  }
}

/** CSV cell escaping shared by the teacher exports. */
export function csvCell(value: string | number): string {
  const text = String(value)
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(rows: readonly (readonly (string | number)[])[]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n")
}

/**
 * Trigger a browser download of a CSV file. A BOM is prepended so Excel
 * reads UTF-8 diacritics correctly, and the MIME type is `text/csv`.
 */
export function downloadCsvFile(
  filename: string,
  rows: readonly (readonly (string | number)[])[],
): void {
  const blob = new Blob([`\uFEFF${toCsv(rows)}`], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  URL.revokeObjectURL(url)
}

export function percent(correct: number, total: number): string {
  return total === 0 ? "—" : `${Math.round((correct / total) * 100)} %`
}
