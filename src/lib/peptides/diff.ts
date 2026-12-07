import { normalizeChainInput } from "@/lib/peptides/answer"

/** The four ways an expected residue can line up with a typed one. */
export type ChainDiffOperationType = "match" | "substitution" | "insertion" | "deletion"

/** A mismatch operation is anything other than a match. */
export type ChainDiffMismatchType = Exclude<ChainDiffOperationType, "match">

/**
 * One column of the expected/typed alignment. Positions are 1-based residue
 * positions in the normalized chains; insertions have no expected position and
 * deletions have no typed position.
 */
export interface ChainDiffOperation {
  type: ChainDiffOperationType
  expected: string | null
  typed: string | null
  expectedPosition: number | null
  typedPosition: number | null
}

/** The first non-match operation, kept separate so callers need not scan. */
export interface ChainDiffMismatch {
  type: ChainDiffMismatchType
  expected: string | null
  typed: string | null
  expectedPosition: number | null
  typedPosition: number | null
}

export interface ChainDiffResult {
  /** True when the normalized typed and expected chains are identical. */
  correct: boolean
  /** Normalized expected chain (whitespace stripped, uppercased). */
  expected: string
  /** Normalized typed chain (whitespace stripped, uppercased). */
  typed: string
  /** Alignment operations in N→C order. */
  operations: ChainDiffOperation[]
  /** First non-match operation, or null when the answer is correct. */
  firstMismatch: ChainDiffMismatch | null
}

type AlignmentChoice = ChainDiffOperationType

interface AlignmentScore {
  /** Edit operations needed to align the remaining suffixes. */
  cost: number
  /** Exact matches in that alignment; maximized when costs tie. */
  matches: number
  /** Operation chosen at this state; null only once a chain is exhausted. */
  choice: AlignmentChoice | null
}

/**
 * Align a typed peptide answer against the expected one-letter chain.
 *
 * Both inputs use normalizeChainInput semantics (all whitespace stripped,
 * uppercased). The alignment minimizes edit operations first and then
 * maximizes exact matches, so a single inserted or deleted residue keeps every
 * later matching residue aligned instead of shifting the rest of the chain
 * into false substitutions.
 *
 * `typed` is the student's answer and `expected` the canonical N→C chain,
 * matching the argument order of isChainCorrect.
 */
export function diffChainAnswer(typed: string, expected: string): ChainDiffResult {
  const normalizedExpected = normalizeChainInput(expected)
  const normalizedTyped = normalizeChainInput(typed)
  const operations = alignChains(normalizedExpected, normalizedTyped)

  return {
    correct: normalizedExpected === normalizedTyped,
    expected: normalizedExpected,
    typed: normalizedTyped,
    operations,
    firstMismatch: findFirstMismatch(operations),
  }
}

/** Alias for callers that name the domain object first. */
export const diffChain = diffChainAnswer

/** Alias for callers that name the peptide answer first. */
export const diffPeptideAnswer = diffChainAnswer

function findFirstMismatch(operations: ChainDiffOperation[]): ChainDiffMismatch | null {
  for (const operation of operations) {
    if (operation.type === "match") continue
    return {
      type: operation.type,
      expected: operation.expected,
      typed: operation.typed,
      expectedPosition: operation.expectedPosition,
      typedPosition: operation.typedPosition,
    }
  }
  return null
}

/**
 * Minimum-edit alignment with a match-maximizing tie-break. Substitution and
 * indel costs are both 1, so a single substitution is one operation rather
 * than a deletion plus an insertion; among equal-cost alignments the one with
 * the most exact matches wins.
 */
function alignChains(expected: string, typed: string): ChainDiffOperation[] {
  const scores = alignmentScores(expected, typed)
  const operations: ChainDiffOperation[] = []
  let i = 0
  let j = 0

  while (i < expected.length && j < typed.length) {
    const choice = scores[i][j].choice
    if (choice === "match") {
      operations.push({
        type: "match",
        expected: expected[i],
        typed: typed[j],
        expectedPosition: i + 1,
        typedPosition: j + 1,
      })
      i++
      j++
    } else if (choice === "substitution") {
      operations.push({
        type: "substitution",
        expected: expected[i],
        typed: typed[j],
        expectedPosition: i + 1,
        typedPosition: j + 1,
      })
      i++
      j++
    } else if (choice === "insertion") {
      operations.push({
        type: "insertion",
        expected: null,
        typed: typed[j],
        expectedPosition: null,
        typedPosition: j + 1,
      })
      j++
    } else if (choice === "deletion") {
      operations.push({
        type: "deletion",
        expected: expected[i],
        typed: null,
        expectedPosition: i + 1,
        typedPosition: null,
      })
      i++
    } else {
      throw new Error("alignment choice missing for a non-terminal state")
    }
  }

  while (i < expected.length) {
    operations.push({
      type: "deletion",
      expected: expected[i],
      typed: null,
      expectedPosition: i + 1,
      typedPosition: null,
    })
    i++
  }

  while (j < typed.length) {
    operations.push({
      type: "insertion",
      expected: null,
      typed: typed[j],
      expectedPosition: null,
      typedPosition: j + 1,
    })
    j++
  }

  return operations
}

/**
 * Suffix scores for every expected/typed offset. Filling bottom-up makes the
 * backtrack a simple walk from the N-terminus to the C-terminus.
 */
function alignmentScores(expected: string, typed: string): AlignmentScore[][] {
  const rowCount = expected.length
  const columnCount = typed.length
  const scores: AlignmentScore[][] = Array.from(
    { length: rowCount + 1 },
    () => new Array<AlignmentScore>(columnCount + 1),
  )

  for (let i = rowCount; i >= 0; i--) {
    for (let j = columnCount; j >= 0; j--) {
      if (i === rowCount || j === columnCount) {
        scores[i][j] = {
          cost: rowCount - i + (columnCount - j),
          matches: 0,
          choice: null,
        }
      } else if (expected[i] === typed[j]) {
        const next = scores[i + 1][j + 1]
        scores[i][j] = { cost: next.cost, matches: next.matches + 1, choice: "match" }
      } else {
        const substitution: AlignmentScore = {
          cost: scores[i + 1][j + 1].cost + 1,
          matches: scores[i + 1][j + 1].matches,
          choice: "substitution",
        }
        const insertion: AlignmentScore = {
          cost: scores[i][j + 1].cost + 1,
          matches: scores[i][j + 1].matches,
          choice: "insertion",
        }
        const deletion: AlignmentScore = {
          cost: scores[i + 1][j].cost + 1,
          matches: scores[i + 1][j].matches,
          choice: "deletion",
        }
        scores[i][j] = betterAlignment(betterAlignment(substitution, insertion), deletion)
      }
    }
  }

  return scores
}

/**
 * Lower cost wins; on a tie, more exact matches wins; on a further tie the
 * earlier candidate wins (substitution, then insertion, then deletion).
 */
function betterAlignment(a: AlignmentScore, b: AlignmentScore): AlignmentScore {
  if (a.cost !== b.cost) return a.cost < b.cost ? a : b
  if (a.matches !== b.matches) return a.matches > b.matches ? a : b
  return a
}
