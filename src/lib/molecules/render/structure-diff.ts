// Stereo-aware molecular comparison for wrong-answer feedback.
//
// RDKit's maximum common substructure supplies an atom mapping even when the
// two SMILES use different atom orders. Everything outside that common graph
// is different; mapped bonds must also have the same order. CIP atom/bond
// tags then catch epimers and E/Z isomers whose connectivity is identical.

import {
  getRdkitIfReady,
  type Mol,
  type MolBondSnapshot,
  type MolGraphSnapshot,
  parseMol,
  type RdkitModule,
  snapshotFromMol,
} from "@/lib/molecules/render/rdkit-engine"

export interface StructureHighlight {
  atoms: ReadonlySet<number>
  bonds: ReadonlySet<number>
}

export interface StructureDiff {
  selected: StructureHighlight
  correct: StructureHighlight
  /** Number of atoms in the mapped common substructure. */
  commonAtomCount: number
  /** Atoms present in the correct answer but absent from the student's pick. */
  missingFromSelected: number
  /** Extra atoms present only in the student's pick. */
  extraInSelected: number
  /** True when a mapped CIP atom or bond configuration differs. */
  stereochemistry: boolean
  /** False for identical structures (including alternate SMILES traversals). */
  hasDifference: boolean
}

interface MutableHighlight {
  atoms: Set<number>
  bonds: Set<number>
}

interface SubstructureMatch {
  atoms?: number[]
  bonds?: number[]
}

interface StereoTags {
  CIP_atoms?: [number, string][]
  /** Begin atom, end atom and the CIP configuration (RDKit's tuple shape). */
  CIP_bonds?: [number, number, string][]
}

interface AtomProperties {
  chg?: number
  isotope?: number
}

function atomProperties(mol: Mol): AtomProperties[] {
  const json = JSON.parse(mol.get_json()) as {
    molecules?: { atoms?: AtomProperties[] }[]
  }
  return json.molecules?.[0]?.atoms ?? []
}

function mutableHighlight(): MutableHighlight {
  return { atoms: new Set<number>(), bonds: new Set<number>() }
}

function publicHighlight(highlight: MutableHighlight): StructureHighlight {
  return { atoms: highlight.atoms, bonds: highlight.bonds }
}

function matchInto(mol: Mol, query: Mol): Required<SubstructureMatch> {
  const match = JSON.parse(
    mol.get_substruct_match(query, JSON.stringify({ useChirality: false })),
  ) as SubstructureMatch
  return { atoms: match.atoms ?? [], bonds: match.bonds ?? [] }
}

function stereoTags(mol: Mol): StereoTags {
  return JSON.parse(mol.get_stereo_tags()) as StereoTags
}

function bondKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function bondLookup(snapshot: MolGraphSnapshot): Map<string, { index: number; order: number }> {
  const lookup = new Map<string, { index: number; order: number }>()
  snapshot.bonds.forEach((bond, index) => {
    lookup.set(bondKey(bond.beginIdx, bond.endIdx), { index, order: bond.order })
  })
  return lookup
}

function markAtom(highlight: MutableHighlight, atom: number, snapshot: MolGraphSnapshot): void {
  highlight.atoms.add(atom)
  snapshot.bonds.forEach((bond, index) => {
    if (bond.beginIdx === atom || bond.endIdx === atom) highlight.bonds.add(index)
  })
}

function markBond(highlight: MutableHighlight, bond: MolBondSnapshot, index: number): void {
  highlight.bonds.add(index)
  highlight.atoms.add(bond.beginIdx)
  highlight.atoms.add(bond.endIdx)
}

/**
 * Compare a student's selected SMILES with the correct one. Returns null for
 * invalid input or when RDKit cannot build a comparison; callers then use a
 * generic textual fallback and still draw both structures side by side.
 * Requires `await ensureRdkit()` before calling.
 */
export function compareStructures(
  selectedSmiles: string,
  correctSmiles: string,
): StructureDiff | null {
  const rdkit = getRdkitIfReady()
  if (rdkit === null) {
    throw new Error("RDKit is not initialized; await ensureRdkit() before comparing molecules")
  }

  const selectedMol = parseMol(selectedSmiles)
  const correctMol = parseMol(correctSmiles)
  if (selectedMol === null || correctMol === null) {
    selectedMol?.delete()
    correctMol?.delete()
    return null
  }

  let mcs: Mol | null = null
  let molecules: InstanceType<RdkitModule["MolList"]> | null = null
  try {
    // Canonical isomeric SMILES is a trustworthy identity fast path. Besides
    // avoiding MCS work, it prevents independent symmetric-ring matches from
    // inventing differences between equivalent SMILES traversals.
    if (selectedMol.get_smiles() === correctMol.get_smiles()) {
      return {
        selected: { atoms: new Set<number>(), bonds: new Set<number>() },
        correct: { atoms: new Set<number>(), bonds: new Set<number>() },
        commonAtomCount: selectedMol.get_num_atoms(),
        missingFromSelected: 0,
        extraInSelected: 0,
        stereochemistry: false,
        hasDifference: false,
      }
    }

    molecules = new rdkit.MolList()
    molecules.append(selectedMol)
    molecules.append(correctMol)
    mcs = rdkit.get_mcs_as_mol(
      molecules,
      JSON.stringify({
        Timeout: 1,
        MatchChiralTag: false,
        MatchValences: false,
        RingMatchesRingOnly: false,
        CompleteRingsOnly: false,
        AtomCompare: "CompareElements",
        BondCompare: "CompareOrder",
      }),
    )

    const selectedMatch = mcs === null ? { atoms: [], bonds: [] } : matchInto(selectedMol, mcs)
    const correctMatch = mcs === null ? { atoms: [], bonds: [] } : matchInto(correctMol, mcs)
    const selectedToCorrect = new Map<number, number>()
    const correctToSelected = new Map<number, number>()
    const commonAtomCount = Math.min(selectedMatch.atoms.length, correctMatch.atoms.length)
    for (let index = 0; index < commonAtomCount; index++) {
      const selected = selectedMatch.atoms[index]
      const correct = correctMatch.atoms[index]
      selectedToCorrect.set(selected, correct)
      correctToSelected.set(correct, selected)
    }

    const selected = mutableHighlight()
    const correct = mutableHighlight()
    const selectedSnapshot = snapshotFromMol(selectedMol)
    const correctSnapshot = snapshotFromMol(correctMol)
    const selectedProperties = atomProperties(selectedMol)
    const correctProperties = atomProperties(correctMol)

    // MCS intentionally ignores charge/isotope labels while aligning the
    // skeleton. Compare them explicitly so protonation and isotope changes do
    // not disappear from an otherwise identical graph.
    for (const [selectedAtom, correctAtom] of selectedToCorrect) {
      const a = selectedProperties[selectedAtom]
      const b = correctProperties[correctAtom]
      if ((a?.chg ?? 0) === (b?.chg ?? 0) && (a?.isotope ?? 0) === (b?.isotope ?? 0)) continue
      markAtom(selected, selectedAtom, selectedSnapshot)
      markAtom(correct, correctAtom, correctSnapshot)
    }

    for (const atom of selectedSnapshot.atoms) {
      if (!selectedToCorrect.has(atom.idx)) markAtom(selected, atom.idx, selectedSnapshot)
    }
    for (const atom of correctSnapshot.atoms) {
      if (!correctToSelected.has(atom.idx)) markAtom(correct, atom.idx, correctSnapshot)
    }

    // Mark the mapped attachment site too, so the student's structure shows
    // WHERE a group is missing or added, not only the other structure's group.
    selectedSnapshot.bonds.forEach((bond, index) => {
      const beginMapped = selectedToCorrect.has(bond.beginIdx)
      const endMapped = selectedToCorrect.has(bond.endIdx)
      if (beginMapped === endMapped) return
      markBond(selected, bond, index)
      const mapped = beginMapped ? bond.beginIdx : bond.endIdx
      markAtom(selected, mapped, selectedSnapshot)
      const counterpart = selectedToCorrect.get(mapped)
      if (counterpart !== undefined) markAtom(correct, counterpart, correctSnapshot)
    })
    correctSnapshot.bonds.forEach((bond, index) => {
      const beginMapped = correctToSelected.has(bond.beginIdx)
      const endMapped = correctToSelected.has(bond.endIdx)
      if (beginMapped === endMapped) return
      markBond(correct, bond, index)
      const mapped = beginMapped ? bond.beginIdx : bond.endIdx
      markAtom(correct, mapped, correctSnapshot)
      const counterpart = correctToSelected.get(mapped)
      if (counterpart !== undefined) markAtom(selected, counterpart, selectedSnapshot)
    })

    const correctBonds = bondLookup(correctSnapshot)
    selectedSnapshot.bonds.forEach((bond, index) => {
      const begin = selectedToCorrect.get(bond.beginIdx)
      const end = selectedToCorrect.get(bond.endIdx)
      if (begin === undefined || end === undefined) return
      const counterpart = correctBonds.get(bondKey(begin, end))
      if (counterpart === undefined || counterpart.order !== bond.order) {
        markBond(selected, bond, index)
        if (counterpart !== undefined) {
          markBond(correct, correctSnapshot.bonds[counterpart.index], counterpart.index)
        }
      }
    })
    const selectedBonds = bondLookup(selectedSnapshot)
    correctSnapshot.bonds.forEach((bond, index) => {
      const begin = correctToSelected.get(bond.beginIdx)
      const end = correctToSelected.get(bond.endIdx)
      if (begin === undefined || end === undefined) return
      const counterpart = selectedBonds.get(bondKey(begin, end))
      if (counterpart === undefined || counterpart.order !== bond.order) {
        markBond(correct, bond, index)
        if (counterpart !== undefined) {
          markBond(selected, selectedSnapshot.bonds[counterpart.index], counterpart.index)
        }
      }
    })

    let stereochemistry = false
    const selectedStereo = stereoTags(selectedMol)
    const correctStereo = stereoTags(correctMol)
    const correctAtomStereo = new Map(correctStereo.CIP_atoms ?? [])
    for (const [atom, tag] of selectedStereo.CIP_atoms ?? []) {
      const counterpart = selectedToCorrect.get(atom)
      if (counterpart === undefined) continue
      if (correctAtomStereo.get(counterpart) === tag) continue
      stereochemistry = true
      markAtom(selected, atom, selectedSnapshot)
      markAtom(correct, counterpart, correctSnapshot)
    }
    const selectedAtomStereo = new Map(selectedStereo.CIP_atoms ?? [])
    for (const [atom, tag] of correctStereo.CIP_atoms ?? []) {
      const counterpart = correctToSelected.get(atom)
      if (counterpart === undefined || selectedAtomStereo.get(counterpart) === tag) continue
      stereochemistry = true
      markAtom(correct, atom, correctSnapshot)
      markAtom(selected, counterpart, selectedSnapshot)
    }

    const stereoByBond = (tags: [number, number, string][] | undefined) =>
      new Map((tags ?? []).map(([begin, end, tag]) => [bondKey(begin, end), tag]))
    const selectedBondStereo = stereoByBond(selectedStereo.CIP_bonds)
    const correctBondStereo = stereoByBond(correctStereo.CIP_bonds)
    selectedSnapshot.bonds.forEach((bond, index) => {
      const tag = selectedBondStereo.get(bondKey(bond.beginIdx, bond.endIdx))
      if (tag === undefined) return
      const begin = selectedToCorrect.get(bond.beginIdx)
      const end = selectedToCorrect.get(bond.endIdx)
      if (begin === undefined || end === undefined) return
      const counterpart = correctBonds.get(bondKey(begin, end))
      if (counterpart === undefined || correctBondStereo.get(bondKey(begin, end)) === tag) return
      stereochemistry = true
      markBond(selected, bond, index)
      markBond(correct, correctSnapshot.bonds[counterpart.index], counterpart.index)
    })
    correctSnapshot.bonds.forEach((bond, index) => {
      const tag = correctBondStereo.get(bondKey(bond.beginIdx, bond.endIdx))
      if (tag === undefined) return
      const begin = correctToSelected.get(bond.beginIdx)
      const end = correctToSelected.get(bond.endIdx)
      if (begin === undefined || end === undefined) return
      const counterpart = selectedBonds.get(bondKey(begin, end))
      if (counterpart === undefined || selectedBondStereo.get(bondKey(begin, end)) === tag) return
      stereochemistry = true
      markBond(correct, bond, index)
      markBond(selected, selectedSnapshot.bonds[counterpart.index], counterpart.index)
    })

    const missingFromSelected = correctSnapshot.atoms.length - commonAtomCount
    const extraInSelected = selectedSnapshot.atoms.length - commonAtomCount
    return {
      selected: publicHighlight(selected),
      correct: publicHighlight(correct),
      commonAtomCount,
      missingFromSelected,
      extraInSelected,
      stereochemistry,
      hasDifference:
        selected.atoms.size > 0 ||
        selected.bonds.size > 0 ||
        correct.atoms.size > 0 ||
        correct.bonds.size > 0,
    }
  } catch {
    return null
  } finally {
    mcs?.delete()
    molecules?.delete()
    selectedMol.delete()
    correctMol.delete()
  }
}
