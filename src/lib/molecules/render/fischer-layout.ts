// Fischer projection for open-chain sugars (aldoses and ketoses) and their
// reduced forms (alditols: xylitol, sorbitol, mannitol, …).
//
// Recognition runs on the recognizer's GraphSnapshot (the same chemistry
// input the Haworth pass sees) plus RDKit's CIP R/S codes. With the main
// chain drawn vertically and the most-oxidized end at the top, each
// stereocenter's OH goes RIGHT iff (R configuration) == (the drawn-up chain
// neighbour outranks the drawn-down one in the CIP sphere sense). That one
// parity rule reproduces the textbook patterns: D-glucose R/L/R/R,
// D-fructose L/R/R, (R)-glyceraldehyde right. Alditols have a CH2OH at both
// ends, so the drawn direction is picked by the D-alditol convention
// (bottommost center R) and their symmetric middle carbons are settled by
// CIP rule 5 – see recognizeAlditol.
//
// The drawing deliberately mirrors the declarative projection style:
// vertical spine, terminal labels ("CHO" / "CH2OH", "C=O" for ketoses),
// stereocenters as plain crossings (no carbon letter), OH / HO labels
// following the left-flip idiom.

import {
  ATOM_COLOR_NEUTRAL,
  ATOM_COLOR_OXYGEN,
  ATOM_COLOR_PHOSPHORUS,
} from "@/lib/molecules/render/atom-palette"
import type { DrawingElement, ProjectionDrawing } from "@/lib/molecules/render/projection"
import type { MolBondSnapshot } from "@/lib/molecules/render/rdkit-engine"
import { comparePriorities, type GraphSnapshot } from "@/lib/molecules/render/recognize"

/** Canonical condensed label for a terminal carbon of the drawn chain. */
export type FischerTerminalLabel = "CHO" | "CH2OH" | "CH2OPO3"

/** Protonation state of a phosphate monoester group attached to the chain. */
export interface FischerPhosphate {
  /** 0 for –OPO(OH)2, −1 for –OPO2(OH)−, −2 for –OPO3²⁻. */
  charge: 0 | -1 | -2
}

/** One stereocenter on the drawn spine, top→bottom order. */
export interface FischerChainCenter {
  atomIdx: number
  ohAtomIdx?: number
  ohSide: "left" | "right"
  /** Present when this center's side group is –OPO3 instead of –OH. */
  phosphate?: FischerPhosphate
}

export type FischerSpineSlot =
  | {
      kind: "label"
      text: FischerTerminalLabel
      carbonAtomIdx?: number
      oxygenAtomIdx?: number
      phosphate?: FischerPhosphate
    }
  | { kind: "carbonyl"; carbonAtomIdx?: number; oxygenAtomIdx?: number }
  | { kind: "center"; center: FischerChainCenter }

export interface FischerRecognition {
  ketone: boolean
  topLabel: FischerTerminalLabel
  bottomLabel: "CH2OH" | "CH2OPO3"
  centers: FischerChainCenter[]
  /** Full spine content in drawn order, terminals included. */
  slots: FischerSpineSlot[]
}

/**
 * Mirrors the constants of the declarative projection renderer. The bond
 * unit matches the app's canonical RDKit bond length (28 px). The stroke
 * and letters sit ABOVE RDKit's intrinsic 2 px / 16 px on purpose: a Fischer
 * fills its square with a much smaller fill scale than the compact ring
 * depictions get (a 6-slot chain lands around 1.0), so the heavier intrinsic
 * ink is what puts the rendered weights at parity with them.
 */
const BOND = 28
const PADDING = 16
const TEXT_HEIGHT = 24
/** Visible letter size – cap ≈ 14 px, matching the RDKit depictions' label
 * presence once the projection is sized into its square. */
const FONT_SIZE = 20
/**
 * Per-letter slot and ink width at FONT_SIZE, so the runs of one label keep
 * the same breathing room the RDKit depictions give adjacent letters – one
 * extra px over the raw ink keeps the H/O pairs from crowding.
 */
const LETTER_STEP = 13
const LETTER_INK = 10
/** The carbonyl-of-subscript "2" gets a slightly narrower advance. */
const SUBSCRIPT_ADVANCE = 9

/** Max chain carbons we accept as an open-chain sugar (aldoses to octoses). */
const MAX_CHAIN_CARBONS = 10

function neighboursOf(snapshot: GraphSnapshot, id: number): number[] {
  return snapshot.adjacency.get(id) ?? []
}

function elementOf(snapshot: GraphSnapshot, id: number): string | undefined {
  return snapshot.atoms.get(id)?.element
}

function hydrogenCount(snapshot: GraphSnapshot, id: number): number {
  return neighboursOf(snapshot, id).filter((neighbour) => elementOf(snapshot, neighbour) === "H")
    .length
}

/** An -OH oxygen: element O carrying at least one (virtual) hydrogen. */
function isOxygenOH(snapshot: GraphSnapshot, id: number): boolean {
  return elementOf(snapshot, id) === "O" && hydrogenCount(snapshot, id) >= 1
}

function hydroxylOf(snapshot: GraphSnapshot, atom: number): number | undefined {
  return neighboursOf(snapshot, atom).find((neighbour) => isOxygenOH(snapshot, neighbour))
}

/** A phosphate monoester group attached through one bridging oxygen to carbon. */
interface PhosphateGroup {
  phosphorus: number
  bridgeOxygen: number
  carbon: number
  /** P plus its four oxygens – every atom the group contributes to coverage. */
  atoms: number[]
  charge: 0 | -1 | -2
}

interface PhosphateScan {
  /** Bridge O id → its validated phosphate group. */
  byBridgeOxygen: Map<number, PhosphateGroup>
  /** Number of non-hydrogen atoms (C, O and phosphate P included). */
  heavyTotal: number
}

/**
 * Validate the only phosphorus chemistry the Fischer pass understands:
 * unbranched sugar phosphate MONOESTERS. A group must be a P with four O
 * neighbours, exactly one P=O, exactly two terminal P–O(H) / P–O⁻ ends and
 * exactly one P–O–C bridge. Diesters, pyrophosphates, phosphonates, P–N/S and
 * any other phosphorus topology reject the whole molecule – fail closed.
 */
function scanPhosphates(snapshot: GraphSnapshot, ringMembers: Set<number>): PhosphateScan | null {
  const byBridgeOxygen = new Map<number, PhosphateGroup>()
  let heavyTotal = 0

  for (const atom of snapshot.atoms.values()) {
    if (atom.element === "H") {
      continue
    }
    heavyTotal += 1
    if (atom.element === "C" || atom.element === "O") {
      continue
    }
    if (atom.element !== "P" || atom.isAromatic || ringMembers.has(atom.vertexId)) {
      return null
    }

    const phosphorus = atom.vertexId
    const neighbours = neighboursOf(snapshot, phosphorus)
    if (
      neighbours.length !== 4 ||
      neighbours.some((neighbour) => elementOf(snapshot, neighbour) !== "O")
    ) {
      return null
    }

    let doubleOxygens = 0
    let bridgeOxygen: number | undefined
    let bridgeCarbon: number | undefined
    const terminalOxygens: number[] = []
    const groupOxygens: number[] = []

    for (const oxygen of neighbours) {
      const weight = snapshot.bondWeightOf(phosphorus, oxygen)
      const oxygenHeavy = neighboursOf(snapshot, oxygen).filter(
        (neighbour) => elementOf(snapshot, neighbour) !== "H",
      )
      const oxygenHydrogens = hydrogenCount(snapshot, oxygen)
      if (weight === 2) {
        doubleOxygens += 1
        if (oxygenHeavy.length !== 1 || oxygenHeavy[0] !== phosphorus || oxygenHydrogens !== 0) {
          return null
        }
        groupOxygens.push(oxygen)
        continue
      }
      if (weight !== 1) {
        return null
      }
      if (oxygenHeavy.length === 1 && oxygenHeavy[0] === phosphorus) {
        // P–OH / P–O⁻ (a terminal phosphate oxygen).
        if (oxygenHydrogens > 1) {
          return null
        }
        terminalOxygens.push(oxygen)
        groupOxygens.push(oxygen)
        continue
      }
      if (oxygenHeavy.length === 2 && oxygenHeavy.includes(phosphorus) && oxygenHydrogens === 0) {
        const carbon = oxygenHeavy.find((neighbour) => neighbour !== phosphorus)
        if (
          carbon === undefined ||
          elementOf(snapshot, carbon) !== "C" ||
          snapshot.bondWeightOf(oxygen, carbon) !== 1 ||
          bridgeOxygen !== undefined
        ) {
          return null
        }
        bridgeOxygen = oxygen
        bridgeCarbon = carbon
        groupOxygens.push(oxygen)
        continue
      }
      // A second ester bridge makes this a diester; P–O–P is a pyrophosphate.
      return null
    }

    if (
      doubleOxygens !== 1 ||
      terminalOxygens.length !== 2 ||
      bridgeOxygen === undefined ||
      bridgeCarbon === undefined
    ) {
      return null
    }

    // A terminal P–O with no hydrogen is an O⁻; two of them are the usual
    // physiological phosphate dianion. Any other protonation is represented
    // exactly as drawn, never guessed from the SMILES spelling.
    const negativeOxygens = terminalOxygens.filter(
      (oxygen) => hydrogenCount(snapshot, oxygen) === 0,
    ).length
    const charge = (negativeOxygens === 0 ? 0 : -negativeOxygens) as 0 | -1 | -2

    byBridgeOxygen.set(bridgeOxygen, {
      phosphorus,
      bridgeOxygen,
      carbon: bridgeCarbon,
      atoms: [phosphorus, ...groupOxygens],
      charge,
    })
  }

  return { byBridgeOxygen, heavyTotal }
}

/** The O substituent of one chain carbon: either –OH or –O–PO3. */
interface OxygenSubstituent {
  oxygen: number
  phosphate?: PhosphateGroup
}

/**
 * A chain carbon must carry exactly one oxygen substituent. Bare –OH is the
 * classic sugar hydroxyl; the only other accepted form is a validated
 * phosphate monoester bridging oxygen.
 */
function chainOxygenSubstituent(
  snapshot: GraphSnapshot,
  carbon: number,
  phosphates: Map<number, PhosphateGroup>,
): OxygenSubstituent | null {
  const oxygens = neighboursOf(snapshot, carbon).filter(
    (neighbour) => elementOf(snapshot, neighbour) === "O",
  )
  if (oxygens.length !== 1) {
    return null
  }
  const oxygen = oxygens[0]
  const phosphate = phosphates.get(oxygen)
  if (phosphate !== undefined) {
    return phosphate.carbon === carbon ? { oxygen, phosphate } : null
  }
  if (!isOxygenOH(snapshot, oxygen)) {
    return null
  }
  const heavy = neighboursOf(snapshot, oxygen).filter(
    (neighbour) => elementOf(snapshot, neighbour) !== "H",
  )
  if (heavy.length !== 1 || heavy[0] !== carbon) {
    return null
  }
  return { oxygen }
}

function ringMemberIds(snapshot: GraphSnapshot): Set<number> {
  const members = new Set<number>()
  for (const ring of snapshot.rings) {
    for (const id of ring.members) {
      members.add(id)
    }
  }
  return members
}

/** sp3 chain carbon: C, not aromatic, not in a ring, single bonds only. */
function isChainCarbon(snapshot: GraphSnapshot, id: number, ringMembers: Set<number>): boolean {
  if (elementOf(snapshot, id) !== "C" || ringMembers.has(id)) {
    return false
  }
  if (snapshot.atoms.get(id)?.isAromatic === true) {
    return false
  }
  return neighboursOf(snapshot, id).every((neighbour) => snapshot.bondWeightOf(id, neighbour) <= 1)
}

interface ChainLeg {
  /** Stereocenters along the leg, in walk order (carbonyl → terminus). */
  centers: number[]
  /** The O substituent of each center, same order as `centers`. */
  centerOxygens: OxygenSubstituent[]
  /** Terminal CH2OH / CH2OPO3 carbon closing the leg. */
  terminus: number
  /** The terminal carbon's O substituent. */
  terminalOxygen: OxygenSubstituent
}

/**
 * Walk a sp3 polyhydroxy leg outward from the chain neighbour `start`,
 * coming from `previous`. Every intermediate carbon must carry exactly one
 * –OH / –OPO3 substituent and continue linearly; the leg must close on a
 * CH2OH / CH2OPO3 terminus.
 */
function walkChainLeg(
  snapshot: GraphSnapshot,
  start: number,
  previous: number,
  ringMembers: Set<number>,
  phosphates: Map<number, PhosphateGroup>,
): ChainLeg | null {
  const centers: number[] = []
  const centerOxygens: OxygenSubstituent[] = []
  let current = start
  let prev = previous
  for (let step = 0; step < MAX_CHAIN_CARBONS + 2; step += 1) {
    if (!isChainCarbon(snapshot, current, ringMembers)) {
      return null
    }
    const carbons = neighboursOf(snapshot, current).filter(
      (id) => elementOf(snapshot, id) === "C" && id !== prev,
    )
    const oxygen = chainOxygenSubstituent(snapshot, current, phosphates)
    if (oxygen === null) {
      return null
    }
    if (carbons.length === 0) {
      // Terminal slot: CH2OH or CH2OPO3 (two virtual Hs).
      if (hydrogenCount(snapshot, current) === 2) {
        return { centers, centerOxygens, terminus: current, terminalOxygen: oxygen }
      }
      return null
    }
    if (carbons.length !== 1) {
      return null
    }
    centers.push(current)
    centerOxygens.push(oxygen)
    prev = current
    current = carbons[0]
  }
  return null
}

/** Carbonyl detection: a lone aldehyde (top terminal) or an internal ketone. */
interface CarbonylHit {
  carbonyl: number
  oxygen: number
  kind: "aldehyde" | "ketone"
  /** Carbon neighbours of the carbonyl carbon (one for aldehyde, two for ketone). */
  arms: number[]
}

function findCarbonyl(snapshot: GraphSnapshot, ringMembers: Set<number>): CarbonylHit | null {
  let found: CarbonylHit | null = null
  for (const atom of snapshot.atoms.values()) {
    if (atom.element !== "C" || atom.isAromatic || ringMembers.has(atom.vertexId)) {
      continue
    }
    const id = atom.vertexId
    const doubleOxygens = neighboursOf(snapshot, id).filter(
      (neighbour) =>
        elementOf(snapshot, neighbour) === "O" && snapshot.bondWeightOf(id, neighbour) === 2,
    )
    if (doubleOxygens.length !== 1) {
      continue
    }
    // Acids/esters/anhydrides carry a second oxygen neighbour – not sugars.
    const anyOxygens = neighboursOf(snapshot, id).filter(
      (neighbour) => elementOf(snapshot, neighbour) === "O",
    )
    if (anyOxygens.length !== 1) {
      continue
    }
    const carbons = neighboursOf(snapshot, id).filter(
      (neighbour) => elementOf(snapshot, neighbour) === "C",
    )
    const hydrogens = hydrogenCount(snapshot, id)
    const kind =
      carbons.length === 1 && hydrogens === 1
        ? "aldehyde"
        : carbons.length === 2 && hydrogens === 0
          ? "ketone"
          : null
    if (kind === null || found !== null) {
      return null
    }
    found = { carbonyl: id, oxygen: doubleOxygens[0], kind, arms: carbons }
  }
  return found
}

/**
 * Recognize an open-chain aldose/ketose (including sugar phosphate
 * monoesters) – or, when no carbonyl is present, a reduced sugar (alditol:
 * a linear HOCH2–(CHOH)n–CH2OH polyol). Returns null for anything else:
 * cyclic forms, branched chains, unsupported phosphorus chemistry, chains
 * carrying anything but C/O/H.
 */
export function recognizeOpenChainSugar(
  snapshot: GraphSnapshot,
  chirality: Map<number, string>,
): FischerRecognition | null {
  const ringMembers = ringMemberIds(snapshot)
  const phosphateScan = scanPhosphates(snapshot, ringMembers)
  if (phosphateScan === null) {
    return null
  }

  const carbonyl = findCarbonyl(snapshot, ringMembers)
  if (carbonyl !== null) {
    return recognizeCarbonylSugar(snapshot, chirality, carbonyl, ringMembers, phosphateScan)
  }
  return recognizeAlditol(snapshot, chirality, ringMembers, phosphateScan)
}

function terminalLabelOf(oxygen: OxygenSubstituent): {
  text: "CH2OH" | "CH2OPO3"
  phosphate?: FischerPhosphate
} {
  if (oxygen.phosphate === undefined) {
    return { text: "CH2OH" }
  }
  return { text: "CH2OPO3", phosphate: { charge: oxygen.phosphate.charge } }
}

function phosphateOf(oxygen: OxygenSubstituent): FischerPhosphate | undefined {
  return oxygen.phosphate === undefined ? undefined : { charge: oxygen.phosphate.charge }
}

function addOxygenCoverage(covered: Set<number>, oxygen: OxygenSubstituent): void {
  covered.add(oxygen.oxygen)
  if (oxygen.phosphate !== undefined) {
    for (const id of oxygen.phosphate.atoms) {
      covered.add(id)
    }
  }
}

/** The aldose/ketose body, plus any validated phosphate monoester groups. */
function recognizeCarbonylSugar(
  snapshot: GraphSnapshot,
  chirality: Map<number, string>,
  carbonyl: CarbonylHit,
  ringMembers: Set<number>,
  phosphateScan: PhosphateScan,
): FischerRecognition | null {
  const { byBridgeOxygen, heavyTotal } = phosphateScan
  const ketone = carbonyl.kind === "ketone"
  let chainOrder: number[]
  let topLabel: FischerTerminalLabel
  let bottomLabel: "CH2OH" | "CH2OPO3"
  let topOxygen: number
  let bottomOxygen: number
  let topPhosphate: FischerPhosphate | undefined
  let bottomPhosphate: FischerPhosphate | undefined
  const centerOxygens = new Map<number, OxygenSubstituent>()
  const chainOxygens: OxygenSubstituent[] = [{ oxygen: carbonyl.oxygen }]

  if (!ketone) {
    const leg = walkChainLeg(
      snapshot,
      carbonyl.arms[0],
      carbonyl.carbonyl,
      ringMembers,
      byBridgeOxygen,
    )
    if (leg === null) {
      return null
    }
    topLabel = "CHO"
    topOxygen = carbonyl.oxygen
    const bottom = terminalLabelOf(leg.terminalOxygen)
    bottomLabel = bottom.text
    bottomOxygen = leg.terminalOxygen.oxygen
    bottomPhosphate = bottom.phosphate
    chainOrder = [carbonyl.carbonyl, ...leg.centers, leg.terminus]
    leg.centers.forEach((center, index) => {
      centerOxygens.set(center, leg.centerOxygens[index])
    })
    chainOxygens.push(...leg.centerOxygens, leg.terminalOxygen)
  } else {
    if (carbonyl.arms.length !== 2) {
      return null
    }
    const legA = walkChainLeg(
      snapshot,
      carbonyl.arms[0],
      carbonyl.carbonyl,
      ringMembers,
      byBridgeOxygen,
    )
    const legB = walkChainLeg(
      snapshot,
      carbonyl.arms[1],
      carbonyl.carbonyl,
      ringMembers,
      byBridgeOxygen,
    )
    if (legA === null || legB === null) {
      return null
    }
    // The carbonyl sits as close to the top as possible: the shorter leg is
    // drawn upward. On a tie an unphosphorylated CH2OH end takes the top
    // (ketose C1), then atom index keeps the choice deterministic.
    const rankA = legA.terminalOxygen.phosphate === undefined ? 0 : 1
    const rankB = legB.terminalOxygen.phosphate === undefined ? 0 : 1
    const aUp =
      legA.centers.length !== legB.centers.length
        ? legA.centers.length < legB.centers.length
        : rankA !== rankB
          ? rankA < rankB
          : carbonyl.arms[0] < carbonyl.arms[1]
    const up = aUp ? legA : legB
    const down = aUp ? legB : legA
    const top = terminalLabelOf(up.terminalOxygen)
    const bottom = terminalLabelOf(down.terminalOxygen)
    topLabel = top.text
    topOxygen = up.terminalOxygen.oxygen
    topPhosphate = top.phosphate
    bottomLabel = bottom.text
    bottomOxygen = down.terminalOxygen.oxygen
    bottomPhosphate = bottom.phosphate
    const upCenters = [...up.centers].reverse()
    const upOxygens = [...up.centerOxygens].reverse()
    chainOrder = [up.terminus, ...upCenters, carbonyl.carbonyl, ...down.centers, down.terminus]
    upCenters.forEach((center, index) => {
      centerOxygens.set(center, upOxygens[index])
    })
    down.centers.forEach((center, index) => {
      centerOxygens.set(center, down.centerOxygens[index])
    })
    chainOxygens.push(
      ...up.centerOxygens,
      up.terminalOxygen,
      ...down.centerOxygens,
      down.terminalOxygen,
    )
  }

  if (chainOrder.length < 3 || chainOrder.length > MAX_CHAIN_CARBONS + 2) {
    return null
  }

  // Coverage: the walked chain plus every O/P must be the whole molecule, and
  // every validated phosphate group must belong to the drawn chain.
  const covered = new Set<number>(chainOrder)
  for (const oxygen of chainOxygens) {
    addOxygenCoverage(covered, oxygen)
  }
  if (covered.size !== heavyTotal) {
    return null
  }
  const usedPhosphates = new Set<number>()
  for (const oxygen of chainOxygens) {
    if (oxygen.phosphate !== undefined) {
      usedPhosphates.add(oxygen.phosphate.phosphorus)
    }
  }
  if (usedPhosphates.size !== byBridgeOxygen.size) {
    return null
  }

  // Stereocenters: the middle spine atoms EXCLUDING the carbonyl carbon
  // (mid-chain for ketoses): every one must carry an R/S code. A phosphorylated
  // achiral ketotriose (DHAP) has no stereocenter but is still a valid sugar
  // phosphate; unphosphorylated achiral chains keep the old strict rejection.
  const centerAtomSet = new Set(
    chainOrder.filter(
      (id, index) => index > 0 && index < chainOrder.length - 1 && id !== carbonyl.carbonyl,
    ),
  )
  if (
    (centerAtomSet.size === 0 && byBridgeOxygen.size === 0) ||
    [...centerAtomSet].some((id) => chirality.get(id) === undefined)
  ) {
    return null
  }

  const centers: FischerChainCenter[] = []
  for (let index = 1; index < chainOrder.length - 1; index += 1) {
    const center = chainOrder[index]
    if (!centerAtomSet.has(center)) {
      continue
    }
    const code = chirality.get(center)
    if (code !== "R" && code !== "S") {
      return null
    }
    const oxygen = centerOxygens.get(center)
    if (oxygen === undefined) {
      return null
    }
    const drawnUp = chainOrder[index - 1]
    const drawnDown = chainOrder[index + 1]
    const comparison = comparePriorities(snapshot, center, drawnUp, drawnDown)
    if (comparison === 0) {
      return null
    }
    const ohSide: "left" | "right" = (code === "R") === (comparison === 1) ? "right" : "left"
    const phosphate = phosphateOf(oxygen)
    centers.push({
      atomIdx: center,
      ohAtomIdx: oxygen.oxygen,
      ohSide,
      ...(phosphate !== undefined ? { phosphate } : {}),
    })
  }

  const topSlot: FischerSpineSlot = {
    kind: "label",
    text: topLabel,
    carbonAtomIdx: chainOrder[0],
    oxygenAtomIdx: topOxygen,
    ...(topPhosphate !== undefined ? { phosphate: topPhosphate } : {}),
  }
  const bottomSlot: FischerSpineSlot = {
    kind: "label",
    text: bottomLabel,
    carbonAtomIdx: chainOrder[chainOrder.length - 1],
    oxygenAtomIdx: bottomOxygen,
    ...(bottomPhosphate !== undefined ? { phosphate: bottomPhosphate } : {}),
  }

  const slots: FischerSpineSlot[] = [topSlot]
  if (ketone) {
    // Label the carbonyl position on the spine where it occurs (topSlots
    // cover the leg above it; fructose: straight after the top CH2OH).
    const carbonylIndex = chainOrder.indexOf(carbonyl.carbonyl)
    for (let index = 1; index < chainOrder.length - 1; index += 1) {
      if (index === carbonylIndex) {
        // The ketone position renders as an unlabeled carbonyl vertex with a
        // real double bond to its oxygen (see drawFischer), never a "C=O".
        slots.push({
          kind: "carbonyl",
          carbonAtomIdx: carbonyl.carbonyl,
          oxygenAtomIdx: carbonyl.oxygen,
        })
        continue
      }
      const center = centers.find((candidate) => candidate.atomIdx === chainOrder[index])
      if (center !== undefined) {
        slots.push({ kind: "center", center })
      }
    }
  } else {
    for (const center of centers) {
      slots.push({ kind: "center", center })
    }
  }
  slots.push(bottomSlot)

  return { ketone, topLabel, bottomLabel, centers, slots }
}

/** The side rule also accepts the lowercase pseudoasymmetric CIP labels. */
function isRLike(code: string | undefined): boolean {
  return code === "R" || code === "r"
}

function isSLike(code: string | undefined): boolean {
  return code === "S" || code === "s"
}

/** +1 for an R-configured ligand, −1 for S, 0 when unlabelled. */
function chiralityRank(code: string | undefined): number {
  if (isRLike(code)) {
    return 1
  }
  return isSLike(code) ? -1 : 0
}

/** A terminal CH2OH carbon: one carbon neighbour, one -OH, two hydrogens. */
function isAlditolTerminus(snapshot: GraphSnapshot, id: number, ringMembers: Set<number>): boolean {
  if (!isChainCarbon(snapshot, id, ringMembers)) {
    return false
  }
  const carbons = neighboursOf(snapshot, id).filter(
    (neighbour) => elementOf(snapshot, neighbour) === "C",
  )
  const hydroxyls = neighboursOf(snapshot, id).filter((neighbour) =>
    isOxygenOH(snapshot, neighbour),
  )
  return carbons.length === 1 && hydroxyls.length === 1 && hydrogenCount(snapshot, id) === 2
}

/**
 * Reduced sugar (alditol): a linear HOCH2–(CHOH)n–CH2OH polyol with no
 * carbonyl. Walk, coverage and length rules are the carbonyl path's; the
 * differences are the two CH2OH termini, the drawn orientation and the tie
 * handling for the molecule's symmetric middle:
 *
 * – Orientation. Both ends are CH2OH, so either drawn direction depicts the
 *   same molecule (a 180° paper rotation is free for Fischer projections).
 *   The convention that reproduces textbook alditols keeps the parent
 *   aldose's top-down reading, which is the orientation whose bottommost
 *   center carries R (the D-determining carbon); meso chains read as
 *   palindromes, where the choice changes nothing.
 * – Enantiomorphic arms (xylitol's middle carbon): the constitution-only
 *   sphere comparison ties; CIP rule 5 breaks it – the R-configured arm
 *   outranks the S one. RDKit labels these pseudoasymmetric centers (the
 *   same R/S geometric rule applies to them).
 * – A tie that survives rule 5 means two identical arms (the center is
 *   achiral and carries no CIP label at all): either hydroxyl side depicts
 *   the same molecule, and the right-hand textbook idiom is drawn.
 */
function recognizeAlditol(
  snapshot: GraphSnapshot,
  chirality: Map<number, string>,
  ringMembers: Set<number>,
  phosphateScan: PhosphateScan,
): FischerRecognition | null {
  // Reduced sugars stay the plain HOCH2–(CHOH)n–CH2OH family. Phosphorylated
  // polyols are not one of the supported Calvin-cycle metabolites, so fail
  // closed rather than widening the alditol gate.
  if (phosphateScan.byBridgeOxygen.size > 0) {
    return null
  }
  const { heavyTotal } = phosphateScan
  const noPhosphates = new Map<number, PhosphateGroup>()
  const termini: { id: number; oh: number }[] = []
  for (const atom of snapshot.atoms.values()) {
    if (atom.element !== "C" || !isAlditolTerminus(snapshot, atom.vertexId, ringMembers)) {
      continue
    }
    const oh = hydroxylOf(snapshot, atom.vertexId)
    if (oh !== undefined) {
      termini.push({ id: atom.vertexId, oh })
    }
  }

  for (const terminus of termini) {
    const carbonNeighbour = neighboursOf(snapshot, terminus.id).find(
      (neighbour) => elementOf(snapshot, neighbour) === "C",
    )
    if (carbonNeighbour === undefined) {
      continue
    }
    const leg = walkChainLeg(snapshot, carbonNeighbour, terminus.id, ringMembers, noPhosphates)
    if (leg === null) {
      continue
    }
    const chainOrder = [terminus.id, ...leg.centers, leg.terminus]
    if (chainOrder.length < 3 || chainOrder.length > MAX_CHAIN_CARBONS + 2) {
      continue
    }
    // Coverage: the walked chain plus its hydroxyl oxygens must be the whole
    // molecule (alditols carry no phosphate, so this is the old accounting).
    const covered = new Set<number>([
      ...chainOrder,
      terminus.oh,
      ...leg.centerOxygens.map((oxygen) => oxygen.oxygen),
      leg.terminalOxygen.oxygen,
    ])
    if (covered.size !== heavyTotal) {
      continue
    }

    // Oxygen identity follows the atom, not the drawn position: the chain may
    // be reversed below, but each center keeps its own hydroxyl oxygen.
    const oxygenByCarbon = new Map<number, number>([
      [terminus.id, terminus.oh],
      [leg.terminus, leg.terminalOxygen.oxygen],
    ])
    leg.centers.forEach((center, index) => {
      oxygenByCarbon.set(center, leg.centerOxygens[index].oxygen)
    })

    // Drawn direction: keep the orientation whose bottommost center is R.
    const firstCenter = chainOrder[1]
    const lastCenter = chainOrder[chainOrder.length - 2]
    if (chirality.get(lastCenter) === "S" && chirality.get(firstCenter) === "R") {
      chainOrder.reverse()
    }

    const centers: FischerChainCenter[] = []
    let rejected = false
    for (let index = 1; index < chainOrder.length - 1; index += 1) {
      const center = chainOrder[index]
      const ohAtomIdx = oxygenByCarbon.get(center)
      if (ohAtomIdx === undefined) {
        rejected = true
        break
      }
      const drawnUp = chainOrder[index - 1]
      const drawnDown = chainOrder[index + 1]
      let comparison = comparePriorities(snapshot, center, drawnUp, drawnDown)
      if (comparison === 0) {
        // CIP rule 5: an R-configured arm outranks its S enantiomer.
        const upRank = chiralityRank(chirality.get(drawnUp))
        const downRank = chiralityRank(chirality.get(drawnDown))
        if (upRank !== 0 && downRank !== 0 && upRank !== downRank) {
          comparison = upRank > downRank ? 1 : -1
        }
      }
      if (comparison === 0) {
        // Identical arms: an achiral center (no CIP label). Either side
        // depicts the same molecule; draw the textbook right-hand idiom.
        centers.push({ atomIdx: center, ohAtomIdx, ohSide: "right" })
        continue
      }
      const code = chirality.get(center)
      if (!isRLike(code) && !isSLike(code)) {
        rejected = true
        break
      }
      const ohSide: "left" | "right" = isRLike(code) === (comparison === 1) ? "right" : "left"
      centers.push({ atomIdx: center, ohAtomIdx, ohSide })
    }
    // A real reduced sugar carries at least two stereocenters (erythritol
    // and up); glycerol-class single-center polyols stay skeletal.
    if (rejected || centers.length < 2) {
      continue
    }

    const topCarbon = chainOrder[0]
    const bottomCarbon = chainOrder[chainOrder.length - 1]
    const slots: FischerSpineSlot[] = [
      {
        kind: "label",
        text: "CH2OH",
        carbonAtomIdx: topCarbon,
        oxygenAtomIdx: oxygenByCarbon.get(topCarbon),
      },
    ]
    for (const center of centers) {
      slots.push({ kind: "center", center })
    }
    slots.push({
      kind: "label",
      text: "CH2OH",
      carbonAtomIdx: bottomCarbon,
      oxygenAtomIdx: oxygenByCarbon.get(bottomCarbon),
    })
    return { ketone: false, topLabel: "CH2OH", bottomLabel: "CH2OH", centers, slots }
  }
  return null
}

const STROKE_WIDTH = 2.4
const BOLD_STROKE_WIDTH = STROKE_WIDTH * 2.2

// Atom colours (ATOM_COLOR_OXYGEN / ATOM_COLOR_NEUTRAL) come from the shared
// app palette – see atom-palette.ts – so a Fischer projection matches the
// RDKit depictions exactly; the dark-theme ink swap in applyTheme takes care
// of the neutral parts.
/** Plain SVG markup for shared drawing elements, styled like a projection. */
export function drawingToSvg(drawing: ProjectionDrawing): string {
  const parts: string[] = []
  for (const element of drawing.elements) {
    if (element.kind === "line") {
      const width = element.bold === true ? BOLD_STROKE_WIDTH : STROKE_WIDTH
      parts.push(
        `<line x1='${element.x1}' y1='${element.y1}' x2='${element.x2}' y2='${element.y2}' stroke='${ATOM_COLOR_NEUTRAL}' stroke-width='${width}' stroke-linecap='round'${element.diffKey ? ` class='${element.diffKey}'` : ""}/>`,
      )
    } else {
      const fill = element.fill ?? ATOM_COLOR_NEUTRAL
      const fontSize = element.fontSize ?? FONT_SIZE
      const text = element.text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      // Raise the SVG text's optical midpoint to the model y instead of the
      // em-box middle – RDKit centers atom ink on the atom point, so letters
      // read vertically centered against the bond (dy = −0.1 · font-size).
      const dy = -(fontSize * 0.1).toFixed(2)
      parts.push(
        `<text x='${element.x}' y='${element.y}' dy='${dy}' font-size='${fontSize}' dominant-baseline='central' text-anchor='${element.anchor ?? "middle"}' fill='${fill}'${element.diffKey ? ` class='${element.diffKey}'` : ""}>${text}</text>`,
      )
    }
  }
  return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 ${drawing.width} ${drawing.height}' width='${drawing.width}' height='${drawing.height}'>${parts.join("")}</svg>`
}

/** Subscript digits sit this many px below the label baseline. */
const SUBSCRIPT_DROP = 7
const SUBSCRIPT_SIZE = 14
/** Superscript charge sits above the baseline, same optical size as a subscript. */
const SUPERSCRIPT_RISE = 7
const SUPERSCRIPT_SIZE = 14

/** Ink-to-bond-end adjacency for right-side (OH) labels – they nearly touch
 * their bond, matching the RDKit depictions. */
const BOND_LABEL_GAP = 3
/** Left-side (HO) labels sit a little further out – they read better with
 * extra room on the bond side and there is no handed-count of the bond ending
 * against the outer H that would argue for the same tightness. */
const LEFT_BOND_LABEL_GAP = 7

interface TextRun {
  text: string
  x: number
  y: number
  fill: string
  fontSize?: number
  atomRole?: "carbon" | "oxygen"
}

/** Vertical spacing between two spine slots – 1.3 bonds keeps the textbook
 * Fischer rhythm while the tall aspect still fits square canvases well. */
const SPINE_STEP = BOND * 1.3
/** Horizontal arm length from the spine to a side label zone. */
const ARM = BOND * 0.8

function textWidth(text: string, fontSize?: number): number {
  return text.length * ((fontSize ?? FONT_SIZE) * 0.5)
}

/** Append –PO3 plus the terminal phosphate's protons / charge. */
function appendPhosphateTail(runs: TextRun[], x: number, y: number, charge: 0 | -1 | -2): void {
  let cursor = x
  // The O directly attached to P is already placed; these are the remaining
  // three phosphate oxygens, condensed as a real subscript "3".
  runs.push({
    text: "3",
    x: cursor,
    y: y + SUBSCRIPT_DROP,
    fill: ATOM_COLOR_NEUTRAL,
    fontSize: SUBSCRIPT_SIZE,
  })
  cursor += SUBSCRIPT_ADVANCE
  if (charge === 0 || charge === -1) {
    runs.push({ text: "H", x: cursor, y, fill: ATOM_COLOR_NEUTRAL })
    cursor += LETTER_STEP
  }
  if (charge === 0) {
    runs.push({
      text: "2",
      x: cursor,
      y: y + SUBSCRIPT_DROP,
      fill: ATOM_COLOR_NEUTRAL,
      fontSize: SUBSCRIPT_SIZE,
    })
    return
  }
  runs.push({
    text: charge === -2 ? "²⁻" : "⁻",
    x: cursor,
    y: y - SUPERSCRIPT_RISE,
    fill: ATOM_COLOR_NEUTRAL,
    fontSize: SUPERSCRIPT_SIZE,
  })
}

/** Terminal –CH2–O–PO3 label; the carbon anchor matches CH2OH exactly. */
function phosphateTerminalLabelRuns(
  centerX: number,
  y: number,
  phosphate: FischerPhosphate,
): TextRun[] {
  const runs: TextRun[] = []
  let x = centerX - LETTER_INK / 2
  // C/H/2 belong to the terminal carbon; the first O is the ester bridge.
  // P and the remaining phosphate glyphs are separate atoms, so they carry
  // no carbon/oxygen role rather than being misattributed to either anchor.
  runs.push({ text: "C", x, y, fill: ATOM_COLOR_NEUTRAL, atomRole: "carbon" })
  x += LETTER_STEP
  runs.push({ text: "H", x, y, fill: ATOM_COLOR_NEUTRAL, atomRole: "carbon" })
  x += LETTER_STEP
  runs.push({
    text: "2",
    x,
    y: y + SUBSCRIPT_DROP,
    fill: ATOM_COLOR_NEUTRAL,
    fontSize: SUBSCRIPT_SIZE,
    atomRole: "carbon",
  })
  x += SUBSCRIPT_ADVANCE
  runs.push({ text: "O", x, y, fill: ATOM_COLOR_OXYGEN, atomRole: "oxygen" })
  x += LETTER_STEP
  runs.push({ text: "P", x, y, fill: ATOM_COLOR_PHOSPHORUS })
  x += LETTER_STEP
  runs.push({ text: "O", x, y, fill: ATOM_COLOR_OXYGEN })
  x += LETTER_STEP
  appendPhosphateTail(runs, x, y, phosphate.charge)
  return runs
}

/**
 * Terminal labels ("CHO" / "CH2OH" / "CH2OPO3") as per-letter runs: the
 * carbon letter sits exactly on the bond, the "2" renders as a real
 * subscript (smaller and dropped below the baseline), oxygens take the app's
 * atom palette. Every letter occupies a LETTER_STEP-wide slot so adjacent
 * letters never crowd.
 */
function terminalLabelRuns(
  text: FischerTerminalLabel,
  centerX: number,
  y: number,
  phosphate?: FischerPhosphate,
): TextRun[] {
  if (text === "CH2OPO3") {
    return phosphateTerminalLabelRuns(centerX, y, phosphate ?? { charge: -2 })
  }
  const runs: TextRun[] = []
  let x = centerX - LETTER_INK / 2
  runs.push({ text: "C", x, y, fill: ATOM_COLOR_NEUTRAL, atomRole: "carbon" })
  x += LETTER_STEP
  runs.push({ text: "H", x, y, fill: ATOM_COLOR_NEUTRAL, atomRole: "carbon" })
  x += LETTER_STEP
  if (text === "CH2OH") {
    runs.push({
      text: "2",
      x,
      y: y + SUBSCRIPT_DROP,
      fill: ATOM_COLOR_NEUTRAL,
      fontSize: SUBSCRIPT_SIZE,
      atomRole: "carbon",
    })
    x += SUBSCRIPT_ADVANCE
  }
  runs.push({ text: "O", x, y, fill: ATOM_COLOR_OXYGEN, atomRole: "oxygen" })
  x += LETTER_STEP
  if (text === "CH2OH") {
    runs.push({ text: "H", x, y, fill: ATOM_COLOR_NEUTRAL, atomRole: "oxygen" })
  }
  return runs
}

function atomClass(atom: number | undefined): string | undefined {
  return atom === undefined ? undefined : `atom-${atom}`
}

function bondClass(
  a: number | undefined,
  b: number | undefined,
  bonds: readonly MolBondSnapshot[],
): string | undefined {
  if (a === undefined || b === undefined) return undefined
  const index = bonds.findIndex(
    (bond) =>
      (bond.beginIdx === a && bond.endIdx === b) || (bond.beginIdx === b && bond.endIdx === a),
  )
  return index < 0 ? undefined : `bond-${index}`
}

function semanticClass(...tokens: (string | undefined)[]): string | undefined {
  const value = tokens.filter((token): token is string => token !== undefined).join(" ")
  return value.length > 0 ? value : undefined
}

function slotCarbon(slot: FischerSpineSlot): number | undefined {
  return slot.kind === "center" ? slot.center.atomIdx : slot.carbonAtomIdx
}

/** One left-to-right unit of a condensed phosphate label. */
interface PhosphateLabelUnit {
  /** Horizontal room the unit reserves, including a trailing subscript gap. */
  width: number
  runsAt: (x: number, y: number) => TextRun[]
}

/**
 * The side-group units in attachment order: bridge O, P, the remaining O3,
 * then the protonation/charge tail. Keeping subscripts inside their units
 * means a left-side label reverses unit order (like HO vs OH) without
 * scrambling H₂/O₃ into 2H/3O.
 */
function phosphateLabelUnits(phosphate: FischerPhosphate): PhosphateLabelUnit[] {
  const units: PhosphateLabelUnit[] = [
    {
      width: LETTER_STEP,
      // The attachment O is the validated ester bridge to the chain carbon.
      runsAt: (x, y) => [{ text: "O", x, y, fill: ATOM_COLOR_OXYGEN, atomRole: "oxygen" }],
    },
    {
      width: LETTER_STEP,
      runsAt: (x, y) => [{ text: "P", x, y, fill: ATOM_COLOR_PHOSPHORUS }],
    },
    {
      width: LETTER_STEP + SUBSCRIPT_ADVANCE,
      runsAt: (x, y) => [
        { text: "O", x, y, fill: ATOM_COLOR_OXYGEN },
        {
          text: "3",
          x: x + LETTER_STEP,
          y: y + SUBSCRIPT_DROP,
          fill: ATOM_COLOR_NEUTRAL,
          fontSize: SUBSCRIPT_SIZE,
        },
      ],
    },
  ]
  if (phosphate.charge === 0 || phosphate.charge === -1) {
    units.push({
      width: LETTER_STEP,
      runsAt: (x, y) => [{ text: "H", x, y, fill: ATOM_COLOR_NEUTRAL }],
    })
  }
  if (phosphate.charge === 0) {
    // Neutral phosphate carries a second proton: the H above plus this
    // subscript 2 form the terminal H₂ unit.
    const hydrogen = units[units.length - 1]
    units[units.length - 1] = {
      width: LETTER_STEP + SUBSCRIPT_ADVANCE,
      runsAt: (x, y) => [
        ...hydrogen.runsAt(x, y),
        {
          text: "2",
          x: x + LETTER_STEP,
          y: y + SUBSCRIPT_DROP,
          fill: ATOM_COLOR_NEUTRAL,
          fontSize: SUBSCRIPT_SIZE,
        },
      ],
    }
  } else {
    units.push({
      width: LETTER_STEP,
      runsAt: (x, y) => [
        {
          text: phosphate.charge === -2 ? "²⁻" : "⁻",
          x,
          y: y - SUPERSCRIPT_RISE,
          fill: ATOM_COLOR_NEUTRAL,
          fontSize: SUPERSCRIPT_SIZE,
        },
      ],
    })
  }
  return units
}

/**
 * A phosphorylated stereocenter's side group. Mirrors the OH idiom: the
 * attachment O sits next to the bond, the rest of the group reads outward.
 * Left-side labels reverse the unit order, exactly like "HO" vs "OH", while
 * H₂/O₃/charge keep their own internal order.
 */
function phosphateSideRuns(
  spineX: number,
  y: number,
  ohLeft: boolean,
  phosphate: FischerPhosphate,
): TextRun[] {
  const units = phosphateLabelUnits(phosphate)
  const runs: TextRun[] = []
  if (ohLeft) {
    let x = spineX - ARM - LEFT_BOND_LABEL_GAP - LETTER_INK
    units.forEach((unit, index) => {
      if (index > 0) {
        x -= unit.width
      }
      runs.push(...unit.runsAt(x, y))
    })
    return runs
  }

  let x = spineX + ARM + BOND_LABEL_GAP
  for (const unit of units) {
    runs.push(...unit.runsAt(x, y))
    x += unit.width
  }
  return runs
}

/**
 * The classic Fischer projection as shared drawing elements, atom-colored
 * (red oxygens) and typed like the rest of the app – natural size, padded.
 * RDKit bonds supply stable atom/bond classes for molecular-autopsy colours.
 */
export function drawFischer(
  recognition: FischerRecognition,
  bonds: readonly MolBondSnapshot[] = [],
): ProjectionDrawing {
  const elements: DrawingElement[] = []
  const spineX = 0
  const bodyOf = (slot: FischerSpineSlot): number =>
    slot.kind === "label" ? TEXT_HEIGHT / 2 + 2 : 0

  recognition.slots.forEach((slot, index) => {
    const y = index * SPINE_STEP
    if (slot.kind === "label") {
      for (const run of terminalLabelRuns(slot.text, spineX, y, slot.phosphate)) {
        elements.push({
          kind: "text",
          x: run.x,
          y: run.y,
          text: run.text,
          anchor: "start",
          fill: run.fill,
          ...(run.fontSize !== undefined ? { fontSize: run.fontSize } : {}),
          diffKey:
            run.atomRole === undefined
              ? undefined
              : atomClass(run.atomRole === "oxygen" ? slot.oxygenAtomIdx : slot.carbonAtomIdx),
        })
      }
      return
    }
    if (slot.kind === "carbonyl") {
      // Ketone vertex: unlabeled carbon on the spine, oxygen to the RIGHT as
      // a proper double bond – two short parallel strokes ending at a red O.
      const carbonylBond = bondClass(slot.carbonAtomIdx, slot.oxygenAtomIdx, bonds)
      const carbonylClass = semanticClass(atomClass(slot.carbonAtomIdx), carbonylBond)
      elements.push({
        kind: "line",
        x1: spineX,
        y1: y - 2,
        x2: spineX + ARM,
        y2: y - 2,
        diffKey: carbonylClass,
      })
      elements.push({
        kind: "line",
        x1: spineX,
        y1: y + 2,
        x2: spineX + ARM,
        y2: y + 2,
        diffKey: carbonylClass,
      })
      elements.push({
        kind: "text",
        x: spineX + ARM + BOND_LABEL_GAP,
        y,
        text: "O",
        anchor: "start",
        fill: ATOM_COLOR_OXYGEN,
        diffKey: atomClass(slot.oxygenAtomIdx),
      })
      return
    }
    // Crossing: horizontal arm; the hydroxyl reads "HO" on the LEFT of the
    // ring and "OH" on the RIGHT of the ring (the O is always adjacent to its
    // bond – the same flip idiom the Haworth pass uses). Each letter occupies
    // its own LETTER_STEP slot so adjacent letters keep the app's breathing
    // room instead of crowding like they did at raw character steps, and the
    // outermost letter's ink touches the bond end like everywhere else.
    elements.push({
      kind: "line",
      x1: spineX - ARM,
      y1: y,
      x2: spineX + ARM,
      y2: y,
      diffKey: semanticClass(
        atomClass(slot.center.atomIdx),
        bondClass(slot.center.atomIdx, slot.center.ohAtomIdx, bonds),
      ),
    })
    const ohLeft = slot.center.ohSide === "left"
    const phosphate = slot.center.phosphate
    if (phosphate !== undefined) {
      for (const run of phosphateSideRuns(spineX, y, ohLeft, phosphate)) {
        elements.push({
          kind: "text",
          x: run.x,
          y: run.y,
          text: run.text,
          anchor: "start",
          fill: run.fill,
          ...(run.fontSize !== undefined ? { fontSize: run.fontSize } : {}),
          diffKey: run.atomRole === "oxygen" ? atomClass(slot.center.ohAtomIdx) : undefined,
        })
      }
    } else if (ohLeft) {
      const bondEndX = spineX - ARM - LEFT_BOND_LABEL_GAP
      const ox = bondEndX - LETTER_INK
      elements.push({
        kind: "text",
        x: ox - LETTER_STEP,
        y,
        text: "H",
        anchor: "start",
        fill: ATOM_COLOR_NEUTRAL,
        diffKey: atomClass(slot.center.ohAtomIdx),
      })
      elements.push({
        kind: "text",
        x: ox,
        y,
        text: "O",
        anchor: "start",
        fill: ATOM_COLOR_OXYGEN,
        diffKey: atomClass(slot.center.ohAtomIdx),
      })
    } else {
      const ox = spineX + ARM + BOND_LABEL_GAP
      elements.push({
        kind: "text",
        x: ox,
        y,
        text: "O",
        anchor: "start",
        fill: ATOM_COLOR_OXYGEN,
        diffKey: atomClass(slot.center.ohAtomIdx),
      })
      elements.push({
        kind: "text",
        x: ox + LETTER_STEP,
        y,
        text: "H",
        anchor: "start",
        fill: ATOM_COLOR_NEUTRAL,
        diffKey: atomClass(slot.center.ohAtomIdx),
      })
    }
    elements.push({
      kind: "text",
      x: ohLeft ? spineX + ARM + BOND_LABEL_GAP : spineX - ARM - LEFT_BOND_LABEL_GAP - LETTER_INK,
      y,
      text: "H",
      anchor: "start",
      fill: ATOM_COLOR_NEUTRAL,
      diffKey: atomClass(slot.center.atomIdx),
    })
  })

  // Vertical spine segments between consecutive slots, gapped at labels.
  for (let index = 0; index < recognition.slots.length - 1; index += 1) {
    const upperY = index * SPINE_STEP + bodyOf(recognition.slots[index])
    const lowerY = (index + 1) * SPINE_STEP - bodyOf(recognition.slots[index + 1])
    if (lowerY - upperY > 1) {
      elements.push({
        kind: "line",
        x1: spineX,
        y1: upperY,
        x2: spineX,
        y2: lowerY,
        diffKey: bondClass(
          slotCarbon(recognition.slots[index]),
          slotCarbon(recognition.slots[index + 1]),
          bonds,
        ),
      })
    }
  }

  // Measure and shift so the drawing sits at PADDING from its top-left.
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  for (const element of elements) {
    if (element.kind === "line") {
      minX = Math.min(minX, element.x1, element.x2)
      maxX = Math.max(maxX, element.x1, element.x2)
      minY = Math.min(minY, element.y1, element.y2)
      maxY = Math.max(maxY, element.y1, element.y2)
    } else {
      const fontSize = element.fontSize ?? FONT_SIZE
      const width = textWidth(element.text, fontSize)
      const half = element.anchor === "middle" ? width / 2 : element.anchor === "start" ? 0 : width
      const left = element.x - half
      minX = Math.min(minX, left)
      maxX = Math.max(maxX, left + width)
      minY = Math.min(minY, element.y - (fontSize * TEXT_HEIGHT) / 11 / 2)
      maxY = Math.max(maxY, element.y + (fontSize * TEXT_HEIGHT) / 11 / 2)
    }
  }
  if (!Number.isFinite(minX)) {
    minX = minY = 0
    maxX = maxY = 1
  }
  const shiftX = PADDING - minX
  const shiftY = PADDING - minY
  const shifted: DrawingElement[] = elements.map((element) =>
    element.kind === "line"
      ? {
          ...element,
          x1: element.x1 + shiftX,
          y1: element.y1 + shiftY,
          x2: element.x2 + shiftX,
          y2: element.y2 + shiftY,
        }
      : { ...element, x: element.x + shiftX, y: element.y + shiftY },
  )
  return {
    elements: shifted,
    width: maxX - minX + PADDING * 2,
    height: maxY - minY + PADDING * 2,
  }
}
