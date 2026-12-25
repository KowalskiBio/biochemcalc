// @vitest-environment jsdom
// Focused regression battery for the peptide backbone bend: determinism,
// amount gating, graph/stereo/ring/trans invariants with real RDKit layouts,
// and the shared render/export pipeline (including the N-left re-anchoring
// that makes the bent drawing independent of a stale `orientationDeg`).

import { beforeAll, describe, expect, it } from "vitest"
import { transformPoints } from "@/lib/molecules/orientation"
import {
  prepareSvgForExport,
  renderStructureForExport,
} from "@/lib/molecules/render/export-structure"
import { prepareStructureRender } from "@/lib/molecules/render/haworth-rdkit"
import { ensureRdkit, parseMol, snapshotFromMol } from "@/lib/molecules/render/rdkit-engine"
import { renderStructure } from "@/lib/molecules/render/render-structure"
import {
  type BentPeptideLayout,
  backboneAxesOf,
  backboneResiduesOf,
  bendPeptideBackbone,
} from "@/lib/peptides/backbone"
import { peptideParts } from "@/lib/peptides/synthesize"

beforeAll(async () => {
  await ensureRdkit()
})

const CHAIN = ["ala", "gly", "ser", "lys", "met", "val"]
const PRO_N = ["pro", "ala", "gly", "ser"]
const PRO_MID = ["gly", "pro", "ala", "val"]
const STEREO = ["ile", "thr", "ala", "ile"]
const AROMA = ["phe", "his", "trp", "tyr"]
const ALL_CHAINS = [CHAIN, PRO_N, PRO_MID, STEREO, AROMA]
const SEEDS = [1, 2, 3, 4, 5]

function partsOf(slugs: string[]) {
  const parts = peptideParts(slugs)
  if (parts === null) throw new Error(`synthesis failed: ${slugs.join(",")}`)
  return parts
}

function straightMolblock(smiles: string): string {
  const prepared = prepareStructureRender(smiles, { natural: true, bondLength: 28 })
  if (prepared === null) throw new Error(`prepare failed: ${smiles}`)
  return prepared.molblock
}

function snapshotOf(molblock: string) {
  const mol = parseMol(molblock)
  if (mol === null) throw new Error("molblock did not parse")
  try {
    return snapshotFromMol(mol)
  } finally {
    mol.delete()
  }
}

function canonicalOf(molblock: string): string {
  const mol = parseMol(molblock)
  if (mol === null) throw new Error("molblock did not parse")
  try {
    return mol.get_smiles()
  } finally {
    mol.delete()
  }
}

function bendOf(slugs: string[], amount: number, seed: number): BentPeptideLayout {
  const parts = partsOf(slugs)
  const bent = bendPeptideBackbone(straightMolblock(parts.smiles), {
    amount,
    seed,
    nIndex: parts.nIndex,
  })
  if (bent === null) throw new Error(`bend returned null for ${slugs.join(",")}`)
  return bent
}

/** Median bond length of a molblock's own layout, for clearance expectations. */
function bondLengthOf(molblock: string): number {
  const snapshot = snapshotOf(molblock)
  const lengths: number[] = []
  for (const bond of snapshot.bonds) {
    const a = snapshot.atoms[bond.beginIdx]?.pos
    const b = snapshot.atoms[bond.endIdx]?.pos
    if (a === undefined || b === undefined) continue
    const length = Math.hypot(b.x - a.x, b.y - a.y)
    if (length > 1e-9) lengths.push(length)
  }
  lengths.sort((a, b) => a - b)
  const middle = Math.floor(lengths.length / 2)
  return lengths.length % 2 === 0 ? (lengths[middle - 1] + lengths[middle]) / 2 : lengths[middle]
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }): number {
  return Math.hypot(b.x - a.x, b.y - a.y)
}

/** Pairwise distances inside every ring, as a rigidity fingerprint. */
function ringFingerprints(molblock: string): number[][] {
  const snapshot = snapshotOf(molblock)
  return snapshot.rings.map((ring) => {
    const distances: number[] = []
    for (let i = 0; i < ring.members.length; i += 1) {
      for (let j = i + 1; j < ring.members.length; j += 1) {
        distances.push(
          distance(snapshot.atoms[ring.members[i]].pos, snapshot.atoms[ring.members[j]].pos),
        )
      }
    }
    return distances
  })
}

/** Cross-product side of `x` relative to the directed line `a → b`. */
function sideOf(
  x: { x: number; y: number },
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  return Math.sign((b.x - a.x) * (x.y - a.y) - (b.y - a.y) * (x.x - a.x))
}

/**
 * Trans-signature per peptide bond: for each C'(i)–N(i+1) the product of the
 * sides of the flanking Cα(i) and Cα(i+1) relative to the amide line – the
 * 2D reading of IUPAC ω (Cα(i)–C'–N–Cα(i+1)). A trans peptide bond draws the
 * Cα's on opposite sides, i.e. the product is negative; the bend must
 * preserve it because no reflection ever cuts the amide bond.
 */
function transSignatures(molblock: string, nIndex: number): number[] {
  const snapshot = snapshotOf(molblock)
  const atoms = snapshot.atoms
  const residues = backboneResiduesOf(snapshot, nIndex)
  if (residues === null) throw new Error("backbone walk failed")
  const signatures: number[] = []
  for (let i = 0; i + 1 < residues.length; i += 1) {
    const cPrime = residues[i].cPrime
    const nextNitrogen = residues[i + 1].n
    const c = atoms[cPrime].pos
    const n = atoms[nextNitrogen].pos
    signatures.push(
      sideOf(atoms[residues[i].cAlpha].pos, c, n) * sideOf(atoms[residues[i + 1].cAlpha].pos, c, n),
    )
  }
  return signatures
}

/** Global readability metrics over a whole molblock layout. */
function layoutMetrics(molblock: string) {
  const snapshot = snapshotOf(molblock)
  const atoms = snapshot.atoms
  const bonded = atoms.map(() => new Set<number>())
  for (const bond of snapshot.bonds) {
    bonded[bond.beginIdx].add(bond.endIdx)
    bonded[bond.endIdx].add(bond.beginIdx)
  }
  let minAtomSq = Number.POSITIVE_INFINITY
  for (let i = 0; i < atoms.length; i += 1) {
    for (let j = i + 1; j < atoms.length; j += 1) {
      if (bonded[i].has(j)) continue
      const dx = atoms[i].pos.x - atoms[j].pos.x
      const dy = atoms[i].pos.y - atoms[j].pos.y
      minAtomSq = Math.min(minAtomSq, dx * dx + dy * dy)
    }
  }
  let crossings = 0
  for (let a = 0; a < snapshot.bonds.length; a += 1) {
    for (let b = a + 1; b < snapshot.bonds.length; b += 1) {
      const first = snapshot.bonds[a]
      const second = snapshot.bonds[b]
      const shared =
        first.beginIdx === second.beginIdx ||
        first.beginIdx === second.endIdx ||
        first.endIdx === second.beginIdx ||
        first.endIdx === second.endIdx
      if (shared) continue
      if (
        segmentsCrossRaw(
          atoms[first.beginIdx].pos,
          atoms[first.endIdx].pos,
          atoms[second.beginIdx].pos,
          atoms[second.endIdx].pos,
        )
      ) {
        crossings += 1
      }
    }
  }
  return { minAtomSq, crossings }
}

function segmentsCrossRaw(
  a1: { x: number; y: number },
  a2: { x: number; y: number },
  b1: { x: number; y: number },
  b2: { x: number; y: number },
): boolean {
  const cross = (
    o: { x: number; y: number },
    p: { x: number; y: number },
    q: { x: number; y: number },
  ) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x)
  const d1 = cross(b1, b2, a1)
  const d2 = cross(b1, b2, a2)
  const d3 = cross(a1, a2, b1)
  const d4 = cross(a1, a2, b2)
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

function markupOf(smiles: string, overrides: Record<string, unknown> = {}): string {
  const rendered = renderStructure(smiles, {
    width: 160,
    height: 160,
    theme: "light",
    bondLength: 28,
    natural: true,
    ...overrides,
  })
  if (rendered === null) throw new Error(`render failed: ${smiles}`)
  return rendered.svg.outerHTML
}

describe("bendPeptideBackbone", () => {
  it("keeps amount 0 on the straight geometry", () => {
    for (const slugs of ALL_CHAINS) {
      const parts = partsOf(slugs)
      const straight = straightMolblock(parts.smiles)
      const bent = bendPeptideBackbone(straight, {
        amount: 0,
        seed: 9,
        nIndex: parts.nIndex,
      })
      expect(bent, slugs.join(",")).not.toBeNull()
      expect(bent?.applied, slugs.join(",")).toBe(0)
      expect(bent?.molblock, slugs.join(",")).toBe(straight)
    }
  })

  it("is deterministic per seed and varies across seeds", () => {
    expect(bendOf(CHAIN, 1, 7)).toEqual(bendOf(CHAIN, 1, 7))
    // At amount 1 every axis is attempted, so the seed only shows through at
    // intermediate amounts, where it picks which subset of axes folds.
    const distinct = new Set(SEEDS.map((seed) => bendOf(CHAIN, 0.6, seed).molblock))
    expect(distinct.size).toBeGreaterThan(1)
  })

  it("folds long chains at amount 1, including stereopeptides and proline", () => {
    for (const slugs of ALL_CHAINS) {
      const applied = SEEDS.map((seed) => bendOf(slugs, 1, seed).applied)
      // Every chain vocabulary must produce at least one folded seed; this
      // also proves the stereo restore path succeeds for ile/thr (a failed
      // parity restore would revert to applied 0).
      expect(Math.max(...applied), slugs.join(",")).toBeGreaterThan(0)
    }
  })

  it("attempts more folds for higher amounts", () => {
    // Attempt sets are nested in `amount`, so folding grows with it in
    // aggregate (not strictly per seed: one extra early reflection can block
    // a later one). Deterministic seeds keep this stable.
    for (const slugs of [CHAIN, STEREO]) {
      const atLow = SEEDS.reduce((sum, seed) => sum + bendOf(slugs, 0.2, seed).applied, 0)
      const atHigh = SEEDS.reduce((sum, seed) => sum + bendOf(slugs, 1, seed).applied, 0)
      expect(atHigh, slugs.join(",")).toBeGreaterThan(atLow)
      expect(atLow, slugs.join(",")).toBeGreaterThanOrEqual(0)
    }
  })

  it("preserves the molecular graph and stereochemistry (canonical SMILES)", () => {
    for (const slugs of ALL_CHAINS) {
      const parts = partsOf(slugs)
      const straight = straightMolblock(parts.smiles)
      for (const seed of SEEDS) {
        const bent = bendOf(slugs, 1, seed)
        expect(canonicalOf(bent.molblock), `${slugs.join(",")} seed ${seed}`).toBe(
          canonicalOf(straight),
        )
      }
    }
  })

  it("keeps rings rigid", () => {
    for (const slugs of [PRO_N, PRO_MID, AROMA]) {
      const parts = partsOf(slugs)
      const straight = ringFingerprints(straightMolblock(parts.smiles))
      expect(straight.length, slugs.join(",")).toBeGreaterThan(0)
      for (const seed of SEEDS) {
        const bent = ringFingerprints(bendOf(slugs, 1, seed).molblock)
        expect(bent, slugs.join(",")).toHaveLength(straight.length)
        bent.forEach((distances, ring) => {
          distances.forEach((value, pair) => {
            expect(value, `${slugs.join(",")} seed ${seed} ring ${ring} pair ${pair}`).toBeCloseTo(
              straight[ring][pair],
              3,
            )
          })
        })
      }
    }
  })

  it("keeps every peptide bond trans", () => {
    for (const slugs of ALL_CHAINS) {
      const parts = partsOf(slugs)
      const straight = transSignatures(straightMolblock(parts.smiles), parts.nIndex)
      expect(straight.length, slugs.join(",")).toBeGreaterThan(0)
      expect(
        straight.every((value) => value < 0),
        `${slugs.join(",")} straight is trans`,
      ).toBe(true)
      for (const seed of SEEDS) {
        const bent = transSignatures(bendOf(slugs, 1, seed).molblock, parts.nIndex)
        expect(bent, `${slugs.join(",")} seed ${seed}`).toEqual(straight)
      }
    }
  })

  it("never proposes ring bonds as axes", () => {
    for (const slugs of [PRO_N, PRO_MID, AROMA]) {
      const parts = partsOf(slugs)
      const snapshot = snapshotOf(straightMolblock(parts.smiles))
      const axes = backboneAxesOf(snapshot, parts.nIndex)
      expect(axes, slugs.join(",")).not.toBeNull()
      if (axes === null) continue
      for (const axis of axes) {
        const inSameRing = snapshot.rings.some(
          (ring) => ring.members.includes(axis.u) && ring.members.includes(axis.v),
        )
        expect(inSameRing, `${slugs.join(",")} axis ${axis.u}-${axis.v}`).toBe(false)
      }
    }
  })

  it("keeps the folded drawing readable (no crossings, sane clearances)", () => {
    for (const slugs of ALL_CHAINS) {
      const parts = partsOf(slugs)
      const straight = straightMolblock(parts.smiles)
      const straightMetrics = layoutMetrics(straight)
      expect(straightMetrics.crossings, `${slugs.join(",")} straight has no crossings`).toBe(0)
      const bondLength = bondLengthOf(straight)
      for (const seed of SEEDS) {
        const bent = bendOf(slugs, 1, seed)
        if (bent.applied === 0) continue
        const metrics = layoutMetrics(bent.molblock)
        expect(metrics.crossings, `${slugs.join(",")} seed ${seed} crossings`).toBe(0)
        // The folded layout is never tighter than both the straight layout
        // and the module's own clearance promise (0.75 bond lengths).
        const allowed = Math.min(straightMetrics.minAtomSq, (0.75 * bondLength) ** 2)
        expect(metrics.minAtomSq, `${slugs.join(",")} seed ${seed} clearance`).toBeGreaterThan(
          allowed - 1e-6,
        )
      }
    }
  })

  it("anchors N-left from the final bent coordinates", () => {
    for (const slugs of ALL_CHAINS) {
      const parts = partsOf(slugs)
      for (const seed of SEEDS) {
        const bent = bendOf(slugs, 1, seed)
        const snapshot = snapshotOf(bent.molblock)
        const rotated = transformPoints(
          snapshot.atoms.map((atom) => atom.pos),
          bent.orientationDeg,
          false,
        )
        const from = rotated[parts.nIndex]
        const to = rotated[rotated.length - 1]
        expect(Math.abs(from.y - to.y), `${slugs.join(",")} seed ${seed} level`).toBeLessThan(1e-3)
        expect(from.x, `${slugs.join(",")} seed ${seed} N-left`).toBeLessThan(to.x)
      }
    }
  })

  it("returns null for non-peptide inputs", () => {
    expect(
      bendPeptideBackbone(straightMolblock("c1ccccc1"), { amount: 1, seed: 1, nIndex: 0 }),
    ).toBeNull()
    expect(
      bendPeptideBackbone(straightMolblock("CC(=O)O"), { amount: 1, seed: 1, nIndex: 0 }),
    ).toBeNull()
  })
})

describe("renderStructure integration", () => {
  const parts = partsOf(CHAIN)
  const bend = { amount: 1, seed: 7, nIndex: parts.nIndex }

  it("bypasses the bend for amount 0 (byte-identical legacy markup)", () => {
    expect(markupOf(parts.smiles, { peptideBackbone: { ...bend, amount: 0 } })).toBe(
      markupOf(parts.smiles),
    )
  })

  it("ignores the caller's orientationDeg while bending (stale-page safety)", () => {
    const bent = markupOf(parts.smiles, { orientationDeg: 0, peptideBackbone: bend })
    expect(bent).toBe(markupOf(parts.smiles, { orientationDeg: 137.5, peptideBackbone: bend }))
    expect(bent).toBe(markupOf(parts.smiles, { orientationDeg: -42, peptideBackbone: bend }))
    // And it is deterministic across calls.
    expect(bent).toBe(markupOf(parts.smiles, { orientationDeg: 0, peptideBackbone: bend }))
  })

  it("supports Mistr's independent rotation of the bent drawing", () => {
    const peptideBackbone = { ...bend, rotationDeg: 97 }
    const rotated = markupOf(parts.smiles, { peptideBackbone })
    expect(rotated).not.toBe(markupOf(parts.smiles, { peptideBackbone: bend }))
    expect(rotated).toBe(markupOf(parts.smiles, { orientationDeg: 180, peptideBackbone }))
  })

  it("changes the drawing only when bends are applied", () => {
    const applied = SEEDS.map((seed) => bendOf(CHAIN, 1, seed).applied)
    const foldingSeed = SEEDS.find((_, index) => applied[index] > 0)
    expect(foldingSeed).toBeDefined()
    if (foldingSeed === undefined) return
    expect(
      markupOf(parts.smiles, {
        peptideBackbone: { amount: 1, seed: foldingSeed, nIndex: parts.nIndex },
      }),
    ).not.toBe(markupOf(parts.smiles))
  })

  it("keeps non-peptides on the legacy orientation path", () => {
    const options = { orientationDeg: 90, peptideBackbone: { amount: 1, seed: 1, nIndex: 0 } }
    expect(markupOf("c1ccccc1", options)).toBe(markupOf("c1ccccc1", { orientationDeg: 90 }))
  })
})

describe("export pipeline", () => {
  const parts = partsOf(CHAIN)
  const bend = { amount: 1, seed: 7, nIndex: parts.nIndex, rotationDeg: 97 }

  it("shares the bend deterministically with the on-screen pipeline", async () => {
    const first = await renderStructureForExport({ smiles: parts.smiles, peptideBackbone: bend })
    const second = await renderStructureForExport({ smiles: parts.smiles, peptideBackbone: bend })
    expect(first.markup).toBe(second.markup)
    const straight = await renderStructureForExport({ smiles: parts.smiles })
    expect(first.markup).not.toBe(straight.markup)
  })

  it("matches a direct renderStructure call with the same options", async () => {
    const prepared = await renderStructureForExport({ smiles: parts.smiles, peptideBackbone: bend })
    const direct = renderStructure(parts.smiles, {
      width: 256,
      height: 256,
      natural: true,
      bondLength: 28,
      theme: "light",
      peptideBackbone: bend,
    })
    if (direct === null) throw new Error("render failed")
    // Rewrap the direct render through the same export wrapper and require
    // byte-identical markup: the export must share the on-screen pipeline
    // (same bend, same options) rather than re-render independently.
    // Comparing through one wrapper also sidesteps HTML-vs-XML serializer
    // noise (xmlns placement) that makes raw markup comparison flaky.
    const rewrapped = prepareSvgForExport(direct.svg)
    expect(rewrapped.markup).toBe(prepared.markup)
  })
})
