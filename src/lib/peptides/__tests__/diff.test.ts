import { describe, expect, it } from "vitest"
import {
  type ChainDiffOperation,
  diffChain,
  diffChainAnswer,
  diffPeptideAnswer,
} from "@/lib/peptides/diff"

function match(
  residue: string,
  expectedPosition: number,
  typedPosition: number,
): ChainDiffOperation {
  return {
    type: "match",
    expected: residue,
    typed: residue,
    expectedPosition,
    typedPosition,
  }
}

describe("diffChainAnswer", () => {
  it("returns all matches for an exact chain", () => {
    const result = diffChainAnswer("MKY", "MKY")

    expect(result.correct).toBe(true)
    expect(result.expected).toBe("MKY")
    expect(result.typed).toBe("MKY")
    expect(result.firstMismatch).toBeNull()
    expect(result.operations).toEqual([match("M", 1, 1), match("K", 2, 2), match("Y", 3, 3)])
  })

  it("normalizes case and whitespace with normalizeChainInput semantics", () => {
    const typed = diffChainAnswer("  m k\ty\n", "MKY")
    expect(typed.correct).toBe(true)
    expect(typed.typed).toBe("MKY")
    expect(typed.operations).toEqual([match("M", 1, 1), match("K", 2, 2), match("Y", 3, 3)])

    const expected = diffChainAnswer(" m k y ", " M K Y ")
    expect(expected.correct).toBe(true)
    expect(expected.expected).toBe("MKY")
    expect(expected.typed).toBe("MKY")
    expect(expected.operations).toEqual([match("M", 1, 1), match("K", 2, 2), match("Y", 3, 3)])
  })

  it("reports a substitution with 1-based expected and typed positions", () => {
    const result = diffChainAnswer("MAY", "MKY")

    expect(result.correct).toBe(false)
    expect(result.operations).toEqual([
      match("M", 1, 1),
      {
        type: "substitution",
        expected: "K",
        typed: "A",
        expectedPosition: 2,
        typedPosition: 2,
      },
      match("Y", 3, 3),
    ])
    expect(result.firstMismatch).toEqual({
      type: "substitution",
      expected: "K",
      typed: "A",
      expectedPosition: 2,
      typedPosition: 2,
    })
  })

  it("keeps a substitution together when the replacement repeats next to it", () => {
    const result = diffChainAnswer("ACC", "ABC")

    expect(result.correct).toBe(false)
    expect(result.operations).toEqual([
      match("A", 1, 1),
      {
        type: "substitution",
        expected: "B",
        typed: "C",
        expectedPosition: 2,
        typedPosition: 2,
      },
      match("C", 3, 3),
    ])
    expect(result.firstMismatch).toEqual({
      type: "substitution",
      expected: "B",
      typed: "C",
      expectedPosition: 2,
      typedPosition: 2,
    })
  })

  it("uses a substitution when the typed residue repeats an adjacent expected residue", () => {
    const result = diffChainAnswer("BA", "AA")

    expect(result.correct).toBe(false)
    expect(result.operations).toEqual([
      {
        type: "substitution",
        expected: "A",
        typed: "B",
        expectedPosition: 1,
        typedPosition: 1,
      },
      match("A", 2, 2),
    ])
    expect(result.firstMismatch).toEqual({
      type: "substitution",
      expected: "A",
      typed: "B",
      expectedPosition: 1,
      typedPosition: 1,
    })
  })

  it("keeps an insertion as one operation before a repeated residue", () => {
    const result = diffChainAnswer("AXBC", "ABC")

    expect(result.correct).toBe(false)
    expect(result.operations).toEqual([
      match("A", 1, 1),
      {
        type: "insertion",
        expected: null,
        typed: "X",
        expectedPosition: null,
        typedPosition: 2,
      },
      match("B", 2, 3),
      match("C", 3, 4),
    ])
  })

  it("reports an internal missing residue as a deletion and keeps later matches aligned", () => {
    const result = diffChainAnswer("MKY", "MKCY")

    expect(result.correct).toBe(false)
    expect(result.operations).toEqual([
      match("M", 1, 1),
      match("K", 2, 2),
      {
        type: "deletion",
        expected: "C",
        typed: null,
        expectedPosition: 3,
        typedPosition: null,
      },
      match("Y", 4, 3),
    ])
    expect(result.firstMismatch).toEqual({
      type: "deletion",
      expected: "C",
      typed: null,
      expectedPosition: 3,
      typedPosition: null,
    })
  })

  it("reports an N-terminal missing residue without shifting later positions", () => {
    const result = diffChainAnswer("KY", "MKY")

    expect(result.operations).toEqual([
      {
        type: "deletion",
        expected: "M",
        typed: null,
        expectedPosition: 1,
        typedPosition: null,
      },
      match("K", 2, 1),
      match("Y", 3, 2),
    ])
    expect(result.firstMismatch).toEqual({
      type: "deletion",
      expected: "M",
      typed: null,
      expectedPosition: 1,
      typedPosition: null,
    })
  })

  it("reports an internal extra residue as an insertion and keeps later matches aligned", () => {
    const result = diffChainAnswer("MKCY", "MKY")

    expect(result.correct).toBe(false)
    expect(result.operations).toEqual([
      match("M", 1, 1),
      match("K", 2, 2),
      {
        type: "insertion",
        expected: null,
        typed: "C",
        expectedPosition: null,
        typedPosition: 3,
      },
      match("Y", 3, 4),
    ])
    expect(result.firstMismatch).toEqual({
      type: "insertion",
      expected: null,
      typed: "C",
      expectedPosition: null,
      typedPosition: 3,
    })
  })

  it("reports a C-terminal extra residue as an insertion", () => {
    const result = diffChainAnswer("MKYX", "MKY")

    expect(result.operations).toEqual([
      match("M", 1, 1),
      match("K", 2, 2),
      match("Y", 3, 3),
      {
        type: "insertion",
        expected: null,
        typed: "X",
        expectedPosition: null,
        typedPosition: 4,
      },
    ])
    expect(result.firstMismatch).toEqual({
      type: "insertion",
      expected: null,
      typed: "X",
      expectedPosition: null,
      typedPosition: 4,
    })
  })

  it("reports multiple errors in order without cascading false mismatches", () => {
    const substitutionAndInsertion = diffChainAnswer("MAYX", "MKY")

    expect(substitutionAndInsertion.correct).toBe(false)
    expect(substitutionAndInsertion.operations).toEqual([
      match("M", 1, 1),
      {
        type: "substitution",
        expected: "K",
        typed: "A",
        expectedPosition: 2,
        typedPosition: 2,
      },
      match("Y", 3, 3),
      {
        type: "insertion",
        expected: null,
        typed: "X",
        expectedPosition: null,
        typedPosition: 4,
      },
    ])
    expect(substitutionAndInsertion.firstMismatch).toEqual({
      type: "substitution",
      expected: "K",
      typed: "A",
      expectedPosition: 2,
      typedPosition: 2,
    })

    const deletionAndSubstitution = diffChainAnswer("KAY", "MKCY")

    expect(deletionAndSubstitution.operations).toEqual([
      {
        type: "deletion",
        expected: "M",
        typed: null,
        expectedPosition: 1,
        typedPosition: null,
      },
      match("K", 2, 1),
      {
        type: "substitution",
        expected: "C",
        typed: "A",
        expectedPosition: 3,
        typedPosition: 2,
      },
      match("Y", 4, 3),
    ])
    expect(deletionAndSubstitution.firstMismatch).toEqual({
      type: "deletion",
      expected: "M",
      typed: null,
      expectedPosition: 1,
      typedPosition: null,
    })
  })

  it("handles a deletion and an insertion separated by a match", () => {
    const result = diffChainAnswer("MKYX", "MKCY")

    expect(result.operations).toEqual([
      match("M", 1, 1),
      match("K", 2, 2),
      {
        type: "deletion",
        expected: "C",
        typed: null,
        expectedPosition: 3,
        typedPosition: null,
      },
      match("Y", 4, 3),
      {
        type: "insertion",
        expected: null,
        typed: "X",
        expectedPosition: null,
        typedPosition: 4,
      },
    ])
    expect(result.firstMismatch).toEqual({
      type: "deletion",
      expected: "C",
      typed: null,
      expectedPosition: 3,
      typedPosition: null,
    })
  })

  it("treats empty typed input as deletions", () => {
    const result = diffChainAnswer("", "MKY")

    expect(result.correct).toBe(false)
    expect(result.typed).toBe("")
    expect(result.operations).toEqual([
      {
        type: "deletion",
        expected: "M",
        typed: null,
        expectedPosition: 1,
        typedPosition: null,
      },
      {
        type: "deletion",
        expected: "K",
        typed: null,
        expectedPosition: 2,
        typedPosition: null,
      },
      {
        type: "deletion",
        expected: "Y",
        typed: null,
        expectedPosition: 3,
        typedPosition: null,
      },
    ])
    expect(result.firstMismatch).toEqual({
      type: "deletion",
      expected: "M",
      typed: null,
      expectedPosition: 1,
      typedPosition: null,
    })
  })

  it("treats an empty expected chain as insertions", () => {
    const result = diffChainAnswer("MK", "")

    expect(result.correct).toBe(false)
    expect(result.expected).toBe("")
    expect(result.operations).toEqual([
      {
        type: "insertion",
        expected: null,
        typed: "M",
        expectedPosition: null,
        typedPosition: 1,
      },
      {
        type: "insertion",
        expected: null,
        typed: "K",
        expectedPosition: null,
        typedPosition: 2,
      },
    ])
    expect(result.firstMismatch).toEqual({
      type: "insertion",
      expected: null,
      typed: "M",
      expectedPosition: null,
      typedPosition: 1,
    })
  })

  it("treats two empty chains as correct", () => {
    const result = diffChainAnswer("", "")

    expect(result.correct).toBe(true)
    expect(result.operations).toEqual([])
    expect(result.firstMismatch).toBeNull()
  })
})

describe("diff aliases", () => {
  it("exposes the same engine under chain and peptide-answer names", () => {
    expect(diffChain).toBe(diffChainAnswer)
    expect(diffPeptideAnswer).toBe(diffChainAnswer)
  })
})
