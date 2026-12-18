import type { Biomolecule } from "@/lib/biomolecules-api"
import { TRAIT, traitOf } from "@/lib/molecules"

/**
 * A single teachable fact about a molecule, in library vocabulary. The UI
 * localizes `kind` to a label and `value` through the category's value map,
 * so the same helper works for amino acids, bases, sugars, and custom
 * categories without embedding translations here.
 */
export type TraitFactKind =
  | "oneLetter"
  | "abbreviation"
  | "sideChain"
  | "charge"
  | "polarity"
  | "ringSystem"
  | "anomer"
  | "ringForm"
  | "deoxy"
  | "essential"
  | "pairsWith"

export interface TraitFact {
  kind: TraitFactKind
  value: string
  /** For `pairsWith`: the raw slug list, so callers can resolve names. */
  relatedSlugs?: string[]
}

function rawTrait(molecule: Biomolecule, key: string): string | undefined {
  const value = molecule.traits[key]
  return value !== undefined && value.trim().length > 0 ? value : undefined
}

/**
 * The facts worth showing as feedback after a mistake: short, explicit,
 * and only those the molecule actually carries. The order is stable so the
 * explanation reads the same for every student.
 */
export function moleculeTraitFacts(
  molecule: Biomolecule | undefined,
  allMolecules: readonly Biomolecule[] = [],
): TraitFact[] {
  if (!molecule) return []
  const facts: TraitFact[] = []
  const add = (kind: TraitFactKind, value: string | undefined) => {
    if (value !== undefined && value.length > 0) facts.push({ kind, value })
  }

  add("oneLetter", traitOf(molecule, TRAIT.oneLetter))
  add("abbreviation", traitOf(molecule, TRAIT.abbreviation))
  add("sideChain", traitOf(molecule, TRAIT.sideChain))
  add("charge", traitOf(molecule, TRAIT.charge))
  add("polarity", traitOf(molecule, TRAIT.polarity))
  add("ringSystem", traitOf(molecule, TRAIT.ringSystem))
  add("anomer", rawTrait(molecule, "anomer"))
  add("ringForm", rawTrait(molecule, "ringForm"))
  add("deoxy", rawTrait(molecule, "deoxy"))
  if (traitOf(molecule, TRAIT.essential) === "true") {
    facts.push({ kind: "essential", value: "true" })
  }
  const pairsWith = traitOf(molecule, TRAIT.pairsWith)
  if (pairsWith !== undefined) {
    const slugs = pairsWith
      .split(",")
      .map((slug) => slug.trim())
      .filter((slug) => slug.length > 0)
    if (slugs.length > 0) {
      const names = slugs.map(
        (slug) => allMolecules.find((candidate) => candidate.slug === slug)?.name ?? slug,
      )
      facts.push({ kind: "pairsWith", value: names.join(", "), relatedSlugs: slugs })
    }
  }
  return facts
}
