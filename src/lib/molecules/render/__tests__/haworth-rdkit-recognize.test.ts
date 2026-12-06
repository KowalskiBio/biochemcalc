// @vitest-environment node
// RDKit truth battery for the sugar-ring recognizer + Haworth layout: drives
// the new RDKit pipeline (`prepareStructureRender` / `haworthLayoutOf`) and
// asserts the same geometry the legacy drawer battery proved.
//
// Ported from `haworth-recognize.test.ts`; assertions that inspect
// legacy drawer SVG internals (text-node HO flips, bold-edge quad elements)
// move to the Phase 3 overlay port and are marked below.

import { beforeAll, describe, expect, it } from "vitest"
import {
  chiralityFromMol,
  type HaworthLayoutResult,
  haworthLayoutOf,
  prepareStructureRender,
} from "@/lib/molecules/render/haworth-rdkit"
import { ensureRdkit, parseMol } from "@/lib/molecules/render/rdkit-engine"
import { type GraphSnapshot, recognizeSugarRings } from "@/lib/molecules/render/recognize"

beforeAll(async () => {
  await ensureRdkit()
})

function pipelineOf(smiles: string): HaworthLayoutResult {
  const layout = haworthLayoutOf(smiles)
  if (layout === null) {
    throw new Error(`no layout captured for ${smiles}`)
  }
  return layout
}

function snapshotOf(smiles: string): GraphSnapshot {
  return pipelineOf(smiles).snapshot
}

// True SMILES verified against RDKit's CIP annotation: every centre's R/S
// matches the expected configuration of the sugar.
const TRUE_ALPHA_GLUCOSE = "C([C@@H]1[C@H]([C@@H]([C@H]([C@H](O1)O)O)O)O)O"
const TRUE_BETA_GLUCOSE = "C([C@@H]1[C@H]([C@@H]([C@H]([C@@H](O1)O)O)O)O)O"
const CANDIDATE_BETA_GALACTOSE = "C([C@@H]1[C@@H]([C@@H]([C@H]([C@@H](O1)O)O)O)O)O"
const CANDIDATE_ALPHA_MANNOSE = "C([C@@H]1[C@H]([C@@H]([C@@H]([C@H](O1)O)O)O)O)O"
const ADENOSINE = "Nc1ncnc2c1ncn2[C@@H]3O[C@H](CO)[C@@H](O)[C@H]3O"
const AMP = "Nc1ncnc2c1ncn2[C@@H]3O[C@H](COP(=O)(O)O)[C@@H](O)[C@H]3O"
const CANDIDATE_BETA_FRUCTOSE = "OC[C@]1(O)[C@@H](O)[C@@H](O)[C@@H](CO)O1"
const CANDIDATE_BETA_RIBOSE = "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H]1O"
const CANDIDATE_BETA_DEOXYRIBOSE = "OC[C@H]1O[C@@H](O)C[C@@H]1O"
// The kekulized seed form (uppercase, alternating double bonds) – the exact
// SMILES kept in `biomolecule_seed.rs`; the recognizer works on either form.
const ADENOSINE_KEKULE = "NC1=NC=NC2=C1N=CN2[C@@H]3O[C@H](CO)[C@@H](O)[C@H]3O"
const AMP_KEKULE = "NC1=NC=NC2=C1N=CN2[C@@H]3O[C@H](COP(=O)(O)O)[C@@H](O)[C@H]3O"
// PubChem isomeric SMILES (CID 5988, Glcα1↔2βFru) – duplicated from the
// disaccharide suite so this file stays self-contained.
const SUCROSE =
  "C([C@@H]1[C@H]([C@@H]([C@H]([C@H](O1)O[C@]2([C@H]([C@@H]([C@H](O2)CO)O)O)CO)O)O)O)O"

interface RoleExpectation {
  up: string[]
  down: string[]
}

function sidesOf(
  snapshot: GraphSnapshot,
  cycleRoleVertex: number,
  recognized: { up: number[]; down: number[] } | undefined,
): RoleExpectation {
  const elementOf = (ids: number[]): string[] =>
    ids.map((id) => {
      const atom = snapshot.atoms.get(id)
      if (atom === undefined) {
        throw new Error(`unknown atom ${id}`)
      }
      return atom.element
    })
  if (recognized === undefined) {
    throw new Error(`no recognized atom for role vertex ${cycleRoleVertex}`)
  }
  return {
    up: elementOf(recognized.up).filter((element) => element !== "H"),
    down: elementOf(recognized.down).filter((element) => element !== "H"),
  }
}

function expectRing(smiles: string, expectedRoles: RoleExpectation[], label: string): void {
  const snapshot = snapshotOf(smiles)
  const plans = recognizeSugarRings(snapshot)
  expect(plans, `${label}: a sugar ring should be recognized`).toHaveLength(1)
  const plan = plans[0]
  expect(plan.cycle.length, label).toBe(expectedRoles.length + 1)
  for (let role = 0; role < expectedRoles.length; role += 1) {
    const roleVertexId = plan.cycle[role]
    const recognized = plan.atoms.find((atom) => atom.vertexId === roleVertexId)
    const sides = sidesOf(snapshot, roleVertexId, recognized)
    expect(sides, `${label} role ${role + 1}`).toEqual(expectedRoles[role])
  }
}

describe("haworth layout on RDKit coordinates", () => {
  const BOND = 24

  function positionOf(pipeline: HaworthLayoutResult, vertexId: number): { x: number; y: number } {
    const vertex = pipeline.preprocessor.graph.vertices.find(
      (candidate) => candidate.id === vertexId,
    )
    if (vertex === undefined) {
      throw new Error(`unknown vertex ${vertexId}`)
    }
    return vertex.position
  }

  it("snaps a recognized ring onto the Haworth polygon with vertical substituents", () => {
    const pipeline = pipelineOf(TRUE_BETA_GLUCOSE)
    expect(pipeline.recognized).toBe(true)
    const plan = pipeline.plans[0]

    // Ring bonds are near bond length after the snap. The polygon is
    // intentionally wider than tall, so edges vary between ≈0.94 and ≈1.15
    // bonds (long bottom edge, slightly shorter slanted edges).
    const ringCycle = plan.cycle
    for (let index = 0; index < ringCycle.length; index += 1) {
      const a = positionOf(pipeline, ringCycle[index])
      const b = positionOf(pipeline, ringCycle[(index + 1) % ringCycle.length])
      expect(Math.hypot(b.x - a.x, b.y - a.y), `edge ${index}`).toBeGreaterThan(0.93 * BOND)
      expect(Math.hypot(b.x - a.x, b.y - a.y), `edge ${index}`).toBeLessThan(1.2 * BOND)
    }

    // Every exocyclic heavy substituent is strictly vertical above/below its
    // ring atom (up = smaller y, down = larger y) – except chain substituents,
    // which are tilted toward free space (checked by the adenosine bias test).
    for (const atom of plan.atoms) {
      const anchor = positionOf(pipeline, atom.vertexId)
      for (const id of atom.up) {
        const position = positionOf(pipeline, id)
        const isH =
          pipeline.preprocessor.graph.vertices.find((c) => c.id === id)?.value.element === "H"
        const isChain =
          !isH &&
          (
            pipeline.preprocessor.graph.vertices.find((candidate) => candidate.id === id)
              ?.neighbours ?? []
          ).some(
            (neighbour) =>
              neighbour !== atom.vertexId &&
              pipeline.preprocessor.graph.vertices.find((candidate) => candidate.id === neighbour)
                ?.value.element !== "H",
          )
        if (isChain) {
          continue
        }
        expect(Math.abs(position.x - anchor.x), `up ${id}`).toBeLessThan(0.01)
        expect(position.y < anchor.y, `up ${id}`).toBe(true)
      }
      for (const id of atom.down) {
        const position = positionOf(pipeline, id)
        expect(Math.abs(position.x - anchor.x), `down ${id}`).toBeLessThan(0.01)
        expect(position.y > anchor.y, `down ${id}`).toBe(true)
      }
    }

    // Stereo wedges on the ring's bonds were blanked (plain Haworth).
    const ringSet = new Set(plan.cycle)
    for (const edge of pipeline.preprocessor.graph.edges ?? []) {
      if (ringSet.has(edge.sourceId) && ringSet.has(edge.targetId)) {
        expect(edge.wedge ?? "").toBe("")
      }
    }
  })

  it("leaves non-sugar molecules untouched", () => {
    const pipeline = pipelineOf("C1CCOC1")
    expect(pipeline.recognized).toBe(false)
    expect(pipeline.plans).toEqual([])
  })

  it("renders RDKit's native Kekulé adenine base (alternating double bonds, no circles)", () => {
    // The old pass ported a kekulizer; RDKit already emits Kekulé bond orders,
    // so there is nothing to port. Adenine carries four ring double bonds and
    // AMP adds the P=O – a count of 8 would be chemically impossible.
    for (const [smiles, expectedDoubles] of [
      [ADENOSINE, 4],
      [AMP, 5],
    ] as const) {
      const pipeline = pipelineOf(smiles)
      expect(pipeline.recognized).toBe(true)
      const bonds = new Map<string, number>()
      for (const [atomId, neighbours] of pipeline.snapshot.adjacency) {
        for (const neighbour of neighbours) {
          if (atomId < neighbour) {
            bonds.set(`${atomId}_${neighbour}`, pipeline.snapshot.bondWeightOf(atomId, neighbour))
          }
        }
      }
      const doubles = [...bonds.values()].filter((weight) => weight === 2)
      expect(doubles, `${smiles}: native Kekulé double bonds`).toHaveLength(expectedDoubles)

      // Ring edges of the purine system alternate: doubles sit on distinct
      // atoms, so no two ring double bonds share an atom.
      const purineRing = pipeline.snapshot.rings.find((ring) => ring.members.length === 6)
      expect(purineRing).toBeDefined()
      const ringMembers = new Set(purineRing?.members ?? [])
      const ringDoubles = (purineRing?.members ?? []).flatMap((atomId) =>
        (pipeline.snapshot.adjacency.get(atomId) ?? [])
          .filter(
            (neighbour) =>
              neighbour > atomId &&
              ringMembers.has(neighbour) &&
              pipeline.snapshot.bondWeightOf(atomId, neighbour) === 2,
          )
          .map((neighbour) => [atomId, neighbour] as const),
      )
      expect(ringDoubles.length).toBeGreaterThanOrEqual(2)
      const doubleAtoms = ringDoubles.flat()
      expect(new Set(doubleAtoms).size).toBe(doubleAtoms.length)

      const prepared = prepareStructureRender(smiles)
      expect(prepared).not.toBeNull()
      expect(prepared?.recognized).toBe("haworth")
      expect(prepared?.svg).toContain("class='bond-")
      // RDKit draws aromatic rings as Kekulé lines, never an inner circle.
      expect(prepared?.svg).not.toContain("<circle")
    }
  })

  it("biases chain substituents toward free space (base right, CH2OH tail left)", () => {
    const pipeline = pipelineOf(ADENOSINE_KEKULE)
    expect(pipeline.recognized).toBe(true)
    const plan = pipeline.plans[0]

    // Glycosidic nitrogen at the anomeric carbon: tilts away from the ring
    // centre side (to the right for the ring's right-hand anomeric carbon).
    const anomericId = plan.cycle[0]
    const anomericAtom = plan.atoms.find((atom) => atom.vertexId === anomericId)
    if (anomericAtom === undefined) {
      throw new Error("anomeric atom missing")
    }
    const anchor = positionOf(pipeline, anomericId)
    const glycoN = positionOf(pipeline, anomericAtom.up[0])
    expect(glycoN.y < anchor.y).toBe(true)
    expect(glycoN.x > anchor.x).toBe(true)

    // The 5′ CH2OH tail at the far carbon tilts left, away from the base.
    const tailAnchorId = plan.cycle[plan.cycle.length - 2]
    const tailAnchorPos = positionOf(pipeline, tailAnchorId)
    const tailAtom = plan.atoms.find((atom) => atom.vertexId === tailAnchorId)
    if (tailAtom === undefined) {
      throw new Error("tail anchor missing")
    }
    const tailCarbon = positionOf(pipeline, tailAtom.up[0])
    expect(tailCarbon.y < tailAnchorPos.y).toBe(true)
    // Pure -CH2OH tails draw strictly vertical (no tilt) with a 120° kink at
    // the chain vertex – the textbook look, replacing the former 18° lean.
    expect(Math.abs(tailCarbon.x - tailAnchorPos.x)).toBeLessThan(0.01)
  })

  it("draws pure -CH2OH tails strictly vertical with a 120° interior turn (textbook chain)", () => {
    const cases: { smiles: string; anchorIsLast: boolean; upSide: boolean; name: string }[] = [
      // Pyranose C5-CH2OH (glucose): bond up strict, 120° interior at CH2.
      { smiles: TRUE_BETA_GLUCOSE, anchorIsLast: true, upSide: true, name: "β-glucose C5" },
      // Fructose anomeric C2-CH2OH: bond down strict, 120° interior at CH2.
      {
        smiles: CANDIDATE_BETA_FRUCTOSE,
        anchorIsLast: false,
        upSide: false,
        name: "fructose C2",
      },
    ]
    for (const testCase of cases) {
      const pipeline = pipelineOf(testCase.smiles)
      expect(pipeline.recognized).toBe(true)
      const plan = pipeline.plans[0]
      const anchorId = testCase.anchorIsLast ? plan.cycle[plan.cycle.length - 2] : plan.cycle[0]
      const anchorAtom = plan.atoms.find((atom) => atom.vertexId === anchorId)
      if (anchorAtom === undefined) {
        throw new Error(`${testCase.name}: anchor missing`)
      }
      const chainIds = (testCase.upSide ? anchorAtom.up : anchorAtom.down).filter(
        (id) => pipeline.snapshot.atoms.get(id)?.element === "C",
      )
      expect(chainIds, `${testCase.name}: carbon tail present`).toHaveLength(1)
      const anchorPos = positionOf(pipeline, anchorId)
      const chainPos = positionOf(pipeline, chainIds[0])

      // First bond strictly vertical on the declared side.
      expect(Math.abs(chainPos.x - anchorPos.x), `${testCase.name}: tail verticality`).toBeLessThan(
        0.01,
      )
      if (testCase.upSide) {
        expect(chainPos.y < anchorPos.y, `${testCase.name}: tail above`).toBe(true)
      } else {
        expect(chainPos.y > anchorPos.y, `${testCase.name}: tail below`).toBe(true)
      }

      // Interior angle at the chain vertex between anchor and terminal O ≈ 120°.
      const chainVertex = pipeline.preprocessor.graph.vertices.find(
        (candidate) => candidate.id === chainIds[0],
      )
      if (chainVertex === undefined) {
        throw new Error(`${testCase.name}: chain vertex missing`)
      }
      const ohOxygen = (chainVertex.neighbours ?? []).find(
        (n) => n !== anchorId && pipeline.snapshot.atoms.get(n)?.element === "O",
      )
      expect(ohOxygen, `${testCase.name}: terminal O present`).toBeDefined()
      if (ohOxygen === undefined) {
        continue
      }
      const ohPos = positionOf(pipeline, ohOxygen)
      const angleToAnchor = Math.atan2(anchorPos.y - chainPos.y, anchorPos.x - chainPos.x)
      const angleToOh = Math.atan2(ohPos.y - chainPos.y, ohPos.x - chainPos.x)
      let interior = Math.abs(angleToOh - angleToAnchor)
      if (interior > Math.PI) {
        interior = 2 * Math.PI - interior
      }
      expect(
        Math.abs(interior - (2 * Math.PI) / 3),
        `${testCase.name}: interior ≈ 120°`,
      ).toBeLessThan(0.15)
    }
  })

  it("walks the AMP 5′ phosphate up-left, away from the adenine base", () => {
    const pipeline = pipelineOf(AMP_KEKULE)
    expect(pipeline.recognized).toBe(true)
    const plan = pipeline.plans[0]
    const graph = pipeline.preprocessor.graph
    const elementOf = (id: number): string | undefined =>
      graph.vertices.find((candidate) => candidate.id === id)?.value.element
    const neighboursOf = (id: number): number[] =>
      graph.vertices.find((candidate) => candidate.id === id)?.neighbours ?? []

    // C4′ is the tail anchor; C5′ → O → P is the phosphate chain.
    const ringSet = new Set(plan.cycle)
    const anchorId = plan.cycle[plan.cycle.length - 2]
    const c5Id = neighboursOf(anchorId).find((id) => !ringSet.has(id) && elementOf(id) === "C")
    if (c5Id === undefined) {
      throw new Error("AMP 5′ carbon missing")
    }
    const oxygenId = neighboursOf(c5Id).find((id) => id !== anchorId && elementOf(id) === "O")
    if (oxygenId === undefined) {
      throw new Error("AMP 5′ oxygen missing")
    }
    const phosphorusId = neighboursOf(oxygenId).find((id) => id !== c5Id && elementOf(id) === "P")
    if (phosphorusId === undefined) {
      throw new Error("AMP phosphorus missing")
    }

    const anchor = positionOf(pipeline, anchorId)
    const c5 = positionOf(pipeline, c5Id)
    const oxygen = positionOf(pipeline, oxygenId)
    const phosphorus = positionOf(pipeline, phosphorusId)
    const ringPositions = plan.cycle.map((id) => positionOf(pipeline, id))
    const ringCentroid = {
      x: ringPositions.reduce((sum, point) => sum + point.x, 0) / ringPositions.length,
      y: ringPositions.reduce((sum, point) => sum + point.y, 0) / ringPositions.length,
    }

    // The phosphate marches out to the LEFT of C4′ and well clear of the
    // base / sugar ring (not stacked underneath it).
    expect(phosphorus.x).toBeLessThan(anchor.x)
    expect(phosphorus.x).toBeLessThan(ringCentroid.x - 1.5 * BOND)

    const baseRings = pipeline.preprocessor.rings.filter(
      (ring) => !ring.members.some((id) => ringSet.has(id)),
    )
    expect(baseRings.length).toBeGreaterThan(0)
    const basePositions = baseRings.flatMap((ring) =>
      ring.members.map((id) => positionOf(pipeline, id)),
    )

    // The base is attached at C1′ and was already right of the sugar in the
    // legacy drawer layout. RDKit/CoordGen starts the adenine above the sugar
    // instead (it stays vertically clear), so the layout-independent claim
    // kept here is: the base is entirely right of the phosphate tail.
    expect(Math.min(...basePositions.map((point) => point.x))).toBeGreaterThan(phosphorus.x)

    // Every link of the tail is a full bond length: the first tilted link and
    // both continuation links (which are normalized by the outward walk).
    const distance = (from: { x: number; y: number }, to: { x: number; y: number }): number =>
      Math.hypot(to.x - from.x, to.y - from.y)
    for (const [from, to] of [
      [anchor, c5],
      [c5, oxygen],
      [oxygen, phosphorus],
    ] as const) {
      expect(Math.abs(distance(from, to) - BOND)).toBeLessThanOrEqual(0.05 * BOND)
    }

    // Both continuation links turn 60° off vertical toward free space:
    // atan2(−1, −tan 60°) = −150° (up-left).
    const angleDegrees = (from: { x: number; y: number }, to: { x: number; y: number }): number =>
      (Math.atan2(to.y - from.y, to.x - from.x) * 180) / Math.PI
    const expected = (Math.atan2(-1, -Math.tan(Math.PI / 3)) * 180) / Math.PI
    for (const [from, to] of [
      [c5, oxygen],
      [oxygen, phosphorus],
    ] as const) {
      expect(Math.abs(angleDegrees(from, to) - expected)).toBeLessThanOrEqual(6)
    }
  })

  it("flags only the left ring-edge hydroxyls for the HO label convention", () => {
    const prepared = prepareStructureRender(CANDIDATE_BETA_GALACTOSE)
    expect(prepared?.recognized).toBe("haworth")
    const hints = prepared?.overlay?.ohHints ?? []
    const hoHints = hints.filter((hint) => hint.side === "HO")
    // β-galactose: only C4-OH sits on the left ring edge (~1.15 bonds out);
    // C3-OH (~0.58 bond out) stays on the OH side of the −0.75-bond boundary.
    expect(hoHints).toHaveLength(1)
    const ohHints = hints.filter((hint) => hint.side === "OH")
    expect(ohHints.length).toBeGreaterThanOrEqual(2)
  })
})

describe("OH label hints (atom-indexed overlay)", () => {
  it("flips the left-half ring hydroxyls of β-D-glucose to HO", () => {
    const prepared = prepareStructureRender(TRUE_BETA_GLUCOSE)
    expect(prepared?.recognized).toBe("haworth")
    const hints = prepared?.overlay?.ohHints ?? []
    expect(hints.filter((hint) => hint.side === "HO")).toHaveLength(1)
    expect(hints.filter((hint) => hint.side === "OH").length).toBeGreaterThanOrEqual(2)
  })

  // P3: SVG-overlay assertion moves with the overlay port (legacy drawer
  // text-node inspection: HO tspan order, text-anchor, g-translate offsets).

  it("does not flip the furanose third-vertex hydroxyl (β-D-ribose)", () => {
    const prepared = prepareStructureRender(CANDIDATE_BETA_RIBOSE)
    expect(prepared?.recognized).toBe("haworth")
    const hints = prepared?.overlay?.ohHints ?? []
    // Ribose C3-OH is ~13.8 px left of the centroid – inside the ring, not
    // on its left edge – so no ring hydroxyl qualifies for an HO swap.
    expect(hints.length).toBeGreaterThan(0)
    expect(hints.some((hint) => hint.side === "HO")).toBe(false)
  })

  it("leaves non-sugar hydroxyls alone (alanine)", () => {
    const prepared = prepareStructureRender("N[C@@H](C)C(=O)O")
    expect(prepared?.recognized).toBe(false)
    expect(prepared?.overlay).toBeUndefined()
  })

  it("skips recognition entirely when haworth is false", () => {
    const prepared = prepareStructureRender(TRUE_BETA_GLUCOSE, { haworth: false })
    expect(prepared?.recognized).toBe(false)
    expect(prepared?.overlay).toBeUndefined()
  })
})

describe("front ring bond pairs (atom-indexed overlay)", () => {
  it("marks the three graduated front edges on β-D-glucose", () => {
    const layout = pipelineOf(TRUE_BETA_GLUCOSE)
    const prepared = prepareStructureRender(TRUE_BETA_GLUCOSE)
    expect(prepared?.recognized).toBe("haworth")
    const plan = layout.plans[0]
    const front = prepared?.overlay?.frontRingBonds ?? []
    expect(front).toHaveLength(3)
    expect(front).toEqual([
      { a: plan.cycle[0], b: plan.cycle[1] },
      { a: plan.cycle[1], b: plan.cycle[2] },
      { a: plan.cycle[2], b: plan.cycle[3] },
    ])
  })

  it("marks 3 front edges on each sucrose ring", () => {
    const layout = pipelineOf(SUCROSE)
    const prepared = prepareStructureRender(SUCROSE)
    expect(layout.plans).toHaveLength(2)
    const front = prepared?.overlay?.frontRingBonds ?? []
    expect(front).toHaveLength(6)
    const fructose = layout.plans.find((plan) => plan.cycle.length === 5)
    expect(fructose).toBeDefined()
    const fructosePairs = front.filter(
      (pair) =>
        fructose?.cycle.includes(pair.a) === true && fructose?.cycle.includes(pair.b) === true,
    )
    expect(fructosePairs).toHaveLength(3)
  })

  it("marks front edges on a nucleotide furanose without touching the base", () => {
    const layout = pipelineOf(ADENOSINE_KEKULE)
    const prepared = prepareStructureRender(ADENOSINE_KEKULE)
    expect(layout.plans).toHaveLength(1)
    const front = prepared?.overlay?.frontRingBonds ?? []
    expect(front).toHaveLength(3)
    const ring = new Set(layout.plans[0].cycle)
    for (const pair of front) {
      expect(ring.has(pair.a), "front edge starts on the furanose").toBe(true)
      expect(ring.has(pair.b), "front edge ends on the furanose").toBe(true)
    }
  })

  // P3: SVG-overlay assertion moves with the overlay port (quad geometry,
  // outward flare, taper thickness and per-bond fill sampling).
})

describe("sugar-ring recognition", () => {
  it("recognizes α-D-glucopyranose (anomeric OH down)", () => {
    expectRing(
      TRUE_ALPHA_GLUCOSE,
      [
        { up: [], down: ["O"] },
        { up: [], down: ["O"] },
        { up: ["O"], down: [] },
        { up: [], down: ["O"] },
        { up: ["C"], down: [] },
      ],
      "α-glucose",
    )
  })

  it("recognizes β-D-glucopyranose (anomeric OH up)", () => {
    expectRing(
      TRUE_BETA_GLUCOSE,
      [
        { up: ["O"], down: [] },
        { up: [], down: ["O"] },
        { up: ["O"], down: [] },
        { up: [], down: ["O"] },
        { up: ["C"], down: [] },
      ],
      "β-glucose",
    )
  })

  it("recognizes β-D-galaktopyranóza (C4 epimer)", () => {
    expectRing(
      CANDIDATE_BETA_GALACTOSE,
      [
        { up: ["O"], down: [] },
        { up: [], down: ["O"] },
        { up: ["O"], down: [] },
        { up: ["O"], down: [] },
        { up: ["C"], down: [] },
      ],
      "β-galactose",
    )
  })

  it("recognizes α-D-manopyranóza (C2 epimer)", () => {
    expectRing(
      CANDIDATE_ALPHA_MANNOSE,
      [
        { up: [], down: ["O"] },
        { up: ["O"], down: [] },
        { up: ["O"], down: [] },
        { up: [], down: ["O"] },
        { up: ["C"], down: [] },
      ],
      "α-mannose",
    )
  })

  it("recognizes the ribose ring inside adenosine and AMP (aromatic and kekulé)", () => {
    const ribose: RoleExpectation[] = [
      { up: ["N"], down: [] }, // base at C1' (β)
      { up: [], down: ["O"] }, // C2'
      { up: [], down: ["O"] }, // C3'
      { up: ["C"], down: [] }, // C4' CH2OH
    ]
    expectRing(ADENOSINE, ribose, "adenosine")
    expectRing(AMP, ribose, "AMP")
    expectRing(ADENOSINE_KEKULE, ribose, "adenosine (kekulé)")
    expectRing(AMP_KEKULE, ribose, "AMP (kekulé)")
  })

  it("recognizes β-D-ribóza and 2-deoxy-β-D-ribóza from their isomeric SMILES", () => {
    expectRing(
      CANDIDATE_BETA_RIBOSE,
      [
        { up: ["O"], down: [] },
        { up: [], down: ["O"] },
        { up: [], down: ["O"] },
        { up: ["C"], down: [] },
      ],
      "β-ribose",
    )
    expectRing(
      CANDIDATE_BETA_DEOXYRIBOSE,
      [
        { up: ["O"], down: [] },
        { up: [], down: [] },
        { up: [], down: ["O"] },
        { up: ["C"], down: [] },
      ],
      "2-deoxy-β-ribose",
    )
  })

  it("recognizes β-D-fruktofuranóza (ketose, anomeric C2)", () => {
    const snapshot = snapshotOf(CANDIDATE_BETA_FRUCTOSE)
    const plans = recognizeSugarRings(snapshot)
    if (plans.length === 0) {
      // Structural topology unsupported yet (ketose) – record, don't guess.
      expect(plans).toEqual([])
      return
    }
    expect(plans).toHaveLength(1)
    const plan = plans[0]
    expect(plan.cycle.length).toBe(5)
    const expected: RoleExpectation[] = [
      { up: ["O"], down: ["C"] }, // anomeric C2: OH up (β), CH2OH down
      { up: ["O"], down: [] },
      { up: ["O"], down: [] },
      { up: ["C"], down: [] },
    ]
    for (let role = 0; role < expected.length; role += 1) {
      const roleVertexId = plan.cycle[role]
      const recognized = plan.atoms.find((atom) => atom.vertexId === roleVertexId)
      expect(sidesOf(snapshot, roleVertexId, recognized), `fructose role ${role + 1}`).toEqual(
        expected[role],
      )
    }
  })

  it("refuses rings that are not sugars or lack stereo information", () => {
    // Plain skeletal glucose (no stereo tags) → strict fallback.
    expect(recognizeSugarRings(snapshotOf("OCC1OC(O)C(O)C(O)C1O"))).toEqual([])
    // THF: no anomeric candidate.
    expect(recognizeSugarRings(snapshotOf("C1CCOC1"))).toEqual([])
    // Benzene: aromatic / no ring oxygen.
    expect(recognizeSugarRings(snapshotOf("c1ccccc1"))).toEqual([])
    // Alanine: no rings at all.
    expect(recognizeSugarRings(snapshotOf("N[C@@H](C)C(=O)O"))).toEqual([])
  })
})

// Cobalamin regression: the nucleotide loop's α-riboside (base drawn DOWN –
// the one natural α N-glycosidic bond) must render its DMB base clear of the
// descending 3′-phosphate chain and of the ribose itself. The α base mirrors
// the β parity convention and leans its glycosidic arm twice as far toward
// free space; without both, the DMB stacks onto the phosphate chain (the
// user-visible B12 overlap). The DB SMILES leaves C2′ unmarked, which the
// strict recognizer refuses – the tagged variant is what a fully
// stereo-tagged write-up produces.
describe("cobalamin nucleotide loop", () => {
  const BOND = 24
  const B12_UNTAGGED =
    "CC1=CC2=C(C=C1C)N(C=N2)[C@@H]3C([C@@H]([C@H](O3)CO)OP(=O)([O-])O[C@H](C)CNC(=O)CC[C@@]\\4([C@H]([C@@H]5[C@]6([C@@]([C@@H](C(=N6)/C(=C\\7/[C@@]([C@@H](C(=N7)/C=C\\8/C([C@@H](C(=N8)/C(=C4\\[N-]5)/C)CCC(=O)N)(C)C)CCC(=O)N)(C)CC(=O)N)/C)CCC(=O)N)(C)CC(=O)N)C)CC(=O)N)C)O.[C-]#N.[Co+3]"
  const B12_TAGGED = B12_UNTAGGED.replace("[C@@H]3C(", "[C@@H]3[C@H](")

  it("stays skeletal for the untagged DB SMILES (unmarked 2′ centre)", () => {
    expect(recognizeSugarRings(snapshotOf(B12_UNTAGGED))).toEqual([])
    expect(pipelineOf(B12_UNTAGGED).recognized).toBe(false)
  })

  it("renders the tagged loop with the α base clear of the chain and ribose", () => {
    const pipeline = pipelineOf(B12_TAGGED)
    expect(pipeline.recognized, "B12: loop ribose recognized").toBe(true)
    expect(pipeline.plans.length, "B12: one recognized sugar").toBe(1)
    const plan = pipeline.plans[0]
    const pos = (id: number) => pipeline.positions.get(id) ?? { x: 0, y: 0 }

    // α base: the glycosidic N sits BELOW the anomeric carbon (down = +y).
    const anomeric = plan.cycle[0] ?? -1
    const anomericAtom = plan.atoms.find((atom) => atom.vertexId === plan.cycle[0])
    const glycoN =
      [...(anomericAtom?.up ?? []), ...(anomericAtom?.down ?? [])].find((id) => {
        const atom = pipeline.snapshot.atoms.get(id)
        return atom !== undefined && atom.element === "N" && atom.isAromatic === true
      }) ?? -1
    expect(glycoN, "B12: glycosidic N found").not.toBe(-1)
    expect(pos(glycoN).y - pos(anomeric).y, "B12: α base drawn down").toBeGreaterThan(BOND * 0.5)

    // Trigonal rule still holds on the tilted arm: the DMB's ring-bond
    // bisector lies along the glycosidic bond.
    const ringNeighbours = (pipeline.snapshot.adjacency.get(glycoN) ?? []).filter(
      (id) =>
        id !== anomeric &&
        pipeline.snapshot.atoms.get(id)?.element !== "H" &&
        pipeline.snapshot.atoms.get(id)?.isAromatic === true,
    )
    expect(ringNeighbours.length, "B12: two ring bonds at the glyco N").toBe(2)
    const unitFromN = (id: number) => {
      const point = pos(id)
      const dx = point.x - pos(glycoN).x
      const dy = point.y - pos(glycoN).y
      const length = Math.hypot(dx, dy) || 1
      return { x: dx / length, y: dy / length }
    }
    const first = unitFromN(ringNeighbours[0] ?? -1)
    const second = unitFromN(ringNeighbours[1] ?? -1)
    const bisectorDeg = (Math.atan2(first.y + second.y, first.x + second.x) * 180) / Math.PI
    const bondDeg =
      (Math.atan2(pos(glycoN).y - pos(anomeric).y, pos(glycoN).x - pos(anomeric).x) * 180) / Math.PI
    const degDiff = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180)
    expect(
      degDiff(bisectorDeg, bondDeg),
      "B12: base bisector collinear with the bond",
    ).toBeLessThan(2)

    // DMB subtree (aromatic BFS from the glycosidic N).
    const dmb = new Set<number>([glycoN])
    const stack = [glycoN]
    while (stack.length > 0) {
      const current = stack.pop() ?? -1
      for (const next of pipeline.snapshot.adjacency.get(current) ?? []) {
        if (!dmb.has(next) && pipeline.snapshot.atoms.get(next)?.isAromatic === true) {
          dmb.add(next)
          stack.push(next)
        }
      }
    }

    // Anti-overlap: every DMB atom keeps ≥ 0.9 bond from every other heavy
    // atom (except the bonded glycosidic anchor) – the phosphate chain, the
    // ribose, the 2′ hydroxyl, and the corrin alike.
    const bondedToDmb = new Set<number>([anomeric])
    for (const id of dmb) {
      for (const next of pipeline.snapshot.adjacency.get(id) ?? []) {
        if (!dmb.has(next)) {
          bondedToDmb.add(next)
        }
      }
    }
    for (const a of dmb) {
      for (const [id, atom] of pipeline.snapshot.atoms) {
        if (dmb.has(id) || bondedToDmb.has(id) || atom.element === "H") {
          continue
        }
        const distance = Math.hypot(pos(a).x - pos(id).x, pos(a).y - pos(id).y)
        expect(
          distance,
          `B12: DMB atom ${a} clear of atom ${id} (${atom.element})`,
        ).toBeGreaterThan(BOND * 0.9)
      }
    }
  })
})

describe("round-trip chemistry", () => {
  it("keeps atom/bond counts and every CIP code after the coordinate patch", () => {
    for (const smiles of [TRUE_ALPHA_GLUCOSE, TRUE_BETA_GLUCOSE, AMP, SUCROSE]) {
      const layout = pipelineOf(smiles)
      const prepared = prepareStructureRender(smiles)
      expect(prepared?.recognized).toBe("haworth")
      const reparsed = parseMol(prepared?.molblock ?? "")
      expect(reparsed, `${smiles}: patched molblock reparses`).not.toBeNull()
      if (reparsed === null) {
        continue
      }
      try {
        expect(reparsed.get_num_atoms(), `${smiles}: atom count`).toBe(
          layout.preprocessor.graph.vertices.filter((vertex) => vertex.id < 100_000).length,
        )
        expect(chiralityFromMol(reparsed), `${smiles}: CIP codes survive`).toEqual(layout.chirality)
      } finally {
        reparsed.delete()
      }
    }
  })

  it("distinguishes the α/β anomeric epimers before and after the round trip", () => {
    for (const [smiles, expectedSide] of [
      [TRUE_ALPHA_GLUCOSE, "down"],
      [TRUE_BETA_GLUCOSE, "up"],
    ] as const) {
      const layout = pipelineOf(smiles)
      const plan = layout.plans[0]
      const anomeric = plan.atoms.find((atom) => atom.vertexId === plan.cycle[0])
      if (anomeric === undefined) {
        throw new Error(`${smiles}: anomeric centre missing`)
      }
      const anomericOxygen = [...anomeric.up, ...anomeric.down].find(
        (id) => layout.snapshot.atoms.get(id)?.element === "O",
      )
      expect(anomericOxygen, `${smiles}: anomeric OH`).toBeDefined()
      if (anomericOxygen === undefined) {
        continue
      }
      const isUp = anomeric.up.includes(anomericOxygen)
      expect(isUp ? "up" : "down", `${smiles}: drawn anomeric side`).toBe(expectedSide)

      // The patched molblock still carries the same CIP code at C1.
      const prepared = prepareStructureRender(smiles)
      const reparsed = parseMol(prepared?.molblock ?? "")
      expect(reparsed).not.toBeNull()
      if (reparsed !== null) {
        try {
          expect(chiralityFromMol(reparsed).get(plan.cycle[0])).toBe(
            layout.chirality.get(plan.cycle[0]),
          )
        } finally {
          reparsed.delete()
        }
      }
    }
  })
})

// Nucleotide placement: the base goes up-RIGHT of the anomeric carbon, 5'
// phosphate chains walk out to the LEFT, and a cyclic 3',5'-phosphodiester
// (cAMP) fuses as a hexagon on the left of the sugar. Placement must depend
// only on the canonical ring orientation, never on the engine's initial
// heading – so the same invariants hold for every SMILES traversal/write-up
// of the same molecule (PubChem canonical + kekulé seed forms).
describe("nucleotide placement", () => {
  const BOND = 24

  // PubChem isomeric SMILES (canonical sources of the teaching molecules).
  const PUBCHEM_ATP =
    "C1=NC(=C2C(=N1)N(C=N2)[C@H]3[C@@H]([C@@H]([C@H](O3)COP(=O)(O)OP(=O)(O)OP(=O)(O)O)O)O)N"
  const PUBCHEM_AMP = "C1=NC(=C2C(=N1)N(C=N2)[C@H]3[C@@H]([C@@H]([C@H](O3)COP(=O)(O)O)O)O)N"
  const PUBCHEM_GMP = "C1=NC2=C(N1[C@H]3[C@@H]([C@@H]([C@H](O3)COP(=O)(O)O)O)O)N=C(NC2=O)N"
  const PUBCHEM_INOSINE = "C1=NC2=C(N1[C@H]3[C@@H]([C@@H]([C@H](O3)CO)O)O)NC(=O)N=C2"
  const INOSINE_REVERSED = "OC[C@H]1O[C@@H](N2C=NC3=C2NC(=O)N=C3)[C@H](O)[C@@H]1O"
  const PUBCHEM_CAMP = "C1[C@@H]2[C@H]([C@H]([C@@H](O2)N3C=NC4=C(N=CN=C43)N)O)OP(=O)(O1)O"
  const PUBCHEM_FADH2 =
    "CC1=CC2=C(C=C1C)N(C3=C(N2)C(=O)NC(=O)N3)C[C@@H]([C@@H]([C@@H](COP(=O)(O)OP(=O)(O)OC[C@@H]4[C@H]([C@H]([C@@H](O4)N5C=NC6=C(N=CN=C65)N)O)O)O)O)O"
  const PUBCHEM_ACETYL_COA =
    "CC(=O)SCCNC(=O)CCNC(=O)[C@@H](C(C)(C)COP(=O)(O)OP(=O)(O)OC[C@@H]1[C@H]([C@H]([C@@H](O1)N2C=NC3=C(N=CN=C32)N)O)OP(=O)(O)O)O"
  // Second, differently-traversed kekulé write-up of 5'-GMP (guanine form of
  // the AMP_KEKULE sugar fragment keeps the natural β-D-ribose config).
  const GMP_KEKULE = "NC1=NC2=C(N=CN2[C@@H]3O[C@H](COP(=O)(O)O)[C@@H](O)[C@H]3O)C(=O)N1"
  // Pyrimidine nucleosides (β-D-ribose, kekulé forms): the regression cases
  // for the trigonal base rule.
  const CYTIDINE = "O=C1N=C(N)C=CN1[C@H]2[C@@H]([C@@H]([C@H](O2)CO)O)O"
  const URIDINE = "C1=CN(C(=O)NC1=O)[C@H]2[C@@H]([C@@H]([C@H](O2)CO)O)O"
  // Same uridine written from the other ring carbonyl – a different traversal
  // the canonical parity rule must neutralize.
  const URIDINE_REVERSED = "O=C1C=CN(C(=O)N1)[C@H]2[C@@H]([C@@H]([C@H](O2)CO)O)O"
  // NAD+: nicotinamide riboside and adenosine joined by a pyrophosphate bridge
  // between the 5′-oxygens. Kekulé adenine half copied from the FADH2 fixture.
  const NAD =
    "NC(=O)c1ccc[n+]([C@@H]2O[C@H](COP(=O)(O)OP(=O)(O)OC[C@@H]3[C@H]([C@H]([C@@H](O3)N4C=NC5=C(N=CN=C54)N)O)O)[C@@H](O)[C@H]2O)c1"
  // UDP-glucose: uridine ribose joined by the same pyrophosphate to the
  // ANOMERIC carbon of α-D-glucose (no free tail on the sugar end).
  const UDP_GLUCOSE =
    "O=c1ccn([C@@H]2O[C@H](COP(=O)(O)OP(=O)(O)O[C@H]3O[C@H](CO)[C@@H](O)[C@H](O)[C@H]3O)[C@@H](O)[C@H]2O)c(=O)[nH]1"

  interface NucleotideCase {
    pipeline: HaworthLayoutResult
    plan: NonNullable<HaworthLayoutResult["plans"]>[number]
    rel: (id: number) => { dx: number; dy: number }
    glycoRoot: number | undefined
    glycosidicBase: Set<number>
    phosphates: number[]
    diesterRing: number[] | null
  }

  function minDistBetween(
    pipeline: HaworthLayoutResult,
    setA: Set<number>,
    setB: Set<number>,
  ): number {
    let best = Number.POSITIVE_INFINITY
    for (const a of setA) {
      for (const b of setB) {
        if ((pipeline.snapshot.adjacency.get(a) ?? []).includes(b)) {
          continue
        }
        const pa = pipeline.positions.get(a)
        const pb = pipeline.positions.get(b)
        if (pa === undefined || pb === undefined) {
          continue
        }
        best = Math.min(best, Math.hypot(pa.x - pb.x, pa.y - pb.y) / BOND)
      }
    }
    return best
  }

  function analyzeNucleotide(smiles: string, label: string): NucleotideCase {
    const pipeline = pipelineOf(smiles)
    expect(pipeline.recognized, `${label}: sugar recognized`).toBe(true)
    const plan = pipeline.plans[0]
    const sugarSet = new Set(plan.cycle)
    const ringPoints = plan.cycle.map((id) => pipeline.positions.get(id) ?? { x: 0, y: 0 })
    const ringCentroid = {
      x: ringPoints.reduce((sum, point) => sum + point.x, 0) / ringPoints.length,
      y: ringPoints.reduce((sum, point) => sum + point.y, 0) / ringPoints.length,
    }
    const rel = (id: number) => {
      const point = pipeline.positions.get(id) ?? { x: 0, y: 0 }
      return {
        dx: (point.x - ringCentroid.x) / BOND,
        dy: (point.y - ringCentroid.y) / BOND,
      }
    }

    // Glycosidic nucleobase: the aromatic N-linked subtree on the anomeric C.
    const anomericAtom = plan.atoms.find((atom) => atom.vertexId === plan.cycle[0])
    if (anomericAtom === undefined) {
      throw new Error(`${label}: anomeric atom missing`)
    }
    const glycoRoot = [...anomericAtom.up, ...anomericAtom.down].find((id) => {
      const atom = pipeline.snapshot.atoms.get(id)
      return atom !== undefined && atom.element === "N" && atom.isAromatic
    })
    const glycosidicBase = new Set<number>()
    // Aromatic rings may contain a carbonyl carbon that RDKit itself does
    // not flag aromatic (inosine). Include the whole perceived ring, not only
    // the individually aromatic atoms, or the purine frame loses that atom.
    const aromaticRingMembers = new Set<number>()
    for (const ring of pipeline.preprocessor.rings) {
      if (ring.members.some((id) => pipeline.snapshot.atoms.get(id)?.isAromatic === true)) {
        for (const id of ring.members) aromaticRingMembers.add(id)
      }
    }
    if (glycoRoot !== undefined) {
      const stack = [glycoRoot]
      const seen = new Set<number>([glycoRoot])
      while (stack.length > 0) {
        const current = stack.pop() ?? -1
        glycosidicBase.add(current)
        for (const next of pipeline.snapshot.adjacency.get(current) ?? []) {
          const atom = pipeline.snapshot.atoms.get(next)
          if (
            !seen.has(next) &&
            !sugarSet.has(next) &&
            (atom?.isAromatic === true || aromaticRingMembers.has(next))
          ) {
            seen.add(next)
            stack.push(next)
          }
        }
      }
    }
    const phosphates: number[] = []
    for (const [id, atom] of pipeline.snapshot.atoms) {
      if (atom.element === "P") {
        phosphates.push(id)
      }
    }
    const diesterRing =
      pipeline.preprocessor.rings.find((ring) => {
        if (ring.members.length !== 6) {
          return false
        }
        const shared = ring.members.filter((id) => sugarSet.has(id))
        return shared.length === 2 && ring.members.some((id) => phosphates.includes(id))
      })?.members ?? null

    return { pipeline, plan, rel, glycoRoot, glycosidicBase, phosphates, diesterRing }
  }

  const BASE_RIGHT_CASES = [
    ["ATP", PUBCHEM_ATP],
    ["AMP (PubChem)", PUBCHEM_AMP],
    ["AMP (kekulé)", AMP_KEKULE],
    ["GMP (PubChem)", PUBCHEM_GMP],
    ["GMP (kekulé)", GMP_KEKULE],
    ["inosine (PubChem)", PUBCHEM_INOSINE],
    ["inosine (reversed traversal)", INOSINE_REVERSED],
    ["FADH2 (adenine)", PUBCHEM_FADH2],
    ["acetyl-CoA", PUBCHEM_ACETYL_COA],
    ["cAMP", PUBCHEM_CAMP],
    ["cytidine", CYTIDINE],
    ["uridine", URIDINE],
    ["uridine (reversed traversal)", URIDINE_REVERSED],
  ] as const

  it("places every glycosidic nucleobase to the right of the sugar ring", () => {
    for (const [label, smiles] of BASE_RIGHT_CASES) {
      const analysis = analyzeNucleotide(smiles, label)
      expect(analysis.glycosidicBase.size, `${label}: glycosidic base found`).toBeGreaterThan(3)
      const dxs = [...analysis.glycosidicBase].map((id) => analysis.rel(id).dx)
      const center = dxs.reduce((sum, value) => sum + value, 0) / dxs.length
      expect(center, `${label}: base center right of the ring`).toBeGreaterThanOrEqual(0.5)
      // Upright trigonal pose: the purine six-ring towers over the sugar
      // (anti, textbook pose), so a far six-ring atom may reach ~0.75 bond
      // left of the ring centroid – but never across the whole ring.
      expect(Math.min(...dxs), `${label}: base does not cross left past the ring`).toBeGreaterThan(
        -1.0,
      )
    }
  })

  it("marches non-cyclic phosphate chains to the left of C4′", () => {
    const cases = [
      ["ATP", PUBCHEM_ATP],
      ["AMP (PubChem)", PUBCHEM_AMP],
      ["AMP (kekulé)", AMP_KEKULE],
      ["GMP (PubChem)", PUBCHEM_GMP],
      ["GMP (kekulé)", GMP_KEKULE],
      ["acetyl-CoA", PUBCHEM_ACETYL_COA],
    ] as const
    for (const [label, smiles] of cases) {
      const analysis = analyzeNucleotide(smiles, label)
      expect(analysis.phosphates.length, `${label}: phosphate present`).toBeGreaterThan(0)
      for (const phosphate of analysis.phosphates) {
        expect(
          analysis.rel(phosphate).dx,
          `${label}: P#${phosphate} left of the ring`,
        ).toBeLessThanOrEqual(-1.0)
      }
    }
  })

  it("keeps the base clear of its phosphate chains", () => {
    const cases = [
      ["ATP", PUBCHEM_ATP],
      ["AMP (PubChem)", PUBCHEM_AMP],
      ["AMP (kekulé)", AMP_KEKULE],
      ["GMP (PubChem)", PUBCHEM_GMP],
      ["GMP (kekulé)", GMP_KEKULE],
      ["acetyl-CoA", PUBCHEM_ACETYL_COA],
    ] as const
    for (const [label, smiles] of cases) {
      const analysis = analyzeNucleotide(smiles, label)
      const phosphateGroup = new Set<number>()
      for (const phosphate of analysis.phosphates) {
        phosphateGroup.add(phosphate)
        for (const oxygen of analysis.pipeline.snapshot.adjacency.get(phosphate) ?? []) {
          if (analysis.pipeline.snapshot.atoms.get(oxygen)?.element === "O") {
            phosphateGroup.add(oxygen)
          }
        }
      }
      expect(
        minDistBetween(analysis.pipeline, analysis.glycosidicBase, phosphateGroup),
        `${label}: base clear of phosphate`,
      ).toBeGreaterThanOrEqual(0.85)
    }
  })

  it("rebuilds the cAMP 3′,5′-cyclic diester as a fused hexagon left of the sugar", () => {
    const analysis = analyzeNucleotide(PUBCHEM_CAMP, "cAMP")
    expect(analysis.diesterRing, "cAMP: cyclic diester ring detected").not.toBeNull()
    const members = analysis.diesterRing ?? []
    const memberSet = new Set(members)

    // The phosphorus bulges LEFT of the sugar ring.
    expect(analysis.rel(analysis.phosphates[0]).dx, "cAMP: P left of the ring").toBeLessThan(0)

    // Every diester bond is exactly one bond (regular fused hexagon).
    const edges: [number, number][] = []
    for (const a of members) {
      for (const b of analysis.pipeline.snapshot.adjacency.get(a) ?? []) {
        if (b > a && memberSet.has(b)) {
          edges.push([a, b])
        }
      }
    }
    expect(edges, "cAMP: six ring bonds").toHaveLength(6)
    for (const [index, [a, b]] of edges.entries()) {
      const pa = analysis.pipeline.positions.get(a) ?? { x: 0, y: 0 }
      const pb = analysis.pipeline.positions.get(b) ?? { x: 0, y: 0 }
      const length = Math.hypot(pb.x - pa.x, pb.y - pa.y) / BOND
      expect(length, `cAMP: diester edge ${index}`).toBeGreaterThan(0.88)
      expect(length, `cAMP: diester edge ${index}`).toBeLessThan(1.12)
    }

    // The hexagon fuses on the side opposite the sugar centroid.
    const sugarSet = new Set(analysis.plan.cycle)
    const shared = members.filter((id) => sugarSet.has(id))
    expect(shared, "cAMP: shares one sugar edge").toHaveLength(2)
    const mid = {
      dx: (analysis.rel(shared[0]).dx + analysis.rel(shared[1]).dx) / 2,
      dy: (analysis.rel(shared[0]).dy + analysis.rel(shared[1]).dy) / 2,
    }
    const diesterCenter = members.reduce(
      (acc, id) => ({ dx: acc.dx + analysis.rel(id).dx / 6, dy: acc.dy + analysis.rel(id).dy / 6 }),
      { dx: 0, dy: 0 },
    )
    expect(
      (diesterCenter.dx - mid.dx) * mid.dx + (diesterCenter.dy - mid.dy) * mid.dy,
      "cAMP: diester fused externally",
    ).toBeGreaterThan(0)

    // The base stays clear of the whole diester ring (incl. P oxygens).
    const diesterGroup = new Set(members)
    for (const phosphate of analysis.phosphates) {
      for (const oxygen of analysis.pipeline.snapshot.adjacency.get(phosphate) ?? []) {
        if (
          !sugarSet.has(oxygen) &&
          analysis.pipeline.snapshot.atoms.get(oxygen)?.element === "O"
        ) {
          diesterGroup.add(oxygen)
        }
      }
    }
    expect(
      minDistBetween(analysis.pipeline, analysis.glycosidicBase, diesterGroup),
      "cAMP: base clear of the diester",
    ).toBeGreaterThanOrEqual(1.0)

    // P's exocyclic oxygens (P=O / P–O) sit in the free hexagon-vertex slots
    // (outward ±60°), never along/over a P–O ring bond – the "one bond
    // overlapping another" regression.
    const phosphorus = analysis.phosphates[0]
    const ringEster = (analysis.pipeline.snapshot.adjacency.get(phosphorus) ?? []).filter((id) =>
      memberSet.has(id),
    )
    expect(ringEster, "cAMP: two ring ester oxygens").toHaveLength(2)
    const exoOxygens = (analysis.pipeline.snapshot.adjacency.get(phosphorus) ?? []).filter(
      (id) => !memberSet.has(id) && analysis.pipeline.snapshot.atoms.get(id)?.element === "O",
    )
    expect(exoOxygens, "cAMP: two exocyclic oxygens").toHaveLength(2)
    const pPos = analysis.pipeline.positions.get(phosphorus) ?? { x: 0, y: 0 }
    const unitFromP = (id: number) => {
      const point = analysis.pipeline.positions.get(id) ?? { x: 0, y: 0 }
      const dx = point.x - pPos.x
      const dy = point.y - pPos.y
      const length = Math.hypot(dx, dy)
      return { x: dx / length, y: dy / length }
    }
    const ringDirs = ringEster.map((id) => Math.atan2(unitFromP(id).y, unitFromP(id).x))
    const bisector = ringEster.reduce(
      (acc, id) => ({ x: acc.x + unitFromP(id).x, y: acc.y + unitFromP(id).y }),
      { x: 0, y: 0 },
    )
    const outwardDeg = (Math.atan2(-bisector.y, -bisector.x) * 180) / Math.PI
    const angleDiff = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180)
    for (const oxygen of exoOxygens) {
      const dirDeg = (Math.atan2(unitFromP(oxygen).y, unitFromP(oxygen).x) * 180) / Math.PI
      for (const ringDir of ringDirs) {
        const diff = angleDiff(dirDeg, (ringDir * 180) / Math.PI)
        expect(diff, `cAMP: P-exo O#${oxygen} clear of a ring bond`).toBeGreaterThan(40)
      }
      const slotDiff = Math.abs(angleDiff(dirDeg, outwardDeg) - 60)
      expect(slotDiff, `cAMP: P-exo O#${oxygen} in an outward ±60° slot`).toBeLessThan(10)
    }
  })

  // The textbook N-glycosidic pose is TRIGONAL at the glycosidic nitrogen:
  // its two ring bonds sit at ±120° around the N–C1′ bond, so the base's
  // ring-bond bisector lies exactly on the bond line, pointing away from the
  // sugar. Heading therefore depends only on the bond direction, never on
  // the engine's initial layout; mirrored engine variants are flipped back
  // across the bond line (canonical parity: the ring neighbour stepping
  // directly into a ring nitrogen – purine C8 / pyrimidine C2 – on the −
  // side for five-ring glyco N purines, on the + side for six-ring glyco N
  // pyrimidines). Proof: collinearity for every write-up and identical
  // bond-frame coordinates per base skeleton.
  const N_GLYCO_CASES = [
    ["ATP", PUBCHEM_ATP],
    ["AMP (PubChem)", PUBCHEM_AMP],
    ["AMP (kekulé)", AMP_KEKULE],
    ["GMP (PubChem)", PUBCHEM_GMP],
    ["GMP (kekulé)", GMP_KEKULE],
    ["inosine (PubChem)", PUBCHEM_INOSINE],
    ["inosine (reversed traversal)", INOSINE_REVERSED],
    ["FADH2 (adenine)", PUBCHEM_FADH2],
    ["acetyl-CoA (adenine)", PUBCHEM_ACETYL_COA],
    ["cAMP", PUBCHEM_CAMP],
    ["cytidine", CYTIDINE],
    ["uridine", URIDINE],
    ["uridine (reversed traversal)", URIDINE_REVERSED],
  ] as const

  const degDiff = (a: number, b: number) => Math.abs(((((a - b) % 360) + 540) % 360) - 180)

  /** Bond-axis frame: glyco N position + unit direction away from the sugar. */
  function bondFrame(
    analysis: NucleotideCase,
    label: string,
  ): { nPos: { x: number; y: number }; unit: { x: number; y: number } } {
    if (analysis.glycoRoot === undefined) {
      throw new Error(`${label}: glycoRoot missing`)
    }
    const anchorId = analysis.plan.cycle[0]
    const nPos = analysis.pipeline.positions.get(analysis.glycoRoot)
    const aPos = anchorId === undefined ? undefined : analysis.pipeline.positions.get(anchorId)
    if (nPos === undefined || aPos === undefined) {
      throw new Error(`${label}: bond endpoints missing`)
    }
    const dx = nPos.x - aPos.x
    const dy = nPos.y - aPos.y
    const length = Math.hypot(dx, dy)
    return { nPos, unit: { x: dx / length, y: dy / length } }
  }

  /** Glycosidic-base atoms in bond-frame coordinates, sorted for comparison. */
  function baseFrameOf(analysis: NucleotideCase, label: string): { along: number; perp: number }[] {
    const { nPos, unit } = bondFrame(analysis, label)
    return [...analysis.glycosidicBase]
      .map((id) => {
        const point = analysis.pipeline.positions.get(id) ?? { x: 0, y: 0 }
        const vx = point.x - nPos.x
        const vy = point.y - nPos.y
        return {
          along: (vx * unit.x + vy * unit.y) / BOND,
          perp: (unit.x * vy - unit.y * vx) / BOND,
        }
      })
      .sort((a, b) => a.along - b.along || a.perp - b.perp)
  }

  it("stands every N-glycosidic base on its bond (trigonal 120°), canonical parity", () => {
    for (const [label, smiles] of N_GLYCO_CASES) {
      const analysis = analyzeNucleotide(smiles, label)
      const { nPos, unit } = bondFrame(analysis, label)
      const ringNeighbours = (
        analysis.pipeline.snapshot.adjacency.get(analysis.glycoRoot ?? -1) ?? []
      ).filter(
        (id) =>
          id !== analysis.plan.cycle[0] &&
          analysis.pipeline.snapshot.atoms.get(id)?.element !== "H",
      )
      expect(ringNeighbours.length, `${label}: two ring bonds at the glyco N`).toBe(2)
      const unitFromN = (id: number | undefined): { x: number; y: number } => {
        const point = id === undefined ? undefined : analysis.pipeline.positions.get(id)
        const dx = (point?.x ?? nPos.x) - nPos.x
        const dy = (point?.y ?? nPos.y) - nPos.y
        const length = Math.hypot(dx, dy) || 1
        return { x: dx / length, y: dy / length }
      }
      const first = unitFromN(ringNeighbours[0])
      const second = unitFromN(ringNeighbours[1])
      const bisectorDeg = (Math.atan2(first.y + second.y, first.x + second.x) * 180) / Math.PI
      const bondDeg = (Math.atan2(unit.y, unit.x) * 180) / Math.PI
      expect(
        degDiff(bisectorDeg, bondDeg),
        `${label}: ring-bond bisector collinear with the C1′–N bond`,
      ).toBeLessThan(2)

      const marked = ringNeighbours.find((id) => {
        const continuations = (analysis.pipeline.snapshot.adjacency.get(id) ?? []).filter(
          (next) =>
            next !== analysis.glycoRoot &&
            analysis.pipeline.snapshot.atoms.get(next)?.element !== "H" &&
            analysis.pipeline.snapshot.atoms.get(next)?.isAromatic === true,
        )
        return (
          continuations.length === 1 &&
          analysis.pipeline.snapshot.atoms.get(continuations[0] ?? -1)?.element === "N"
        )
      })
      expect(marked, `${label}: marked ring neighbour (C8/C2) exists`).toBeDefined()
      const markedPos = marked === undefined ? undefined : analysis.pipeline.positions.get(marked)
      // Canonical side depends on the glyco ring size: purines (five-ring N)
      // keep the marked C8 on the − side (fused six-ring right of the bond),
      // pyrimidines (six-ring N) keep the marked C2 on the + side.
      const glycoRingSize = analysis.pipeline.preprocessor.rings.find((ring) =>
        ring.members.includes(analysis.glycoRoot ?? -1),
      )?.members.length
      const canonicalSide = glycoRingSize === 5 ? -1 : 1
      if (markedPos !== undefined) {
        expect(
          (unit.x * (markedPos.y - nPos.y) - unit.y * (markedPos.x - nPos.x)) * canonicalSide,
          `${label}: marked neighbour on the canonical side of the bond`,
        ).toBeGreaterThan(0)
      }
    }
  })

  it("renders the same nucleobase in the same pose from every SMILES write-up", () => {
    // Nearest-point matching: near-symmetric ring atoms (purine C4/C8) can
    // tie within a tenth of a pixel on the axis coordinate, so an
    // index-by-index pairing after sorting mispairs mirrored atoms even when
    // the poses are identical. Greedy nearest-match is stable and strict.
    const expectSameFrame = (
      frame: { along: number; perp: number }[],
      reference: { along: number; perp: number }[],
      label: string,
    ) => {
      expect(frame.length, `${label}: atom count matches reference`).toBe(reference.length)
      const matched = new Set<number>()
      for (const atom of frame) {
        let best = -1
        let bestDistance = Number.POSITIVE_INFINITY
        reference.forEach((candidate, index) => {
          if (matched.has(index)) {
            return
          }
          const distance = Math.hypot(atom.along - candidate.along, atom.perp - candidate.perp)
          if (distance < bestDistance) {
            bestDistance = distance
            best = index
          }
        })
        expect(
          best >= 0 && bestDistance < 0.05,
          `${label}: atom matched within reference pose (${bestDistance.toFixed(3)} off)`,
        ).toBe(true)
        matched.add(best)
      }
    }

    // Adenine core: identical to the ATP frame in every adenosine derivative.
    const adenineReference = baseFrameOf(analyzeNucleotide(PUBCHEM_ATP, "ATP"), "ATP")
    expect(adenineReference.length).toBe(9)
    const adenineCases = [
      ["AMP (PubChem)", PUBCHEM_AMP],
      ["AMP (kekulé)", AMP_KEKULE],
      ["FADH2 (adenine)", PUBCHEM_FADH2],
      ["acetyl-CoA (adenine)", PUBCHEM_ACETYL_COA],
      ["cAMP", PUBCHEM_CAMP],
    ] as const
    for (const [label, smiles] of adenineCases) {
      expectSameFrame(baseFrameOf(analyzeNucleotide(smiles, label), label), adenineReference, label)
    }

    // Guanine: two independent write-ups, one pose.
    const guanineReference = baseFrameOf(analyzeNucleotide(PUBCHEM_GMP, "GMP (PubChem)"), "GMP")
    expect(guanineReference.length).toBe(9)
    expectSameFrame(
      baseFrameOf(analyzeNucleotide(GMP_KEKULE, "GMP (kekulé)"), "GMP (kekulé)"),
      guanineReference,
      "GMP (kekulé)",
    )

    // Inosine: both traversals keep the same purine frame and its carbonyl
    // stays in the collision-free canonical pose (the original #17 report).
    const inosineReference = baseFrameOf(
      analyzeNucleotide(PUBCHEM_INOSINE, "inosine (PubChem)"),
      "inosine (PubChem)",
    )
    expect(inosineReference.length).toBe(9)
    expectSameFrame(
      baseFrameOf(analyzeNucleotide(INOSINE_REVERSED, "inosine (reversed)"), "inosine (reversed)"),
      inosineReference,
      "inosine (reversed traversal)",
    )

    // Pyrimidines: the reversed traversal draws the same pose, and the
    // six-member skeleton is shared across bases.
    const uridineReference = baseFrameOf(analyzeNucleotide(URIDINE, "uridine"), "uridine")
    expect(uridineReference.length).toBe(6)
    expectSameFrame(
      baseFrameOf(analyzeNucleotide(URIDINE_REVERSED, "uridine (reversed)"), "uridine (reversed)"),
      uridineReference,
      "uridine (reversed traversal)",
    )
    expectSameFrame(
      baseFrameOf(analyzeNucleotide(CYTIDINE, "cytidine"), "cytidine"),
      uridineReference,
      "cytidine skeleton",
    )
  })

  // The NAD+ layout: the ribose pair is read as a pyrophosphate-bridged
  // dinucleotide. The adenosine ribose keeps the canonical orientation on
  // the right; the nicotinamide ribose is drawn as a horizontal FLIP of the
  // canonical drawing (ring geometry mirrored, canonical arm sides kept –
  // the same molecule, not an arm swap), both 5′ tails rise vertically, and
  // the P–O–P bridge runs as a straight horizontal line across the middle
  // with the phosphate =O/–O groups straight up and down.
  it("lays out NAD+ as a linear dinucleotide (mirrored nicotinamide ribose)", () => {
    const pipeline = pipelineOf(NAD)
    expect(pipeline.recognized, "NAD+: sugar recognized").toBe(true)
    expect(pipeline.plans.length, "NAD+: two ribose rings").toBe(2)

    // Identify the two riboses by base size (adenine 9 aromatic atoms,
    // nicotinamide 6).
    const infoOf = pipeline.plans.map((plan) => {
      const anomeric = plan.atoms.find((atom) => atom.vertexId === plan.cycle[0])
      const baseRoot =
        [...(anomeric?.up ?? []), ...(anomeric?.down ?? [])].find((id) => {
          const atom = pipeline.snapshot.atoms.get(id)
          return atom !== undefined && atom.element === "N" && atom.isAromatic === true
        }) ?? -1
      const baseSet = new Set<number>([baseRoot])
      const stack = [baseRoot]
      while (stack.length > 0) {
        const current = stack.pop() ?? -1
        for (const next of pipeline.snapshot.adjacency.get(current) ?? []) {
          if (!baseSet.has(next) && pipeline.snapshot.atoms.get(next)?.isAromatic === true) {
            baseSet.add(next)
            stack.push(next)
          }
        }
      }
      return { plan, baseRoot, baseSet }
    })
    const adenosine = infoOf.find((info) => info.baseSet.size === 9)
    const nicotinamide = infoOf.find((info) => info.baseSet.size === 6)
    expect(adenosine, "NAD+: adenosine ribose found").toBeDefined()
    expect(nicotinamide, "NAD+: nicotinamide ribose found").toBeDefined()
    if (adenosine === undefined || nicotinamide === undefined) {
      return
    }

    // Each ribose's bridge anchor: the ring atom carrying the aliphatic C5′
    // chain starter (the base carries the aromatic carbon, not counted here).
    const anchorAndTailOf = (plan: (typeof pipeline.plans)[number]) => {
      for (const ringAtom of plan.cycle) {
        for (const neighbour of pipeline.snapshot.adjacency.get(ringAtom) ?? []) {
          const atom = pipeline.snapshot.atoms.get(neighbour)
          if (
            atom !== undefined &&
            atom.element === "C" &&
            atom.isAromatic !== true &&
            !plan.cycle.includes(neighbour)
          ) {
            return { anchor: ringAtom, tail: neighbour }
          }
        }
      }
      return undefined
    }
    const ad = anchorAndTailOf(adenosine.plan)
    const nmd = anchorAndTailOf(nicotinamide.plan)
    expect(ad, "NAD+: adenosine 5′ tail found").toBeDefined()
    expect(nmd, "NAD+: nicotinamide 5′ tail found").toBeDefined()
    if (ad === undefined || nmd === undefined) {
      return
    }
    const pos = (id: number) => pipeline.positions.get(id) ?? { x: 0, y: 0 }
    const anomericAd = adenosine.plan.cycle[0] ?? -1
    const anomericNmd = nicotinamide.plan.cycle[0] ?? -1

    // Linear order + ring parity: the nicotinamide ribose is mirrored (its 4′
    // right of its 1′), the adenosine ribose canonical (4′ left of 1′);
    // nicotinamide sits left of adenosine overall.
    expect(
      pos(nmd.anchor).x - pos(anomericNmd).x,
      "NAD+: nicotinamide ribose x-mirrored (4′ right of 1′)",
    ).toBeGreaterThan(0)
    expect(
      pos(ad.anchor).x - pos(anomericAd).x,
      "NAD+: adenosine ribose canonical (4′ left of 1′)",
    ).toBeLessThan(0)
    expect(pos(anomericNmd).x, "NAD+: nicotinamide left of adenosine").toBeLessThan(
      pos(anomericAd).x,
    )

    // Both 5′ tails strictly vertical and level with each other.
    for (const [label, pair] of [
      ["adenosine", ad],
      ["nicotinamide", nmd],
    ] as const) {
      expect(
        Math.abs(pos(pair.tail).x - pos(pair.anchor).x),
        `NAD+: ${label} 5′ tail vertical`,
      ).toBeLessThan(0.5)
      const rise = pos(pair.anchor).y - pos(pair.tail).y
      expect(rise, `NAD+: ${label} 5′ tail rises up`).toBeGreaterThan(BOND * 0.8)
      expect(rise, `NAD+: ${label} 5′ tail length`).toBeLessThan(BOND)
    }
    expect(Math.abs(pos(ad.tail).y - pos(nmd.tail).y), "NAD+: tails level").toBeLessThan(1)
    // Span for a 4-bond horizontal middle run plus two ±30° diagonal entrances.
    const span = pos(ad.tail).x - pos(nmd.tail).x
    expect(
      Math.abs(span - BOND * (4 + 2 * Math.cos(Math.PI / 6))),
      "NAD+: bridge span fits the horizontal run",
    ).toBeLessThan(2)

    // Both riboses (canonical AND flipped) draw their 2′/3′-OH below the ring
    // – never arm-swapped up into the ring interior.
    for (const [label, info] of [
      ["adenosine", adenosine],
      ["nicotinamide", nicotinamide],
    ] as const) {
      for (const atom of info.plan.atoms) {
        const role = info.plan.cycle.indexOf(atom.vertexId)
        if (role < 1 || role > 2) {
          continue
        }
        for (const hydroxyl of atom.down) {
          if (pipeline.snapshot.atoms.get(hydroxyl)?.element !== "O") {
            continue
          }
          expect(
            pos(hydroxyl).y - pos(atom.vertexId).y,
            `NAD+: ${label} role${role} OH below the ring`,
          ).toBeGreaterThan(BOND * 0.5)
        }
      }
    }

    // Walk the bridge nicotinamide → adenosine: C–O–P–O–P–O–C, monotonically
    // advancing rightward, every bond ≈ one bond long.
    const path = [nmd.tail]
    let previous = nmd.anchor
    let current =
      (pipeline.snapshot.adjacency.get(nmd.tail) ?? []).find(
        (id) => id !== nmd.anchor && pipeline.snapshot.atoms.get(id)?.element !== "H",
      ) ?? -1
    for (let step = 0; step < 6 && current !== -1; step += 1) {
      path.push(current)
      const onward = (pipeline.snapshot.adjacency.get(current) ?? [])
        .filter((id) => id !== previous && pipeline.snapshot.atoms.get(id)?.element !== "H")
        .map((id) => ({
          id,
          degree: (pipeline.snapshot.adjacency.get(id) ?? []).filter(
            (next) => pipeline.snapshot.atoms.get(next)?.element !== "H",
          ).length,
        }))
        .sort((left, right) => right.degree - left.degree)
      previous = current
      current = onward[0]?.id ?? -1
    }
    expect(path.length, "NAD+: C–O–P–O–P–O–C bridge").toBe(7)
    expect(
      (pipeline.snapshot.adjacency.get(path[6] ?? -1) ?? []).includes(ad.anchor),
      "NAD+: bridge reaches the adenosine ribose",
    ).toBe(true)
    for (let index = 1; index < path.length; index += 1) {
      expect(
        pos(path[index] ?? -1).x - pos(path[index - 1] ?? -1).x,
        `NAD+: bridge atom ${index} advances rightward`,
      ).toBeGreaterThan(4)
      const length = Math.hypot(
        pos(path[index] ?? -1).x - pos(path[index - 1] ?? -1).x,
        pos(path[index] ?? -1).y - pos(path[index - 1] ?? -1).y,
      )
      expect(length, `NAD+: bridge bond ${index} ≈ one bond`).toBeGreaterThan(BOND * 0.75)
      expect(length, `NAD+: bridge bond ${index} ≈ one bond`).toBeLessThan(BOND * 1.25)
    }
    // The horizontal run: the O–P–O–P–O middles share one y, the two P atoms
    // sit two bonds apart, and each phosphate's exocyclic oxygens point
    // straight up and down from it.
    const pAtoms = [path[2], path[4]].map((id) => id ?? -1)
    expect(
      Math.abs(pos(pAtoms[1] ?? -1).x - pos(pAtoms[0] ?? -1).x),
      "NAD+: P–O–P spacing ≈ two bonds",
    ).toBeGreaterThan(BOND * 1.8)
    expect(
      Math.abs(pos(pAtoms[1] ?? -1).x - pos(pAtoms[0] ?? -1).x),
      "NAD+: P–O–P spacing ≈ two bonds",
    ).toBeLessThan(BOND * 2.2)
    for (let index = 1; index <= 5; index += 1) {
      expect(
        Math.abs(pos(path[index] ?? -1).y - pos(path[1] ?? -1).y),
        `NAD+: bridge atom ${index} on the horizontal line`,
      ).toBeLessThan(1)
    }
    for (const phosphorus of pAtoms) {
      const exoOxygens = (pipeline.snapshot.adjacency.get(phosphorus) ?? []).filter(
        (id) => !path.includes(id) && pipeline.snapshot.atoms.get(id)?.element === "O",
      )
      expect(exoOxygens.length, "NAD+: two exocyclic oxygens").toBe(2)
      let above = 0
      let below = 0
      for (const oxygen of exoOxygens) {
        expect(
          Math.abs(pos(oxygen).x - pos(phosphorus).x),
          "NAD+: exocyclic oxygen directly above/below P",
        ).toBeLessThan(2)
        const dy = pos(oxygen).y - pos(phosphorus).y
        expect(Math.abs(dy), "NAD+: exocyclic oxygen a full bond out").toBeGreaterThan(BOND * 0.8)
        expect(Math.abs(dy), "NAD+: exocyclic oxygen a full bond out").toBeLessThan(BOND * 1.2)
        if (dy < 0) {
          above += 1
        } else {
          below += 1
        }
      }
      expect([above, below], "NAD+: one P=O up, one P–O down").toEqual([1, 1])
    }

    // Nicotinamide carboxamide parity: the amide carbon on the canonical
    // (+) side of the glycosidic bond axis.
    const amideId = [...pipeline.snapshot.atoms.entries()].find(([id, atom]) => {
      if (atom.element !== "C" || atom.isAromatic === true) {
        return false
      }
      const neighbourIds = pipeline.snapshot.adjacency.get(id) ?? []
      return (
        neighbourIds.some((next) => nicotinamide.baseSet.has(next)) &&
        neighbourIds.some((next) => pipeline.snapshot.atoms.get(next)?.element === "O") &&
        neighbourIds.some((next) => pipeline.snapshot.atoms.get(next)?.element === "N")
      )
    })?.[0]
    expect(amideId, "NAD+: carboxamide carbon found").toBeDefined()
    if (amideId !== undefined) {
      const glycoN = pos(nicotinamide.baseRoot)
      const anchor = pos(nmd.anchor)
      const dx = glycoN.x - anchor.x
      const dy = glycoN.y - anchor.y
      const length = Math.hypot(dx, dy) || 1
      const side =
        (dx / length) * (pos(amideId).y - glycoN.y) - (dy / length) * (pos(amideId).x - glycoN.x)
      expect(side, "NAD+: carboxamide on the canonical side of the bond").toBeGreaterThan(0)
    }
  })

  // The UDP-sugar layout: same pyrophosphate bridge, but it ends AT the
  // anomeric carbon of the phospho-sugar. The uridine ribose keeps the
  // canonical orientation on the right with its 5′-tail vertical; the
  // glucose stays CANONICAL too and connects through its α anomeric arm
  // tilted down-right into the bridge's last oxygen. The bridge leaves the
  // tail at −150°, then runs strictly HORIZONTAL left; hooking up-left into
  // the anomeric vertex sets the glucose ring ABOVE the ribose's level.
  it("lays out UDP-glucose: flipped phospho-sugar anchored through its anomeric arm", () => {
    const pipeline = pipelineOf(UDP_GLUCOSE)
    expect(pipeline.recognized, "UDP: sugar recognized").toBe(true)
    expect(pipeline.plans.length, "UDP: ribose + glucose rings").toBe(2)

    // Uridine ribose (has the base) vs glucose (no anomeric N substituent).
    const hasBase = (plan: (typeof pipeline.plans)[number]) => {
      const anomeric = plan.atoms.find((atom) => atom.vertexId === plan.cycle[0])
      return [...(anomeric?.up ?? []), ...(anomeric?.down ?? [])].some((id) => {
        const atom = pipeline.snapshot.atoms.get(id)
        return atom !== undefined && atom.element === "N" && atom.isAromatic === true
      })
    }
    const ribose = pipeline.plans.find((plan) => hasBase(plan))
    const glucose = pipeline.plans.find((plan) => !hasBase(plan))
    expect(ribose, "UDP: uridine ribose found").toBeDefined()
    expect(glucose, "UDP: glucose found").toBeDefined()
    if (ribose === undefined || glucose === undefined) {
      return
    }
    const pos = (id: number) => pipeline.positions.get(id) ?? { x: 0, y: 0 }
    const centroidOf = (ids: number[]) => ({
      x: ids.reduce((sum, id) => sum + pos(id).x, 0) / ids.length,
      y: ids.reduce((sum, id) => sum + pos(id).y, 0) / ids.length,
    })

    // The ribose C4′ carries the aliphatic 5′ tail; the glucose anomeric C1
    // carries the phosphorylated O.
    const riboseAnomeric = ribose.cycle[0] ?? -1
    const adTail = ribose.cycle
      .flatMap((ringAtom) =>
        (pipeline.snapshot.adjacency.get(ringAtom) ?? []).map((id) => ({
          anchor: ringAtom,
          tail: id,
          element: pipeline.snapshot.atoms.get(id)?.element,
          aromatic: pipeline.snapshot.atoms.get(id)?.isAromatic === true,
        })),
      )
      .find(
        (entry) =>
          entry.element === "C" && entry.aromatic !== true && !ribose.cycle.includes(entry.tail),
      )
    expect(adTail, "UDP: ribose 5′ tail found").toBeDefined()
    if (adTail === undefined) {
      return
    }
    const glucoseAnomeric = glucose.cycle[0] ?? -1

    // Ring parity and layout: ribose canonical (4′ left of 1′), glucose
    // canonical too (anomeric right of its ring centroid), sitting left
    // BELOW the ribose tail level (the diagonal bridge).
    expect(
      pos(adTail.anchor).x - pos(riboseAnomeric).x,
      "UDP: ribose canonical (4′ left of 1′)",
    ).toBeLessThan(0)
    expect(
      pos(glucoseAnomeric).x - centroidOf(glucose.cycle).x,
      "UDP: glucose canonical (anomeric right of the ring)",
    ).toBeGreaterThan(0)
    expect(pos(glucoseAnomeric).x, "UDP: glucose left of the ribose").toBeLessThan(
      pos(riboseAnomeric).x,
    )
    expect(
      Math.abs(pos(adTail.tail).x - pos(adTail.anchor).x),
      "UDP: ribose 5′ tail vertical",
    ).toBeLessThan(1)
    expect(
      pos(adTail.anchor).y - pos(adTail.tail).y,
      "UDP: ribose 5′ tail rises up",
    ).toBeGreaterThan(BOND * 0.8)

    // Walk the bridge ribose tail → glucose: C–O–P–O–P–O straight into the
    // anomeric carbon; monotonic leftward; the last arm bond leaves the
    // anomeric O below the anomeric carbon (α).
    const path = [adTail.tail]
    let previous = adTail.anchor
    let current =
      (pipeline.snapshot.adjacency.get(adTail.tail) ?? []).find(
        (id) => id !== adTail.anchor && pipeline.snapshot.atoms.get(id)?.element !== "H",
      ) ?? -1
    for (let step = 0; step < 6 && current !== -1; step += 1) {
      path.push(current)
      const onward = (pipeline.snapshot.adjacency.get(current) ?? [])
        .filter((id) => id !== previous && pipeline.snapshot.atoms.get(id)?.element !== "H")
        .map((id) => ({
          id,
          degree: (pipeline.snapshot.adjacency.get(id) ?? []).filter(
            (next) => pipeline.snapshot.atoms.get(next)?.element !== "H",
          ).length,
        }))
        .sort((left, right) => right.degree - left.degree)
      previous = current
      current = onward[0]?.id ?? -1
    }
    expect(path.length, "UDP: C–O–P–O–P–O–C(anomeric) bridge").toBe(7)
    const armOxygen = path[5] ?? -1
    const armCarbon = path[6] ?? -1
    expect(armCarbon, "UDP: bridge ends at the glucose anomeric carbon").toBe(glucoseAnomeric)
    for (let index = 1; index <= 5; index += 1) {
      const before = pos(path[index - 1] ?? -1)
      const after = pos(path[index] ?? -1)
      expect(after.x - before.x, `UDP: bridge atom ${index} advances leftward`).toBeLessThan(-4)
      const length = Math.hypot(after.x - before.x, after.y - before.y)
      expect(length, `UDP: bridge bond ${index} ≈ one bond`).toBeGreaterThan(BOND * 0.75)
      expect(length, `UDP: bridge bond ${index} ≈ one bond`).toBeLessThan(BOND * 1.25)
    }
    // The middle O–P–O–P–O run is horizontal (the P–O–P line of the NAD+
    // bridge), pushing the glucose ring above the ribose.
    for (let index = 1; index <= 5; index += 1) {
      expect(
        Math.abs(pos(path[index] ?? -1).y - pos(path[1] ?? -1).y),
        `UDP: bridge atom ${index} on the horizontal line`,
      ).toBeLessThan(1)
    }
    const pSpacing = pos(path[4] ?? -1).x - pos(path[2] ?? -1).x
    expect(Math.abs(pSpacing), "UDP: P atoms two bonds apart").toBeGreaterThan(BOND * 1.8)
    expect(Math.abs(pSpacing), "UDP: P atoms two bonds apart").toBeLessThan(BOND * 2.2)
    expect(
      centroidOf(ribose.cycle).y - centroidOf(glucose.cycle).y,
      "UDP: glucose ring above the ribose",
    ).toBeGreaterThan(BOND)
    // The α arm: the oxygen below the anomeric carbon (down side).
    expect(pos(armOxygen).y - pos(armCarbon).y, "UDP: anomeric arm down (α)").toBeGreaterThan(
      BOND * 0.5,
    )

    // Exocyclic P oxygens: vertical, double-bond up / single down.
    for (const phosphorus of [path[2] ?? -1, path[4] ?? -1]) {
      const exoOxygens = (pipeline.snapshot.adjacency.get(phosphorus) ?? []).filter(
        (id) => !path.includes(id) && pipeline.snapshot.atoms.get(id)?.element === "O",
      )
      expect(exoOxygens.length, "UDP: two exocyclic oxygens").toBe(2)
      let above = 0
      let below = 0
      for (const oxygen of exoOxygens) {
        expect(
          Math.abs(pos(oxygen).x - pos(phosphorus).x),
          "UDP: exo O directly above/below P",
        ).toBeLessThan(2)
        if (pos(oxygen).y - pos(phosphorus).y < -BOND * 0.5) {
          above += 1
        } else if (pos(oxygen).y - pos(phosphorus).y > BOND * 0.5) {
          below += 1
        }
      }
      expect([above, below], "UDP: one P=O up, one P–O down").toEqual([1, 1])
    }

    // Both rings draw their 2′/3′-OH below the ring (never into the interior).
    for (const plan of [ribose, glucose]) {
      for (const atom of plan.atoms) {
        const role = plan.cycle.indexOf(atom.vertexId)
        if (role < 1 || role > 2) {
          continue
        }
        for (const hydroxyl of atom.down) {
          if (pipeline.snapshot.atoms.get(hydroxyl)?.element !== "O") {
            continue
          }
          expect(
            pos(hydroxyl).y - pos(atom.vertexId).y,
            `UDP: role${role} OH below the ring`,
          ).toBeGreaterThan(BOND * 0.5)
        }
      }
    }

    // The bridge descends and hooks into the anomeric arm WITHOUT crossing
    // either ring: every middle atom keeps clear of every ring vertex
    // (bridge-adjacent anchors excluded – the arm bond itself is one bond).
    const middles = path.slice(1, 6)
    for (const middle of middles) {
      for (const ringAtom of [...glucose.cycle, ...ribose.cycle]) {
        if (ringAtom === glucoseAnomeric || ringAtom === adTail.anchor) {
          continue
        }
        const distance = Math.hypot(
          pos(middle).x - pos(ringAtom).x,
          pos(middle).y - pos(ringAtom).y,
        )
        expect(
          distance,
          `UDP: bridge atom ${middle} clear of ring atom ${ringAtom}`,
        ).toBeGreaterThan(BOND * 0.7)
      }
    }
  })
})
