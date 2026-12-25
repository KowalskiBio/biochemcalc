import { createSeededRandom, pick, randomInt, shuffle } from "@/lib/molecules/quiz/random"
import type { ProjectionSpec } from "@/lib/molecules/render/projection"
import { stripRichMarkup } from "@/lib/rich-text"

export type QuizQuestionType =
  | "nameToLetter"
  | "letterToName"
  | "nameToStructure"
  | "structureToName"
  | "letterToStructure"
  | "structureToLetter"
  | "characteristic"

/** The curated amino-acid characteristic predicates (aminokyseliny). */
export type AminoAcidCharacteristicPredicate =
  | "nonpolar"
  | "polar"
  | "aromatic"
  | "acidic"
  | "basic"
  | "essential"
  | "achiral"
  | "sulfur"

/**
 * A characteristic question's predicate id. Amino acids use their curated
 * set above; any category can also get `trait:value` predicates derived
 * from molecule traits ("charge:positive", "polarity:hydrophobic"). The
 * page localizes prompts via `cs.biomolekuly.quiz.characteristicPrompts`.
 */
export type CharacteristicPredicate = string

/**
 * The minimal, molecule-family-agnostic shape the quiz engine needs. Concrete
 * families (amino acids, nitrogenous bases, …) are adapted to this via
 * `getCategoryQuizConfig`, which also supplies their characteristic tests.
 */
export interface QuizMolecule {
  id: string
  name: string
  smiles: string
  /** Source category, retained so review UI can apply category-scoped rules. */
  categorySlug?: string
  /** Required only for the letter-based question types. */
  oneLetter?: string
  /** Additional accepted spellings for open (hard-mode) name answers. */
  aliases?: string[]
  /** Groups molecules for the same-class distractor preference. */
  classKey?: string
  /** True when the molecule has no stereocenter; backs the `achiral` predicate. */
  achiral?: boolean
  /**
   * Declarative teaching projection (e.g. Haworth for cyclic saccharides).
   * When present it takes rendering precedence over `smiles` everywhere.
   */
  projection?: ProjectionSpec
  /** False forces skeletal rendering, ignoring Haworth projections. Default true. */
  haworth?: boolean
  /** False forces skeletal rendering instead of a Fischer projection for open-chain sugars. Default true. */
  fischer?: boolean
}
export interface CharacteristicDef {
  predicate: CharacteristicPredicate
  matches: (molecule: QuizMolecule) => boolean
}

export interface QuizOption {
  /** Unique within the question, e.g. the molecule id. */
  key: string
  display: "name" | "letter" | "structure"
  moleculeId: string
  correct: boolean
  /** Present only when `display === "structure"`. */
  smiles?: string
  /** Present only when `display === "structure"`; random angle in `[0, 360)`. */
  orientationDeg?: number
  /** Present when the option's molecule carries a teaching projection. */
  projection?: ProjectionSpec
  /** False forces skeletal rendering, ignoring Haworth projections. Default true. */
  haworth?: boolean
  /** False forces skeletal rendering instead of a Fischer projection for open-chain sugars. Default true. */
  fischer?: boolean
}

export interface QuizPrompt {
  kind: "name" | "letter" | "structure" | "characteristic"
  /** Molecule name, the letter, or `""` for structure/characteristic prompts. */
  text: string
  /** Present only when `kind === "structure"`. */
  smiles?: string
  /** Present only when `kind === "structure"`. */
  orientationDeg?: number
  /** Present only when `kind === "characteristic"`; the page localizes it. */
  predicate?: CharacteristicPredicate
  /** Present when the prompt's molecule carries a teaching projection. */
  projection?: ProjectionSpec
  /** False forces skeletal rendering, ignoring Haworth projections. Default true. */
  haworth?: boolean
  /** False forces skeletal rendering instead of a Fischer projection for open-chain sugars. Default true. */
  fischer?: boolean
}

/**
 * Quiz difficulty. "easy" is the classic multiple-choice flow; "hard" keeps
 * the same MCQs but restricts the types to written-answer material and
 * attaches an `openAnswer` the UI can grade free-text input against.
 */
export type QuizMode = "easy" | "hard"

/** The accepted free-text answer for a hard-mode question. */
export type OpenAnswer = { kind: "name" | "letter"; acceptedAnswers: string[] }

export interface QuizQuestion {
  type: QuizQuestionType
  targetId: string
  prompt: QuizPrompt
  options: QuizOption[]
  /** Present only on hard-mode questions; graded via `isOpenAnswerCorrect`. */
  openAnswer?: OpenAnswer
  /**
   * Client-issued identity for question reporting (`${runSeed}-${n}`), tagged
   * by the page after generation – the engine itself never sets it.
   */
  uid?: string
}

/** One explicit (molecule, type) draw for an exhaustive "all questions" quiz. */
export interface QuizPair {
  molecule: QuizMolecule
  type: QuizQuestionType
}

export interface GenerateQuizConfig {
  /** One is chosen per question (round-robin through a shuffled pool). */
  types: QuizQuestionType[]
  questionCount: number
  seed: number
  /**
   * Explicit (molecule, type) pairs to draw from, e.g. an exhaustive "all
   * questions" enumeration. When set, it replaces the independent type/target
   * queues: pairs are shuffled once and consumed in order; exhausted pairs
   * reshuffle (same back-to-back-repeat avoidance as the queues). The pairs are
   * authoritative – `types` and the per-type generatability checks are skipped,
   * so callers must only pass pairs they can actually generate.
   */
  pairs?: readonly QuizPair[]
  /** Same-class grouping for distractor preference; default reads `m.classKey`. */
  classKeyOf?: (molecule: QuizMolecule) => string | undefined
  /** A non-empty list enables the "characteristic" question type. */
  characteristics?: CharacteristicDef[]
  /** Quiz difficulty, default "easy". */
  mode?: QuizMode
}

/** All quiz types in a stable order. */
export const ALL_QUIZ_TYPES: readonly QuizQuestionType[] = [
  "nameToLetter",
  "letterToName",
  "nameToStructure",
  "structureToName",
  "letterToStructure",
  "structureToLetter",
  "characteristic",
]

/**
 * The types hard mode quizzes: those whose answer is a written name or letter.
 * The structure-as-answer types (`nameToStructure`, `letterToStructure`) are
 * excluded – a structure can't be typed, so they stay multiple-choice only –
 * and so is `characteristic`: accepting any matching molecule makes it a
 * trivially repeatable question rather than a recall exercise.
 */
export const HARD_MODE_QUIZ_TYPES: readonly QuizQuestionType[] = [
  "nameToLetter",
  "letterToName",
  "structureToName",
  "structureToLetter",
]

/** The curated amino-acid predicates in a stable order. */
export const CHARACTERISTIC_PREDICATES: readonly AminoAcidCharacteristicPredicate[] = [
  "nonpolar",
  "polar",
  "aromatic",
  "acidic",
  "basic",
  "essential",
  "achiral",
  "sulfur",
]

/** Types whose answer options contain a letter, i.e. require `oneLetter`. */
const LETTER_QUIZ_TYPES: ReadonlySet<QuizQuestionType> = new Set([
  "nameToLetter",
  "letterToName",
  "letterToStructure",
  "structureToLetter",
])

/** True when this molecule can be a target or distractor for the question type. */
export function isQuizTargetEligible(type: QuizQuestionType, molecule: QuizMolecule): boolean {
  return !LETTER_QUIZ_TYPES.has(type) || (molecule.oneLetter ?? "").trim().length > 0
}

type ClassKeyOf = (molecule: QuizMolecule) => string | undefined

const defaultClassKeyOf: ClassKeyOf = (molecule) => molecule.classKey

/**
 * Quiz types generatable from `molecules`. Letter types are offered when at
 * least one molecule carries a `oneLetter`; generation then restricts both
 * targets and distractors to that eligible subset (important for mixed topics).
 * "Characteristic" requires at least one injected definition.
 */
export function availableQuizTypes(
  molecules: QuizMolecule[],
  characteristics?: CharacteristicDef[],
): QuizQuestionType[] {
  if (molecules.length === 0) {
    return []
  }
  return ALL_QUIZ_TYPES.filter((type) => {
    if (LETTER_QUIZ_TYPES.has(type)) {
      return molecules.some((molecule) => isQuizTargetEligible(type, molecule))
    }
    if (type === "characteristic") {
      return characteristics !== undefined && characteristics.length > 0
    }
    return true
  })
}

/**
 * The types a session with these molecules can actually produce – the
 * available types, minus those without enough material (four molecules per
 * option set, a qualifying predicate for "characteristic"). The setup
 * screen offers exactly these.
 */
export function generatableQuizTypes(
  molecules: QuizMolecule[],
  characteristics?: CharacteristicDef[],
  mode: QuizMode = "easy",
): QuizQuestionType[] {
  const types = availableQuizTypes(molecules, characteristics).filter((type) =>
    isGeneratable(type, molecules, characteristics),
  )
  if (mode === "hard") {
    return types.filter((type) => HARD_MODE_QUIZ_TYPES.includes(type))
  }
  return types
}

function qualifyingPredicates(
  molecules: QuizMolecule[],
  characteristics: CharacteristicDef[],
): CharacteristicDef[] {
  return characteristics.filter((def) => {
    const matches = molecules.filter((molecule) => def.matches(molecule)).length
    // One example on each side is enough: small categories (the special
    // amino acids are two molecules by design) would otherwise quiz nothing.
    return matches >= 1 && molecules.length - matches >= 1
  })
}

function isGeneratable(
  type: QuizQuestionType,
  molecules: QuizMolecule[],
  characteristics: CharacteristicDef[] | undefined,
): boolean {
  if (type === "characteristic") {
    return (
      characteristics !== undefined && qualifyingPredicates(molecules, characteristics).length > 0
    )
  }
  // Needs at least one distinct eligible distractor; the option builders
  // slice whatever is left below that. Mixed pools count only molecules with
  // abbreviations for letter questions, never the unrelated chemicals.
  const eligible = molecules.filter((molecule) => isQuizTargetEligible(type, molecule))
  return eligible.length >= 2
}

function optionDisplayFor(type: QuizQuestionType): "name" | "letter" | "structure" {
  switch (type) {
    case "nameToLetter":
    case "structureToLetter":
      return "letter"
    case "letterToName":
    case "structureToName":
    case "characteristic":
      return "name"
    case "nameToStructure":
    case "letterToStructure":
      return "structure"
  }
}

function makeOption(
  display: "name" | "letter" | "structure",
  molecule: QuizMolecule,
  correct: boolean,
  rng: () => number,
): QuizOption {
  if (display === "structure") {
    return {
      key: molecule.id,
      display: "structure",
      moleculeId: molecule.id,
      correct,
      smiles: molecule.smiles,
      orientationDeg: orientationForStructure(molecule, rng),
      projection: molecule.projection,
      haworth: molecule.haworth,
      fischer: molecule.fischer,
    }
  }
  return { key: molecule.id, display, moleculeId: molecule.id, correct }
}

/**
 * Projection depictions stay in their canonical orientation (Haworth keeps
 * the reading convention, so no rotation at all); SMILES molecules keep the
 * fully random orientation.
 */
function orientationForStructure(molecule: QuizMolecule, rng: () => number): number {
  if (molecule.projection !== undefined) {
    return 0
  }
  return randomInt(rng, 0, 360)
}

/**
 * Three distinct molecules that differ from the target, preferring the target's
 * own class when enough same-class molecules exist (harder traps). Undefined
 * class keys never count as a match. Any shortfall is filled from the rest.
 */
function selectDistractors(
  molecules: QuizMolecule[],
  target: QuizMolecule,
  rng: () => number,
  classKeyOf: ClassKeyOf,
): QuizMolecule[] {
  const targetKey = classKeyOf(target)
  const others = molecules.filter((molecule) => molecule.id !== target.id)
  const sameClass = others.filter((molecule) => {
    const key = classKeyOf(molecule)
    return key !== undefined && key === targetKey
  })
  const rest = others.filter((molecule) => !sameClass.includes(molecule))
  return [...shuffle(rng, sameClass), ...shuffle(rng, rest)].slice(0, 3)
}

function buildPrompt(target: QuizMolecule, type: QuizQuestionType, rng: () => number): QuizPrompt {
  switch (type) {
    case "nameToLetter":
    case "nameToStructure":
      return { kind: "name", text: target.name }
    case "letterToName":
    case "letterToStructure":
      return { kind: "letter", text: target.oneLetter ?? "" }
    case "structureToName":
    case "structureToLetter":
      return {
        kind: "structure",
        text: "",
        smiles: target.smiles,
        orientationDeg: orientationForStructure(target, rng),
        projection: target.projection,
        haworth: target.haworth,
        fischer: target.fischer,
      }
    case "characteristic":
      // Built by buildCharacteristicQuestion, which knows the predicate.
      return { kind: "characteristic", text: "" }
  }
}

function buildOptions(
  molecules: QuizMolecule[],
  target: QuizMolecule,
  type: QuizQuestionType,
  rng: () => number,
  classKeyOf: ClassKeyOf,
): QuizOption[] {
  const display = optionDisplayFor(type)
  const eligible = molecules.filter((molecule) => isQuizTargetEligible(type, molecule))
  const distractors = selectDistractors(eligible, target, rng, classKeyOf)
  const options: QuizOption[] = [
    makeOption(display, target, true, rng),
    ...distractors.map((molecule) => makeOption(display, molecule, false, rng)),
  ]

  return shuffle(rng, options)
}

function buildCharacteristicQuestion(
  molecules: QuizMolecule[],
  target: QuizMolecule,
  characteristics: CharacteristicDef[],
  rng: () => number,
): QuizQuestion {
  const qualifying = qualifyingPredicates(molecules, characteristics)
  const matchingTarget = qualifying.filter((def) => def.matches(target))
  // Prefer a predicate the queued target satisfies, keeping the target queue
  // authoritative; fall back to any qualifying predicate for other inputs.
  const def = matchingTarget.length > 0 ? pick(rng, matchingTarget) : pick(rng, qualifying)
  const predicate = def.predicate

  const matches = molecules.filter((molecule) => def.matches(molecule))
  const nonMatches = molecules.filter((molecule) => !def.matches(molecule))
  const correct = matches.some((molecule) => molecule.id === target.id)
    ? target
    : pick(rng, matches)
  const distractors = shuffle(rng, nonMatches).slice(0, 3)

  const options: QuizOption[] = [
    makeOption("name", correct, true, rng),
    ...distractors.map((molecule) => makeOption("name", molecule, false, rng)),
  ]

  return {
    type: "characteristic",
    targetId: correct.id,
    prompt: { kind: "characteristic", text: "", predicate },
    options: shuffle(rng, options),
  }
}

function buildQuestion(
  molecules: QuizMolecule[],
  target: QuizMolecule,
  type: QuizQuestionType,
  rng: () => number,
  classKeyOf: ClassKeyOf,
  characteristics: CharacteristicDef[] | undefined,
): QuizQuestion {
  if (type === "characteristic" && characteristics !== undefined) {
    return buildCharacteristicQuestion(molecules, target, characteristics, rng)
  }
  return {
    type,
    targetId: target.id,
    prompt: buildPrompt(target, type, rng),
    options: buildOptions(molecules, target, type, rng, classKeyOf),
  }
}

/**
 * Normalize a free-text quiz answer for tolerant comparison. Besides case,
 * diacritics and rich-text script markup, chemical names ignore whitespace
 * and dashes. Greek letters, their spelled-out names and Czech spellings
 * share one canonical letter (α/alfa→a, β/beta→b, γ/gama→g, δ→d, ε→e,
 * ω/omega→o), and the Czech sugar suffixes `-óza` / `-osa` compare equal.
 * Spelled names are token-aware so unrelated names such as "betain" are
 * never rewritten.
 *
 * "α-D-glukóza", "a D glukoza", "alfa-D-glukosa" and "gamma-D-glukosa"
 * therefore compare equal, while alpha and beta remain distinct. As
 * requested, dash removal also applies to charge markup in teacher-authored
 * names.
 */
export function normalizeQuizAnswer(input: string): string {
  return stripRichMarkup(input)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/α/g, "a")
    .replace(/β/g, "b")
    .replace(/γ/g, "g")
    .replace(/δ/g, "d")
    .replace(/ε/g, "e")
    .replace(/ω/g, "o")
    .replace(/\balpha\b/g, "a")
    .replace(/\bbeta\b/g, "b")
    .replace(/\bgamma\b/g, "g")
    .replace(/\bdelta\b/g, "d")
    .replace(/\bepsilon\b/g, "e")
    .replace(/\bomega\b/g, "o")
    .replace(/\balfa\b/g, "a")
    .replace(/\bgama\b/g, "g")
    .replace(/^alpha(?=[dl])/, "a")
    .replace(/^beta(?=[dl])/, "b")
    .replace(/^gamma(?=[a-z])/, "g")
    .replace(/^gama(?=[a-z])/, "g")
    .replace(/oza\b/g, "osa")
    .replace(/[\s\p{Pd}−]+/gu, "")
}

const STEREO_PREFIX_RE = /(?:^|[\s-])[LD](?:-|$)/
const GREEK_PREFIX_RE = /(?:^|[\s-])[αβγδεω](?:-|$)/

export interface OpenAnswerNamePrefixFlags {
  /** Some accepted answer carries an L-/D- descriptor. */
  stereo: boolean
  /** Some accepted answer carries a Greek letter (α β γ δ ε ω). */
  greek: boolean
}

/**
 * Which prefixes a free-text name answer should spell out, derived from the raw
 * accepted answers (canonical name first, then aliases). Any accepted form
 * carrying an L-/D- descriptor or a Greek letter raises the flag, so the UI can
 * extend the generic name instruction with what `normalizeQuizAnswer` actually
 * compares: dashes, spaces and case are ignored, Greek letters count as their
 * Latin keys (α→a, β→b, γ→g, δ→d, ε→e, ω→o). The hint stays letter-agnostic,
 * so it never reveals which Greek letter the expected name contains.
 */
export function openAnswerNamePrefixFlags(acceptedAnswers: string[]): OpenAnswerNamePrefixFlags {
  return {
    stereo: acceptedAnswers.some((answer) => STEREO_PREFIX_RE.test(answer)),
    greek: acceptedAnswers.some((answer) => GREEK_PREFIX_RE.test(answer)),
  }
}

/**
 * The accepted free-text answer for a hard-mode question. Name answers accept
 * the molecule's name plus any aliases; letter answers accept the letter.
 */
function buildOpenAnswer(question: QuizQuestion, target: QuizMolecule): OpenAnswer {
  switch (question.type) {
    case "nameToLetter":
    case "structureToLetter":
      return { kind: "letter", acceptedAnswers: [target.oneLetter ?? ""] }
    default:
      return { kind: "name", acceptedAnswers: [target.name, ...(target.aliases ?? [])] }
  }
}

/**
 * True when `input` matches a hard-mode question's accepted answer, using
 * `normalizeQuizAnswer` on both sides. Always false without an `openAnswer`
 * (easy-mode questions are graded through their options).
 */
export function isOpenAnswerCorrect(question: QuizQuestion, input: string): boolean {
  if (question.openAnswer === undefined) {
    return false
  }
  const normalized = normalizeQuizAnswer(input)
  return question.openAnswer.acceptedAnswers
    .map(normalizeQuizAnswer)
    .some((answer) => answer === normalized)
}

/** Stable identity of a pair for the reshuffle boundary check. */
function pairKey(pair: QuizPair): string {
  return `${pair.type}:${pair.molecule.id}`
}

/**
 * Draw from an explicit pair list instead of the independent type/target
 * queues. The pairs are shuffled once and consumed in order; an exhausted list
 * reshuffles, avoiding the same pair twice across the boundary. `questionCount`
 * still drives the length, so a count above `pairs.length` cycles through them.
 */
function generatePairSession(
  molecules: QuizMolecule[],
  config: GenerateQuizConfig,
  rng: () => number,
  classKeyOf: ClassKeyOf,
  mode: QuizMode,
): QuizQuestion[] {
  const pairs = config.pairs ?? []
  if (pairs.length === 0) {
    return []
  }

  const questions: QuizQuestion[] = []
  let pairPool: QuizPair[] = []
  let lastPairKey: string | null = null

  const nextPair = (): QuizPair => {
    if (pairPool.length === 0) {
      pairPool = shuffle(rng, pairs)
      // Avoid a back-to-back repeat across the reshuffle boundary.
      if (lastPairKey !== null && pairPool.length > 1 && pairKey(pairPool[0]) === lastPairKey) {
        const j = randomInt(rng, 1, pairPool.length)
        const first = pairPool[0]
        pairPool[0] = pairPool[j]
        pairPool[j] = first
      }
    }
    const pair = pairPool[0]
    pairPool = pairPool.slice(1)
    return pair
  }

  for (let i = 0; i < config.questionCount; i++) {
    const pair = nextPair()
    const question = buildQuestion(
      molecules,
      pair.molecule,
      pair.type,
      rng,
      classKeyOf,
      config.characteristics,
    )
    if (mode === "hard") {
      question.openAnswer = buildOpenAnswer(question, pair.molecule)
    }
    lastPairKey = pairKey(pair)
    questions.push(question)
  }

  return questions
}

/**
 * Generate a deterministic quiz session for `molecules`.
 *
 * The same `seed` and config always produce byte-identical questions. Targets
 * are drawn from a shuffled queue that reshuffles when exhausted and never
 * repeats back-to-back; question types cycle through a freshly shuffled pool.
 *
 * When `config.pairs` is set, those explicit pairs replace both queues (see
 * `GenerateQuizConfig.pairs`).
 *
 * When `"characteristic"` is requested but no characteristic definitions are
 * injected (or none qualifies), those slots are safely skipped: the type is
 * dropped from the requested pool, so a config that requests only that type
 * yields an empty session.
 */
export function generateQuizSession(
  molecules: QuizMolecule[],
  config: GenerateQuizConfig,
): QuizQuestion[] {
  if (config.questionCount <= 0) {
    return []
  }

  const rng = createSeededRandom(config.seed)
  const classKeyOf = config.classKeyOf ?? defaultClassKeyOf
  const mode = config.mode ?? "easy"

  // Explicit pairs are authoritative and bypass the queue validation below;
  // callers pass only pairs they can generate (see `enumerateTestPairs`).
  if (config.pairs !== undefined) {
    return generatePairSession(molecules, config, rng, classKeyOf, mode)
  }

  if (molecules.length === 0) {
    return []
  }

  const available = availableQuizTypes(molecules, config.characteristics)
  const requested = [...new Set(config.types)].filter(
    (type) => available.includes(type) && isGeneratable(type, molecules, config.characteristics),
  )
  // Hard mode narrows the pool to written-answer types; an empty intersection
  // yields an empty session, exactly like a config with no generatable types.
  const wanted =
    mode === "hard" ? requested.filter((type) => HARD_MODE_QUIZ_TYPES.includes(type)) : requested
  if (wanted.length === 0) {
    return []
  }

  const questions: QuizQuestion[] = []
  let typePool: QuizQuestionType[] = []
  // One queue per distinct eligible set. Types sharing the full molecule pool
  // therefore share the original single queue and keep legacy seeded batches
  // byte-identical; only genuinely mixed letter/non-letter pools diverge.
  const targetPools = new Map<string, QuizMolecule[]>()
  let lastTargetId: string | null = null

  const nextType = (): QuizQuestionType => {
    if (typePool.length === 0) {
      typePool = shuffle(rng, wanted)
    }
    const type = typePool[0]
    typePool = typePool.slice(1)
    return type
  }

  const nextTarget = (type: QuizQuestionType): QuizMolecule => {
    const eligible = molecules.filter((molecule) => isQuizTargetEligible(type, molecule))
    const eligibilityKey =
      eligible.length === molecules.length ? "*" : eligible.map((molecule) => molecule.id).join(" ")
    let targetPool = targetPools.get(eligibilityKey) ?? []
    if (targetPool.length === 0) {
      targetPool = shuffle(rng, eligible)
    }
    // Check every draw, not only refills: separate eligibility queues must not
    // repeat a target when the type sequence returns to a nonempty queue.
    if (lastTargetId !== null && targetPool.length > 1 && targetPool[0].id === lastTargetId) {
      const j = randomInt(rng, 1, targetPool.length)
      const first = targetPool[0]
      targetPool[0] = targetPool[j]
      targetPool[j] = first
    }
    const target = targetPool[0]
    targetPools.set(eligibilityKey, targetPool.slice(1))
    return target
  }

  for (let i = 0; i < config.questionCount; i++) {
    const type = nextType()
    const target = nextTarget(type)
    const question = buildQuestion(molecules, target, type, rng, classKeyOf, config.characteristics)
    if (mode === "hard") {
      question.openAnswer = buildOpenAnswer(question, target)
    }
    lastTargetId = question.targetId
    questions.push(question)
  }

  return questions
}
