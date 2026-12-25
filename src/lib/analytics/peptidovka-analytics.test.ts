import { beforeEach, describe, expect, it, vi } from "vitest"
import type {
  Biomolecule,
  PeptidovkaTest,
  PeptidovkaTestAttemptSummary,
} from "@/lib/biomolecules-api"

const regradePeptidovkaAttempt = vi.fn()
vi.mock("@/lib/peptides/test", () => ({
  regradePeptidovkaAttempt: (...args: unknown[]) => regradePeptidovkaAttempt(...args),
}))

const { aggregatePeptidovkaTests } = await import("@/lib/analytics/peptidovka-analytics")

const test = {
  id: "p1",
  title: "Peptidy",
  poolSlugs: ["ala", "gly"],
  peptideCount: 2,
  peptideMinLength: 2,
  peptideMaxLength: 3,
  questionSet: "fixed",
  monochrome: false,
  availableFrom: "2026-01-01T00:00:00Z",
  availableTo: "2026-02-01T00:00:00Z",
  seed: 1,
  createdAt: "2026-01-01T00:00:00Z",
  assignedCodes: [],
  audience: "all",
} as PeptidovkaTest

function attempt(
  userId: string,
  username: string,
  submittedAt: string | null,
  detailJson = "{}",
): PeptidovkaTestAttemptSummary {
  return {
    attemptId: `${userId}-${submittedAt ?? "draft"}`,
    userId,
    username,
    startedAt: "2026-01-01T00:00:00Z",
    submittedAt,
    totalCount: 2,
    correctCount: 1,
    seed: 7,
    detailJson,
  }
}

beforeEach(() => {
  regradePeptidovkaAttempt.mockReset()
})

describe("aggregatePeptidovkaTests", () => {
  it("regrades each submission and merges students and tests", () => {
    regradePeptidovkaAttempt.mockImplementation((_test, _seed, detail) =>
      detail === "changed" ? null : { correct: 1, total: 2, rows: [] },
    )
    const second = { ...test, id: "p2", title: "Druhý test" }

    const result = aggregatePeptidovkaTests(
      [
        {
          test,
          attempts: [attempt("u1", "jana", "2026-01-01T00:00:00Z"), attempt("u2", "draft", null)],
        },
        {
          test: second,
          attempts: [
            attempt("u1", "jana", "2026-01-02T00:00:00Z"),
            attempt("u3", "petr", "2026-01-02T00:00:00Z", "changed"),
          ],
        },
      ],
      [] as unknown as Biomolecule[],
    )

    expect(result).toMatchObject({ attempts: 4, submitted: 3, verifiable: 2, correct: 2, total: 4 })
    expect(result.byTest).toEqual([
      expect.objectContaining({ testId: "p2", submitted: 2, verifiable: 1, correct: 1, total: 2 }),
      expect.objectContaining({ testId: "p1", submitted: 1, verifiable: 1, correct: 1, total: 2 }),
    ])
    expect(result.students).toEqual([{ userId: "u1", username: "jana", correct: 2, total: 4 }])
  })

  it("does not invent student rows for unverifiable submissions", () => {
    regradePeptidovkaAttempt.mockReturnValue(null)
    const result = aggregatePeptidovkaTests(
      [{ test, attempts: [attempt("u1", "jana", "2026-01-01T00:00:00Z")] }],
      [],
    )
    expect(result).toMatchObject({ submitted: 1, verifiable: 0, correct: 0, total: 0 })
    expect(result.students).toEqual([])
    expect(result.byTest).toEqual([
      expect.objectContaining({ testId: "p1", submitted: 1, verifiable: 0, total: 0 }),
    ])
  })
})
