import { beforeAll, describe, expect, it } from "vitest"
import { ensureRdkit } from "@/lib/molecules/render/rdkit-engine"
import { compareStructures } from "@/lib/molecules/render/structure-diff"

const BETA_GLUCOSE = "C([C@@H]1[C@H]([C@@H]([C@H]([C@@H](O1)O)O)O)O)O"
const BETA_GALACTOSE = "C([C@@H]1[C@@H]([C@@H]([C@H]([C@@H](O1)O)O)O)O)O"
const BETA_RIBOSE = "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H]1O"
const BETA_DEOXYRIBOSE = "OC[C@H]1O[C@@H](O)C[C@@H]1O"
const ADENINE = "NC1=NC=NC2=C1N=CN2"
const GUANINE = "C1=NC2=C(N1)N=C(NC2=O)N"

beforeAll(async () => {
  await ensureRdkit()
})

describe("compareStructures", () => {
  it("finds no difference for alternate traversals or aromatic/Kekulé forms", () => {
    const reversed = compareStructures("CCO", "OCC")
    expect(reversed?.hasDifference).toBe(false)
    expect(reversed?.commonAtomCount).toBe(3)
    expect(reversed?.selected.atoms.size).toBe(0)

    const aromatic = compareStructures("c1ccccc1", "C1=CC=CC=C1")
    expect(aromatic?.hasDifference).toBe(false)
    expect(aromatic?.selected.bonds.size).toBe(0)

    const symmetricRing = compareStructures("CC(=O)Nc1ccc(O)cc1", "c1cc(O)ccc1NC(C)=O")
    expect(symmetricRing?.hasDifference).toBe(false)
    expect(symmetricRing?.selected.atoms.size).toBe(0)

    const meso = compareStructures("C[C@H](O)[C@@H](C)O", "C[C@@H](O)[C@H](C)O")
    expect(meso?.hasDifference).toBe(false)
    expect(meso?.stereochemistry).toBe(false)
  })

  it("isolates a glucose/galactose epimer without marking the whole molecule", () => {
    const diff = compareStructures(BETA_GLUCOSE, BETA_GALACTOSE)
    expect(diff).not.toBeNull()
    expect(diff?.commonAtomCount).toBe(12)
    expect(diff?.missingFromSelected).toBe(0)
    expect(diff?.extraInSelected).toBe(0)
    expect(diff?.stereochemistry).toBe(true)
    expect(diff?.selected.atoms.has(2)).toBe(true)
    expect(diff?.correct.atoms.has(2)).toBe(true)
    expect(diff?.selected.atoms.size).toBeLessThan(12)
    expect(diff?.selected.bonds.size).toBeGreaterThan(0)
  })

  it("marks formal charge and isotope differences on the mapped atoms", () => {
    const charged = compareStructures("CN", "C[NH3+]")
    expect(charged?.commonAtomCount).toBe(2)
    expect(charged?.selected.atoms.has(1)).toBe(true)
    expect(charged?.correct.atoms.has(1)).toBe(true)

    const isotope = compareStructures("CC", "[13CH3]C")
    expect(isotope?.commonAtomCount).toBe(2)
    expect(isotope?.selected.atoms.has(0)).toBe(true)
    expect(isotope?.correct.atoms.has(0)).toBe(true)
  })

  it("marks E/Z bond stereochemistry even when connectivity is identical", () => {
    const diff = compareStructures("C/C=C/C", "C/C=C\\C")
    expect(diff).not.toBeNull()
    expect(diff?.commonAtomCount).toBe(4)
    expect(diff?.stereochemistry).toBe(true)
    expect(diff?.selected.bonds.has(1)).toBe(true)
    expect(diff?.correct.bonds.has(1)).toBe(true)
  })

  it("marks a missing hydroxyl and its attachment site on both structures", () => {
    const diff = compareStructures(BETA_DEOXYRIBOSE, BETA_RIBOSE)
    expect(diff).not.toBeNull()
    expect(diff?.missingFromSelected).toBe(1)
    expect(diff?.extraInSelected).toBe(0)
    expect(diff?.correct.atoms.size).toBeGreaterThan(0)
    expect(diff?.selected.atoms.size).toBeGreaterThan(0)
    expect(diff?.correct.bonds.size).toBeGreaterThan(0)
    expect(diff?.selected.bonds.size).toBeGreaterThan(0)
    expect(diff?.commonAtomCount).toBe(9)
  })

  it("retains the shared purine core while marking adenine/guanine differences", () => {
    const diff = compareStructures(ADENINE, GUANINE)
    expect(diff).not.toBeNull()
    expect(diff?.hasDifference).toBe(true)
    expect(diff?.commonAtomCount).toBeGreaterThan(5)
    expect(diff?.selected.atoms.size).toBeLessThan(10)
    expect(diff?.correct.atoms.size).toBeLessThan(11)
  })

  it("falls back safely for invalid structures", () => {
    expect(compareStructures("not a molecule", "CCO")).toBeNull()
  })
})
