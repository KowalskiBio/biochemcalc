// Educational, depiction-only backbone bending for peptide chains.
//
// Peptides leave RDKit's coordgen as one extended zig-zag: chemically honest,
// but every chain looks the same, which invites shape-matching shortcuts on
// Peptidovka tests. This module folds that SAME 2D layout by reflecting the
// C-terminal suffix of a backbone bond across the bond's own line – on paper
// the exact analogue of rotating about a single sigma bond.
//
// Contracts (pinned by `__tests__/backbone.test.ts`):
// - Only N–Cα and Cα–C(=O) single bonds are ever axes; the amide C–N bond is
//   never cut, so every peptide bond keeps its rigid trans geometry, and
//   ring bonds (proline's N–Cα) are never axes, so rings stay rigid.
// - Reflections are rejected unless the folded drawing keeps readable
//   clearances: no atom/atom, atom/bond or bond/bond overlaps.
// - Stereochemistry is preserved: reflecting a suffix in the drawing plane
//   inverts the depicted configuration of its stereocentres, so wedge parity
//   is restored (`restoreStereochemistry`) and verified against CIP labels;
//   any disagreement reverts the whole bend to the straight layout.
// - Deterministic: the same (molblock, amount, seed) always bends identically,
//   and `amount` 0 bypasses everything (pages keep the legacy pipeline).

import type { Point } from "@/lib/molecules/orientation"
import { chiralityFromMol, restoreStereochemistry } from "@/lib/molecules/render/haworth-rdkit"
import {
  type MolGraphSnapshot,
  medianBondLength,
  molblockWithPositions,
  parseMol,
  snapshotFromMol,
} from "@/lib/molecules/render/rdkit-engine"

/**
 * Public opt-in for peptide backbone bending. Structurally compatible with
 * the quiz domain's `PeptideBackbone` (`test.ts`), which is its only producer.
 */
export interface PeptideBackboneLayout {
  /**
   * Bend density in [0, 1]. 0 keeps the straight layout; higher values
   * attempt reflections at more backbone bonds (nested: an axis attempted
   * at some amount is attempted at every higher amount for the same seed).
   * 1 attempts every axis and keeps whichever pass the readability checks.
   */
  amount: number
  /** PRNG seed; the same (molblock, amount, seed) always bends identically. */
  seed: number
  /** N-terminus nitrogen atom index in SMILES parse order (`PeptideParts.nIndex`). */
  nIndex: number
  /** Optional rotation after N-left alignment, used to retain Mistr's random angle. */
  rotationDeg?: number
}

export interface BentPeptideLayout {
  /** Molblock with the folded coordinates and restored wedge parity. */
  molblock: string
  /**
   * N-left reading rotation for the FINAL coordinates – the same anchor pair
   * as `nLeftOrientationDeg` (N-terminus → trailing carboxyl oxygen). The
   * renderer applies this instead of the caller's `orientationDeg`, which
   * pages derive from the straight layout and which can be a stale `0` from
   * before the WASM engine was ready.
   */
  orientationDeg: number
  /** Reflections committed; 0 means the geometry is the straight layout. */
  applied: number
}

/** Clearance between non-bonded atoms, in median bond lengths. */
const ATOM_CLEARANCE = 0.75
/** Clearance between an atom and a bond it is not part of, in bond lengths. */
const BOND_CLEARANCE = 0.42

/** One residue's backbone atoms, in N→C chain order. */
export interface BackboneResidue {
  /** Amide (or N-terminal) nitrogen. */
  n: number
  /** Alpha carbon. */
  cAlpha: number
  /** Carbonyl carbon (the C(=O) of the peptide bond towards the next N). */
  cPrime: number
}

/** One rotatable backbone single bond; the reflected suffix hangs off `v`. */
interface Axis {
  /** N-side endpoint. */
  u: number
  /** C-side endpoint (the suffix side). */
  v: number
}

/**
 * Fold a laid-out peptide molblock. `amount > 0` reflects C-terminal suffixes
 * about rotatable backbone single bonds, rejecting any fold that would
 * collide atoms, bonds or labels, and returns the molblock plus the N-left
 * rotation computed from the final coordinates. Returns null when the input
 * is not a recognisable peptide chain (no N→Cα→C(=O)→N walk from `nIndex`);
 * the caller then stays on the legacy rendering path entirely.
 */
export function bendPeptideBackbone(
  molblock: string,
  options: PeptideBackboneLayout,
): BentPeptideLayout | null {
  const amount = normalizeAmount(options.amount)
  const snapshot = snapshotOfMolblock(molblock)
  if (snapshot === null) {
    return null
  }
  const axes = backboneAxesOf(snapshot, options.nIndex)
  if (axes === null) {
    return null
  }

  const positions: Point[] = snapshot.atoms.map((atom) => ({ x: atom.pos.x, y: atom.pos.y }))
  const straight: Point[] = positions.map((point) => ({ ...point }))
  const bondLength = medianBondLength(snapshot)
  const rng = mulberry32(options.seed)
  let applied = 0

  if (amount > 0) {
    const adjacency = adjacencyOf(snapshot)
    const bondedTo = bondedNeighbourhoods(snapshot)
    for (const axis of axes) {
      // One PRNG draw per axis keeps the attempted set nested in `amount`.
      if (rng() >= amount) {
        continue
      }
      if (
        reflectIfReadable(
          snapshot,
          adjacency,
          bondedTo,
          positions,
          axis,
          options.nIndex,
          bondLength,
        )
      ) {
        applied += 1
      }
    }
  }

  let out = molblock
  if (applied > 0) {
    out = molblockWithPositions(molblock, positions)
    const desired = molblockChirality(molblock)
    if (desired.size > 0) {
      out = restoreStereochemistry(out, desired)
      if (!cipCodesEqual(molblockChirality(out), desired)) {
        // A stereocentre could not be restored conservatively: keep the
        // straight drawing (the N-left anchoring below still applies).
        out = molblock
        applied = 0
      }
    }
  }

  const final = applied > 0 ? positions : straight
  const from = final[options.nIndex]
  const to = final[final.length - 1]
  const orientationDeg =
    from === undefined || to === undefined
      ? 0
      : -(Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI
  return { molblock: out, orientationDeg, applied }
}

/**
 * Walk the peptide backbone from the N-terminus nitrogen, residue by residue:
 * N → Cα → C(=O) → next N. Returns null when the walk leaves the expected
 * vocabulary (not a peptide chain from `nIndex`).
 */
export function backboneResiduesOf(
  snapshot: MolGraphSnapshot,
  nIndex: number,
): BackboneResidue[] | null {
  const atoms = snapshot.atoms
  if (atoms[nIndex] === undefined || atoms[nIndex].element !== "N") {
    return null
  }
  const adjacency: { to: number; order: number }[][] = atoms.map(() => [])
  for (const bond of snapshot.bonds) {
    adjacency[bond.beginIdx].push({ to: bond.endIdx, order: bond.order })
    adjacency[bond.endIdx].push({ to: bond.beginIdx, order: bond.order })
  }
  const hasDoubleOxygen = (idx: number) =>
    adjacency[idx].some((n) => atoms[n.to]?.element === "O" && n.order === 2)

  const residues: BackboneResidue[] = []
  let nitrogen = nIndex
  const seen = new Set<number>()
  while (true) {
    if (seen.has(nitrogen)) {
      return null
    }
    seen.add(nitrogen)
    // Cα is the carbon neighbour of N singly bonded to the carbonyl carbon
    // (a C with a double O). The previous residue's amide C' never matches:
    // its oxygen hangs off C' itself, and side-chain carbonyls (Asn/Asp…)
    // are two or more bonds away from N.
    let cAlpha = -1
    let cPrime = -1
    for (const candidate of adjacency[nitrogen]) {
      if (atoms[candidate.to]?.element !== "C" || candidate.order !== 1) {
        continue
      }
      const partner = adjacency[candidate.to].find(
        (d) =>
          d.to !== nitrogen &&
          atoms[d.to]?.element === "C" &&
          d.order === 1 &&
          hasDoubleOxygen(d.to),
      )
      if (partner === undefined) {
        continue
      }
      if (cAlpha >= 0) {
        return null // ambiguous backbone: not our residue vocabulary
      }
      cAlpha = candidate.to
      cPrime = partner.to
    }
    if (cAlpha < 0) {
      return null
    }
    residues.push({ n: nitrogen, cAlpha, cPrime })
    const next = adjacency[cPrime].find((n) => atoms[n.to]?.element === "N")
    if (next === undefined) {
      return residues
    }
    nitrogen = next.to
  }
}

/**
 * Every rotatable backbone single bond as a reflection axis: N(i)–Cα(i) and
 * Cα(i)–C(=O) per residue, in chain order. The amide C–N bond is never an
 * axis by construction, and ring bonds (proline's N–Cα) are dropped: they
 * cannot rotate without tearing the ring.
 */
export function backboneAxesOf(snapshot: MolGraphSnapshot, nIndex: number): Axis[] | null {
  const residues = backboneResiduesOf(snapshot, nIndex)
  if (residues === null) {
    return null
  }
  const ringBond = (u: number, v: number) =>
    snapshot.rings.some((ring) => ring.members.includes(u) && ring.members.includes(v))
  const axes: Axis[] = []
  for (const residue of residues) {
    if (!ringBond(residue.n, residue.cAlpha)) {
      axes.push({ u: residue.n, v: residue.cAlpha })
    }
    if (!ringBond(residue.cAlpha, residue.cPrime)) {
      axes.push({ u: residue.cAlpha, v: residue.cPrime })
    }
  }
  return axes
}

/**
 * Tentatively reflect the suffix beyond `axis` across the axis bond's line,
 * mutating `positions` only when the folded drawing stays readable. Every
 * geometric relation that the reflection changes involves exactly one moved
 * atom, so checking moved↔stationary pairs covers all new contacts; bonds
 * and 1-3 distances inside one side are rigid and cannot change.
 */
function reflectIfReadable(
  snapshot: MolGraphSnapshot,
  adjacency: number[][],
  bondedTo: Set<number>[],
  positions: Point[],
  axis: Axis,
  source: number,
  bondLength: number,
): boolean {
  const suffix = suffixBeyond(adjacency, axis, source)
  if (suffix === null) {
    return false
  }
  const moved = new Set<number>()
  for (const atom of suffix) {
    if (atom !== axis.v) {
      moved.add(atom)
    }
  }
  if (moved.size === 0) {
    return false
  }

  const u = positions[axis.u]
  const v = positions[axis.v]
  const movedPos = new Map<number, Point>()
  for (const atom of moved) {
    movedPos.set(atom, reflectAcrossLine(positions[atom], u, v))
  }
  const posOf = (atom: number): Point => movedPos.get(atom) ?? positions[atom]

  const minAtomSq = (ATOM_CLEARANCE * bondLength) ** 2
  const minBondSq = (BOND_CLEARANCE * bondLength) ** 2
  const count = positions.length
  const moving: [number, number][] = []
  const stationary: [number, number][] = []
  for (const bond of snapshot.bonds) {
    const isMoving = moved.has(bond.beginIdx) || moved.has(bond.endIdx)
    ;(isMoving ? moving : stationary).push([bond.beginIdx, bond.endIdx])
  }

  // 1) No moved atom may sit on a stationary atom (labels included: the
  //    clearance exceeds any glyph radius RDKit draws at these coordinates).
  for (const atom of moved) {
    const from = movedPos.get(atom)
    if (from === undefined) continue
    for (let other = 0; other < count; other += 1) {
      if (moved.has(other) || bondedTo[atom]?.has(other)) {
        continue
      }
      if (distanceSq(from, positions[other]) < minAtomSq) {
        return false
      }
    }
  }

  // 2) No moved bond may cross or touch a stationary bond it does not share
  //    an atom with.
  for (const [i, j] of moving) {
    for (const [k, l] of stationary) {
      if (i === k || i === l || j === k || j === l) {
        continue
      }
      if (segmentsCross(posOf(i), posOf(j), positions[k], positions[l])) {
        return false
      }
    }
  }

  // 3) No atom may sit on an unrelated bond line, in either direction.
  for (const [i, j] of moving) {
    for (let atom = 0; atom < count; atom += 1) {
      if (moved.has(atom) || i === atom || j === atom) {
        continue
      }
      if (pointSegmentDistanceSq(positions[atom], posOf(i), posOf(j)) < minBondSq) {
        return false
      }
    }
  }
  for (const [k, l] of stationary) {
    for (const atom of moved) {
      if (k === atom || l === atom) {
        continue
      }
      if (pointSegmentDistanceSq(posOf(atom), positions[k], positions[l]) < minBondSq) {
        return false
      }
    }
  }

  for (const [atom, point] of movedPos) {
    positions[atom] = point
  }
  return true
}

/**
 * The component of `axis.v` after the axis bond is removed, or null when
 * removing the bond does not disconnect the graph (a ring bond – e.g.
 * proline's N–Cα – must never rotate).
 */
function suffixBeyond(adjacency: number[][], axis: Axis, source: number): Set<number> | null {
  const visited = new Set<number>([source])
  const queue = [source]
  while (queue.length > 0) {
    const current = queue.pop()
    if (current === undefined) break
    for (const next of adjacency[current]) {
      if (visited.has(next)) {
        continue
      }
      if ((current === axis.u && next === axis.v) || (current === axis.v && next === axis.u)) {
        continue
      }
      visited.add(next)
      queue.push(next)
    }
  }
  if (visited.has(axis.v)) {
    return null
  }
  const suffix = new Set<number>()
  for (let atom = 0; atom < adjacency.length; atom += 1) {
    if (!visited.has(atom)) {
      suffix.add(atom)
    }
  }
  return suffix
}

function adjacencyOf(snapshot: MolGraphSnapshot): number[][] {
  const adjacency: number[][] = snapshot.atoms.map(() => [])
  for (const bond of snapshot.bonds) {
    adjacency[bond.beginIdx].push(bond.endIdx)
    adjacency[bond.endIdx].push(bond.beginIdx)
  }
  return adjacency
}

function bondedNeighbourhoods(snapshot: MolGraphSnapshot): Set<number>[] {
  const bondedTo: Set<number>[] = snapshot.atoms.map(() => new Set<number>())
  for (const bond of snapshot.bonds) {
    bondedTo[bond.beginIdx].add(bond.endIdx)
    bondedTo[bond.endIdx].add(bond.beginIdx)
  }
  return bondedTo
}

function snapshotOfMolblock(molblock: string): MolGraphSnapshot | null {
  const mol = parseMol(molblock)
  if (mol === null) {
    return null
  }
  try {
    return snapshotFromMol(mol)
  } finally {
    mol.delete()
  }
}

function molblockChirality(molblock: string): Map<number, string> {
  const mol = parseMol(molblock)
  if (mol === null) {
    return new Map()
  }
  try {
    return chiralityFromMol(mol)
  } finally {
    mol.delete()
  }
}

function cipCodesEqual(actual: Map<number, string>, desired: Map<number, string>): boolean {
  if (actual.size !== desired.size) {
    return false
  }
  for (const [atom, code] of desired) {
    if (actual.get(atom) !== code) {
      return false
    }
  }
  return true
}

function normalizeAmount(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    return 0
  }
  return Math.min(1, amount)
}

/** Deterministic 32-bit PRNG; enough quality to shuffle fold choices. */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Mirror `p` across the infinite line through `a` and `b`. */
function reflectAcrossLine(p: Point, a: Point, b: Point): Point {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSq = dx * dx + dy * dy
  if (lengthSq < 1e-12) {
    return { x: p.x, y: p.y }
  }
  const wx = p.x - a.x
  const wy = p.y - a.y
  const projection = ((wx * dx + wy * dy) * 2) / lengthSq
  return { x: a.x + projection * dx - wx, y: a.y + projection * dy - wy }
}

function distanceSq(a: Point, b: Point): number {
  const dx = a.x - b.x
  const dy = a.y - b.y
  return dx * dx + dy * dy
}

function cross(o: Point, a: Point, b: Point): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
}

function onSegment(p: Point, a: Point, b: Point, eps: number): boolean {
  return (
    Math.abs(cross(a, b, p)) <= eps &&
    p.x >= Math.min(a.x, b.x) - eps &&
    p.x <= Math.max(a.x, b.x) + eps &&
    p.y >= Math.min(a.y, b.y) - eps &&
    p.y <= Math.max(a.y, b.y) + eps
  )
}

/** Whether the two segments properly cross, or merely touch (collinear overlap included). */
function segmentsCross(a1: Point, a2: Point, b1: Point, b2: Point): boolean {
  const d1 = cross(b1, b2, a1)
  const d2 = cross(b1, b2, a2)
  const d3 = cross(a1, a2, b1)
  const d4 = cross(a1, a2, b2)
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true
  }
  const eps = 1e-9
  return (
    onSegment(a1, b1, b2, eps) ||
    onSegment(a2, b1, b2, eps) ||
    onSegment(b1, a1, a2, eps) ||
    onSegment(b2, a1, a2, eps)
  )
}

function pointSegmentDistanceSq(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const lengthSq = dx * dx + dy * dy
  if (lengthSq < 1e-12) {
    return distanceSq(p, a)
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lengthSq))
  return distanceSq(p, { x: a.x + t * dx, y: a.y + t * dy })
}
