import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Biomolecule, BiomoleculeTestAttemptSummary } from "@/lib/biomolecules-api"
import type { QuizQuestion } from "@/lib/molecules/quiz"

const regradeTestAttempt = vi.fn()
vi.mock("@/lib/molecules/test", () => ({
  regradeTestAttempt: (...args: unknown[]) => regradeTestAttempt(...args),
}))

const { aggregateBiomoleculeAttempts, percent, toCsv } = await import(
  "@/lib/analytics/biomolecule-analytics"
)

const test = {
  categorySlugs: ["aminokyseliny"],
  moleculeIds: ["ala", "gly", "ser"],
  questionTypes: ["nameToLetter"],
  questionCount: 3,
} as never

const molecules = [
  {
    slug: "ala",
    name: "Alanin",
    smiles: "C",
    categorySlug: "aminokyseliny",
    traits: { oneLetter: "A" },
  },
  {
    slug: "gly",
    name: "Glycin",
    smiles: "N",
    categorySlug: "aminokyseliny",
    traits: { oneLetter: "G" },
  },
  {
    slug: "ser",
    name: "Serin",
    smiles: "O",
    categorySlug: "aminokyseliny",
    traits: { oneLetter: "S" },
  },
] as unknown as Biomolecule[]

function question(type: QuizQuestion["type"], targetId: string): QuizQuestion {
  return {
    type,
    targetId,
    options: [
      { key: "A", moleculeId: "ala", correct: true, display: "letter" },
      { key: "G", moleculeId: "gly", correct: false, display: "letter" },
    ],
  } as unknown as QuizQuestion
}

function attempt(
  userId: string,
  username: string,
  submittedAt: string | null,
): BiomoleculeTestAttemptSummary {
  return {
    userId,
    username,
    seed: 1,
    detailJson: "{}",
    submittedAt,
  } as BiomoleculeTestAttemptSummary
}

beforeEach(() => {
  regradeTestAttempt.mockReset()
})

describe("aggregateBiomoleculeAttempts", () => {
  it("ignores drafts and counts unverifiable submissions separately", () => {
    regradeTestAttempt.mockReturnValue(null)
    const result = aggregateBiomoleculeAttempts(
      test,
      [attempt("u1", "jana", null), attempt("u2", "petr", "2026-01-01T00:00:00Z")],
      molecules,
    )
    expect(result).toMatchObject({ attempts: 2, submitted: 1, verifiable: 0, correct: 0, total: 0 })
    expect(result.students).toEqual([])
  })

  it("aggregates by type, molecule, student, and confusion pairs", () => {
    regradeTestAttempt.mockImplementation((_test, _seed, _detail, _molecules) => ({
      correct: 1,
      total: 2,
      rows: [
        { question: question("nameToLetter", "ala"), selectedKey: "A", correct: true },
        { question: question("nameToLetter", "gly"), selectedKey: "A", correct: false },
      ],
    }))
    const result = aggregateBiomoleculeAttempts(
      test,
      [attempt("u1", "jana", "2026-01-01T00:00:00Z")],
      molecules,
    )

    expect(result).toMatchObject({ attempts: 1, submitted: 1, verifiable: 1, correct: 1, total: 2 })
    expect(result.byType).toEqual([{ type: "nameToLetter", correct: 1, total: 2 }])
    expect(result.byMolecule).toEqual([
      { moleculeId: "gly", name: "Glycin", correct: 0, total: 1 },
      { moleculeId: "ala", name: "Alanin", correct: 1, total: 1 },
    ])
    expect(result.confusions).toEqual([
      {
        type: "nameToLetter",
        selectedKey: "A",
        selectedName: "Alanin",
        correctKey: "A",
        correctName: "Alanin",
        count: 1,
      },
    ])
    expect(result.students).toEqual([{ userId: "u1", username: "jana", correct: 1, total: 2 }])
  })

  it("sorts weakest students first and keeps equal-rate order stable by name", () => {
    regradeTestAttempt.mockImplementation(() => ({
      correct: 1,
      total: 2,
      rows: [
        { question: question("nameToLetter", "ala"), selectedKey: "A", correct: true },
        { question: question("nameToLetter", "gly"), selectedKey: "A", correct: false },
      ],
    }))
    const result = aggregateBiomoleculeAttempts(
      test,
      [
        attempt("u1", "jana", "2026-01-01T00:00:00Z"),
        attempt("u2", "adam", "2026-01-01T00:00:00Z"),
      ],
      molecules,
    )
    expect(result.students.map((student) => student.username)).toEqual(["adam", "jana"])
  })
})

describe("csv export", () => {
  it("escapes quotes, commas, and newlines", () => {
    expect(
      toCsv([
        ["a", 1],
        ['b"c', "d,e"],
        ["f\ng", "h"],
      ]),
    ).toBe('a,1\r\n"b""c","d,e"\r\n"f\ng",h')
  })

  it("formats percentages", () => {
    expect(percent(1, 3)).toBe("33 %")
    expect(percent(0, 0)).toBe("—")
  })
})
