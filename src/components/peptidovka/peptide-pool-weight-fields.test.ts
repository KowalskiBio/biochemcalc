import { describe, expect, it } from "vitest"

import {
  formatPeptideWeight,
  initialPeptideTestWeightTexts,
  isPeptideWeightValid,
  parsePeptideWeight,
  STANDARD_AMINO_ACID_SLUGS,
} from "./peptide-pool-weight-fields"

describe("Peptidovka weight drafts", () => {
  it("accepts Czech and dotted decimals across the full inclusive range", () => {
    expect(parsePeptideWeight("0,001")).toBe(0.001)
    expect(parsePeptideWeight("1.0")).toBe(1)
    expect(isPeptideWeightValid(parsePeptideWeight("0"))).toBe(true)
    expect(isPeptideWeightValid(parsePeptideWeight("1"))).toBe(true)
    expect(isPeptideWeightValid(parsePeptideWeight("1,001"))).toBe(false)
    expect(isPeptideWeightValid(parsePeptideWeight("not-a-number"))).toBe(false)
  })

  it("normalizes valid drafts to exactly two dotted decimal places", () => {
    expect(formatPeptideWeight(0.5)).toBe("0.50")
    expect(formatPeptideWeight(0.001)).toBe("0.00")
    expect(formatPeptideWeight(0)).toBe("0.00")
    expect(formatPeptideWeight(1)).toBe("1.00")
  })

  it("defaults assigned tests to exactly the standard twenty", () => {
    const weights = initialPeptideTestWeightTexts()
    expect(Object.keys(weights)).toHaveLength(20)
    expect(Object.keys(weights).sort()).toEqual([...STANDARD_AMINO_ACID_SLUGS].sort())
    expect(new Set(Object.values(weights))).toEqual(new Set(["1.00"]))
    expect(weights.sec).toBeUndefined()
    expect(weights.pyl).toBeUndefined()
    expect(weights.custom).toBeUndefined()
  })
})
