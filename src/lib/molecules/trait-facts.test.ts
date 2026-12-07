import { describe, expect, it } from "vitest"
import type { Biomolecule } from "@/lib/biomolecules-api"
import { moleculeTraitFacts } from "@/lib/molecules/trait-facts"

function molecule(traits: Record<string, string>, slug = "ala"): Biomolecule {
  return {
    id: slug,
    slug,
    name: "Alanin",
    smiles: "C",
    categorySlug: "aminokyseliny",
    position: 0,
    traits,
  }
}

describe("moleculeTraitFacts", () => {
  it("returns only the facts the molecule carries, in display order", () => {
    const facts = moleculeTraitFacts(
      molecule({
        oneLetter: "A",
        abbreviation: "Ala",
        sideChain: "nonpolar",
        charge: "neutral",
        polarity: "hydrophobic",
        essential: "true",
      }),
    )
    expect(facts).toEqual([
      { kind: "oneLetter", value: "A" },
      { kind: "abbreviation", value: "Ala" },
      { kind: "sideChain", value: "nonpolar" },
      { kind: "charge", value: "neutral" },
      { kind: "polarity", value: "hydrophobic" },
      { kind: "essential", value: "true" },
    ])
  })

  it("resolves pairing slugs to names", () => {
    const all = [molecule({}, "adenin"), molecule({}, "uracil")]
    const facts = moleculeTraitFacts(molecule({ pairsWith: "uracil,missing" }, "adenin"), all)
    expect(facts).toEqual([
      { kind: "pairsWith", value: "Alanin, missing", relatedSlugs: ["uracil", "missing"] },
    ])
  })

  it("ignores blank traits and handles a missing molecule", () => {
    expect(moleculeTraitFacts(undefined)).toEqual([])
    expect(moleculeTraitFacts(molecule({ oneLetter: "  " }))).toEqual([])
  })
})
