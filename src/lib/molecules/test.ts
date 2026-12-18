// Teacher-created biomolecules tests – the client-side generation glue.
//
// A test stores a SNAPSHOT of the material it was built from (category slugs +
// molecule ids) and the question types it wants. This module turns that
// snapshot into a quiz session with the shared engine. It is pure: no React,
// no network – the run page passes in the already-loaded molecule data.
//
// Notes for the UI lane:
// - Monochrome and easy/hard `mode` are NOT generation concerns. v1 tests are
//   easy-mode multiple choice; the run page handles the display (monochrome)
//   and any later difficulty wiring.
// - When the stored material no longer produces a generatable type, the
//   helpers return null / empty so the run page can show "material changed".

import type { Biomolecule } from "@/lib/biomolecules-api"
import { fnv1a } from "@/lib/fnv1a"
import { getMergedQuizConfig } from "@/lib/molecules/quiz/category-quiz"
import {
  ALL_QUIZ_TYPES,
  type CharacteristicDef,
  type GenerateQuizConfig,
  generatableQuizTypes,
  generateQuizSession,
  isQuizTargetEligible,
  type QuizMolecule,
  type QuizPair,
  type QuizQuestion,
  type QuizQuestionType,
} from "@/lib/molecules/quiz/question-generator"

/**
 * Structural copy of the server-lane `BiomoleculeTest` contract. Defined here
 * (rather than imported) so this pure module lands before `biomolecules-api.ts`
 * grows the type; the fields mirror the pinned contract exactly, so the server
 * type is assignable both ways once it exists.
 */
export interface BiomoleculeTest {
  id: string
  title: string
  categorySlugs: string[]
  moleculeIds: string[]
  questionTypes: string[]
  questionCount: number
  questionSet: "fixed" | "random"
  monochrome: boolean
  availableFrom: string
  availableTo: string
  seed: number
  createdAt: string
}

/** The generatable material a test resolves to, adapted for the quiz engine. */
export interface TestQuestionPool {
  molecules: QuizMolecule[]
  characteristics?: CharacteristicDef[]
}

const ALL_TYPES = new Set<string>(ALL_QUIZ_TYPES)

function isQuizQuestionType(value: string): value is QuizQuestionType {
  return ALL_TYPES.has(value)
}

/**
 * The molecules a test is allowed to quiz, in the test's SNAPSHOT order.
 *
 * `moleculeIds` is authoritative when non-empty: ids are looked up in that
 * order and unknown ids are skipped, then the result is restricted to the
 * test's categories. An empty `moleculeIds` is the legacy/edge case and falls
 * back to filtering the loaded library by category only (preserving its order).
 */
export function resolveTestScope(
  test: Pick<BiomoleculeTest, "categorySlugs" | "moleculeIds">,
  molecules: Biomolecule[],
): Biomolecule[] {
  const categories = new Set(test.categorySlugs)
  const inCategory = (molecule: Biomolecule): boolean => categories.has(molecule.categorySlug)

  if (test.moleculeIds.length === 0) {
    return molecules.filter(inCategory)
  }

  const byId = new Map(molecules.map((molecule) => [molecule.id, molecule]))
  const scope: Biomolecule[] = []
  for (const id of test.moleculeIds) {
    const molecule = byId.get(id)
    if (molecule !== undefined && inCategory(molecule)) {
      scope.push(molecule)
    }
  }
  return scope
}

/**
 * Build the merged quiz pool for a test: the resolved snapshot grouped by the
 * test's category slugs, each group adapted by its own category adapter, then
 * merged and re-qualified exactly like `getMergedQuizConfig` does for the
 * topic-wide quiz. Returns null when the snapshot resolves to nothing (the
 * categories/molecules were deleted or moved away).
 */
export function testQuestionPool(
  test: Pick<BiomoleculeTest, "categorySlugs" | "moleculeIds">,
  molecules: Biomolecule[],
): TestQuestionPool | null {
  const scope = resolveTestScope(test, molecules)
  if (scope.length === 0) {
    return null
  }

  // Keep the test's category order (and dedupe) so per-category quiz letters and
  // distractor classes survive the merge. Only categories that still hold
  // scoped molecules contribute an entry.
  const entries: { categoryId: string; molecules: Biomolecule[] }[] = []
  const seen = new Set<string>()
  for (const categoryId of test.categorySlugs) {
    if (seen.has(categoryId)) continue
    seen.add(categoryId)
    const categoryMolecules = scope.filter((molecule) => molecule.categorySlug === categoryId)
    if (categoryMolecules.length > 0) {
      entries.push({ categoryId, molecules: categoryMolecules })
    }
  }

  const config = getMergedQuizConfig(entries)
  if (config === undefined) {
    return null
  }
  return { molecules: config.molecules, characteristics: config.characteristics }
}

/**
 * The test's requested types that this material can still generate, in the
 * test's stored order. A teacher test may lose types when its material changes
 * (e.g. the last molecule with a quiz letter is removed).
 */
export function generatableTestTypes(
  molecules: QuizMolecule[],
  characteristics: CharacteristicDef[] | undefined,
  types: readonly string[],
): QuizQuestionType[] {
  const generatable = new Set<QuizQuestionType>(generatableQuizTypes(molecules, characteristics))
  const result: QuizQuestionType[] = []
  const seen = new Set<string>()
  for (const type of types) {
    if (seen.has(type) || !isQuizQuestionType(type) || !generatable.has(type)) {
      continue
    }
    seen.add(type)
    result.push(type)
  }
  return result
}

/**
 * Every generatable (molecule × type) pair for the test, in pool order. This is
 * the exhaustive "all questions" enumeration, consumed by the engine's
 * `pairs` mode.
 */
export function enumerateTestPairs(
  molecules: QuizMolecule[],
  characteristics: CharacteristicDef[] | undefined,
  types: readonly string[],
): QuizPair[] {
  const generatable = generatableTestTypes(molecules, characteristics, types)
  const pairs: QuizPair[] = []
  for (const molecule of molecules) {
    for (const type of generatable) {
      if (isQuizTargetEligible(type, molecule)) pairs.push({ molecule, type })
    }
  }
  return pairs
}

/** The number of generatable (molecule × type) pairs – the UI's "all" display. */
export function testPairCount(
  molecules: QuizMolecule[],
  characteristics: CharacteristicDef[] | undefined,
  types: readonly string[],
): number {
  return enumerateTestPairs(molecules, characteristics, types).length
}

/**
 * Generate one attempt's session end-to-end:
 * resolve the snapshot → intersect the stored types with what is generatable →
 * build the engine config with `attemptSeed`.
 *
 * When the requested count covers the whole pair set (`questionCount >=
 * pairCount`) the explicit pairs are passed, so the engine treats it as an
 * exhaustive "all questions" draw instead of independently sampling type and
 * target. Otherwise the plain type+count queues are used.
 *
 * Returns null when the material can no longer generate any stored type (the
 * run page shows "material changed"). Display concerns (monochrome, difficulty)
 * are intentionally out of scope.
 */
export function generateTestSession(
  test: Pick<BiomoleculeTest, "categorySlugs" | "moleculeIds" | "questionTypes" | "questionCount">,
  attemptSeed: number,
  molecules: Biomolecule[],
): QuizQuestion[] | null {
  const pool = testQuestionPool(test, molecules)
  if (pool === null) {
    return null
  }

  const types = generatableTestTypes(pool.molecules, pool.characteristics, test.questionTypes)
  if (types.length === 0) {
    return null
  }

  const pairs = enumerateTestPairs(pool.molecules, pool.characteristics, types)
  const config: GenerateQuizConfig = {
    types,
    questionCount: test.questionCount,
    seed: attemptSeed,
    characteristics: pool.characteristics,
  }
  if (pairs.length > 0 && test.questionCount >= pairs.length) {
    config.pairs = pairs
  }

  return generateQuizSession(pool.molecules, config)
}

/** Tag a generated batch with the ids submitted answers are matched by. */
export function tagTestQuestions(questions: QuizQuestion[], attemptSeed: number): QuizQuestion[] {
  return questions.map((question, index) => ({ ...question, uid: `${attemptSeed}-${index}` }))
}

/**
 * Generate the exact batch used by both a live run and a reopened review.
 * Keeping generation and UID tagging together prevents stored selections from
 * becoming unmatchable on the review path.
 */
export function generateTaggedTestSession(
  test: Pick<BiomoleculeTest, "categorySlugs" | "moleculeIds" | "questionTypes" | "questionCount">,
  attemptSeed: number,
  molecules: Biomolecule[],
): QuizQuestion[] | null {
  const questions = generateTestSession(test, attemptSeed, molecules)
  return questions === null ? null : tagTestQuestions(questions, attemptSeed)
}

/**
 * Content hashes of a batch: everything the student reads (prompt, option
 * names, letters and structures) plus what counts as correct. `pool` is the
 * quiz pool (`testQuestionPool`), whose ids the options refer to.
 */
function fingerprintBatch(
  questions: readonly QuizQuestion[],
  pool: readonly QuizMolecule[],
  renderingFields: boolean,
): string[] {
  const byId = new Map(pool.map((molecule) => [molecule.id, molecule]))
  return questions.map((question) =>
    fnv1a(
      JSON.stringify([
        question.type,
        question.prompt.kind,
        question.prompt.text,
        question.prompt.smiles ?? "",
        question.prompt.predicate ?? "",
        ...(renderingFields
          ? [
              question.prompt.orientationDeg ?? 0,
              question.prompt.projection ?? null,
              question.prompt.haworth ?? true,
              question.prompt.fischer ?? true,
            ]
          : []),
        question.options.map((option) => [
          option.key,
          option.correct,
          option.display,
          option.smiles ?? "",
          byId.get(option.moleculeId)?.name ?? "",
          byId.get(option.moleculeId)?.oneLetter ?? "",
          ...(renderingFields
            ? [
                option.orientationDeg ?? 0,
                option.projection ?? null,
                option.haworth ?? true,
                option.fischer ?? true,
              ]
            : []),
        ]),
      ]),
    ),
  )
}

export function questionFingerprints(
  questions: readonly QuizQuestion[],
  pool: readonly QuizMolecule[],
): string[] {
  return fingerprintBatch(questions, pool, true)
}

/** Pre-rendering-field hashes, accepted only to keep older attempts reviewable. */
function legacyQuestionFingerprints(
  questions: readonly QuizQuestion[],
  pool: readonly QuizMolecule[],
): string[] {
  return fingerprintBatch(questions, pool, false)
}

/** True when a stored batch matches either the current or legacy content hash. */
export function questionFingerprintsMatch(
  stored: readonly string[],
  questions: readonly QuizQuestion[],
  pool: readonly QuizMolecule[],
): boolean {
  const same = (expected: readonly string[]) =>
    stored.length === expected.length && stored.every((value, index) => value === expected[index])
  return (
    same(questionFingerprints(questions, pool)) || same(legacyQuestionFingerprints(questions, pool))
  )
}

export interface RegradedTest {
  rows: { question: QuizQuestion; selectedKey: string | null; correct: boolean }[]
  correct: number
  total: number
}

/**
 * Re-grade a submitted attempt from its server-issued seed and stored picks,
 * ignoring the score and verdicts the student's browser claimed. Null when it
 * cannot be verified: malformed detail, or material edited since submission.
 */
export function regradeTestAttempt(
  test: Parameters<typeof generateTestSession>[0],
  attemptSeed: number,
  detailJson: string | null,
  molecules: Biomolecule[],
): RegradedTest | null {
  if (detailJson === null) return null
  let answers: unknown
  let stored: unknown
  try {
    const parsed = JSON.parse(detailJson) as { answers?: unknown; fingerprints?: unknown } | null
    answers = parsed?.answers
    stored = parsed?.fingerprints
  } catch {
    return null
  }
  if (!Array.isArray(answers) || !Array.isArray(stored)) return null
  const generated = generateTestSession(test, attemptSeed, molecules)
  if (generated === null || generated.length === 0) return null
  const questions = tagTestQuestions(generated, attemptSeed)
  const pool = testQuestionPool(test, molecules)?.molecules ?? []
  const fingerprints = questionFingerprints(questions, pool)
  const legacyFingerprints = legacyQuestionFingerprints(questions, pool)
  if (answers.length !== questions.length || stored.length !== questions.length) return null

  const rows: RegradedTest["rows"] = []
  for (const [index, question] of questions.entries()) {
    const answer = answers[index] as { uid?: unknown; selectedKey?: unknown } | null
    if (
      answer?.uid !== question.uid ||
      (stored[index] !== fingerprints[index] && stored[index] !== legacyFingerprints[index])
    ) {
      return null
    }
    const selectedKey = typeof answer?.selectedKey === "string" ? answer.selectedKey : null
    const correct = question.options.some((option) => option.key === selectedKey && option.correct)
    rows.push({ question, selectedKey, correct })
  }
  return { rows, correct: rows.filter((row) => row.correct).length, total: rows.length }
}
