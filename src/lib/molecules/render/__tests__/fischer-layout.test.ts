// @vitest-environment node
// Fischer projection core: recognizer + element builder for open-chain
// aldoses/ketoses. Golden sides come from the textbook Fischer patterns.
import { beforeAll, describe, expect, it } from "vitest"

import {
  ATOM_COLOR_NEUTRAL,
  ATOM_COLOR_OXYGEN,
  ATOM_COLOR_PHOSPHORUS,
} from "@/lib/molecules/render/atom-palette"
import { drawFischer, recognizeOpenChainSugar } from "@/lib/molecules/render/fischer-layout"
import { haworthLayoutOf } from "@/lib/molecules/render/haworth-rdkit"
import { ensureRdkit, parseMol, snapshotFromMol } from "@/lib/molecules/render/rdkit-engine"

beforeAll(async () => {
  await ensureRdkit()
})

const OPEN_GLUCOSE = "C([C@H]([C@H]([C@@H]([C@H](C=O)O)O)O)O)O"
const OPEN_FRUCTOSE = "O=C(CO)[C@@H](O)[C@H](O)[C@H](O)CO"
const D_GLYCERALDEHYDE = "O=C[C@H](O)CO"
const L_GLYCERALDEHYDE = "O=C[C@@H](O)CO"
const OPEN_RIBOSE = "O=C[C@H](O)[C@H](O)[C@H](O)CO"
const CYCLIC_GLUCOSE = "OC[C@H]1O[C@@H](O)[C@H](O)[C@@H](O)[C@@H]1O"
const VALINE = "CC(C)[C@@H](C(=O)O)N"
const PROPANEDIOL = "CC(O)C(O)O"
const MALIC_ACID = "OC(CC(=O)O)C(=O)O"

function recognizeWithSnapshot(smiles: string) {
  const layout = haworthLayoutOf(smiles)
  if (layout === null) {
    throw new Error(`no layout for ${smiles}`)
  }
  return {
    snapshot: layout.snapshot,
    recognition: recognizeOpenChainSugar(layout.snapshot, layout.chirality),
  }
}

function recognize(smiles: string) {
  return recognizeWithSnapshot(smiles).recognition
}

function bondSnapshotOf(smiles: string) {
  const mol = parseMol(smiles)
  if (mol === null) {
    throw new Error(`cannot parse ${smiles}`)
  }
  try {
    return snapshotFromMol(mol).bonds
  } finally {
    mol.delete()
  }
}

describe("recognizeOpenChainSugar", () => {
  it("derives the D-glucose pattern (right, left, right, right)", () => {
    const result = recognize(OPEN_GLUCOSE)
    expect(result).not.toBeNull()
    expect(result?.ketone).toBe(false)
    expect(result?.topLabel).toBe("CHO")
    expect(result?.bottomLabel).toBe("CH2OH")
    expect(result?.centers.map((center) => center.ohSide)).toEqual([
      "right",
      "left",
      "right",
      "right",
    ])
  })

  it("derives the D-fructose ketose pattern (left, right, right)", () => {
    const result = recognize(OPEN_FRUCTOSE)
    expect(result).not.toBeNull()
    expect(result?.ketone).toBe(true)
    expect(result?.topLabel).toBe("CH2OH")
    expect(result?.centers.map((center) => center.ohSide)).toEqual(["left", "right", "right"])
  })

  it("handles single-center trioses (D- and L-glyceraldehyde)", () => {
    expect(recognize(D_GLYCERALDEHYDE)?.centers.map((c) => c.ohSide)).toEqual(["right"])
    expect(recognize(L_GLYCERALDEHYDE)?.centers.map((c) => c.ohSide)).toEqual(["left"])
  })

  it("derives the D-ribose pattern (all right)", () => {
    expect(recognize(OPEN_RIBOSE)?.centers.map((c) => c.ohSide)).toEqual([
      "right",
      "right",
      "right",
    ])
  })

  it("rejects cyclic sugars, non-polyhydroxy chains and branched chains", () => {
    expect(recognize(CYCLIC_GLUCOSE)).toBeNull()
    expect(recognize(VALINE)).toBeNull()
    expect(recognize(PROPANEDIOL)).toBeNull()
    expect(recognize(MALIC_ACID)).toBeNull()
  })
})

describe("sugar phosphate monoesters", () => {
  const F6P_CHARGES = [
    ["neutral", "O=C(CO)[C@@H](O)[C@H](O)[C@H](O)COP(=O)(O)O", 0],
    ["monoanionic", "O=C(CO)[C@@H](O)[C@H](O)[C@H](O)COP(=O)(O)[O-]", -1],
    ["physiological dianion", "O=C(CO)[C@@H](O)[C@H](O)[C@H](O)COP(=O)([O-])[O-]", -2],
  ] as const
  const FBP_NEUTRAL = "O=C(COP(=O)(O)O)[C@@H](O)[C@H](O)[C@H](O)COP(=O)(O)O"
  // ChEBI:17969 (neutral) / ChEBI:58335 (physiological 4-): the canonical
  // D-altro-hept-2-ulose 1,7-bisphosphate SMILES, not a hand-built graph.
  const SBP_NEUTRAL = "O=C(COP(=O)(O)O)[C@@H](O)[C@H](O)[C@H](O)[C@H](O)COP(=O)(O)O"
  const SBP_TETRAANION = "O=C(COP(=O)([O-])[O-])[C@@H](O)[C@H](O)[C@H](O)[C@H](O)COP(=O)([O-])[O-]"

  it("keeps the twice-supplied example an unphosphorylated alditol", () => {
    const result = recognize("OC[C@@H](O)[C@H](O)[C@@H](O)CO")
    expect(result).not.toBeNull()
    expect(result?.ketone).toBe(false)
    expect(result?.topLabel).toBe("CH2OH")
    expect(result?.bottomLabel).toBe("CH2OH")
    expect(result?.centers.map((center) => center.ohSide)).toEqual(["right", "left", "right"])
    expect(result?.centers.every((center) => center.phosphate === undefined)).toBe(true)
  })

  it("recognizes fructose 6-phosphate at neutral, monoanionic and physiological charges", () => {
    for (const [name, smiles, charge] of F6P_CHARGES) {
      const result = recognize(smiles)
      expect(result, name).not.toBeNull()
      expect(result?.ketone, name).toBe(true)
      expect(result?.topLabel, name).toBe("CH2OH")
      expect(result?.bottomLabel, name).toBe("CH2OPO3")
      expect(
        result?.centers.map((center) => center.ohSide),
        name,
      ).toEqual(["left", "right", "right"])
      expect(
        result?.centers.every((center) => center.phosphate === undefined),
        name,
      ).toBe(true)
      expect(result?.slots[result.slots.length - 1], name).toMatchObject({
        kind: "label",
        text: "CH2OPO3",
        phosphate: { charge },
      })
    }
  })

  it("recognizes fructose 1,6-bisphosphate with C1 and C6 terminal phosphates", () => {
    const result = recognize(FBP_NEUTRAL)
    expect(result).not.toBeNull()
    expect(result?.topLabel).toBe("CH2OPO3")
    expect(result?.bottomLabel).toBe("CH2OPO3")
    expect(result?.centers.map((center) => center.ohSide)).toEqual(["left", "right", "right"])
    expect(result?.slots[0]).toMatchObject({
      kind: "label",
      text: "CH2OPO3",
      phosphate: { charge: 0 },
    })
    expect(result?.slots[result.slots.length - 1]).toMatchObject({
      kind: "label",
      text: "CH2OPO3",
      phosphate: { charge: 0 },
    })
  })

  it("reads sedoheptulose 1,7-bisphosphate as the seven-carbon D-altro pattern", () => {
    // Standard D-altro-hept-2-ulose configuration: C3 left, C4/C5/C6 right.
    // This is the externally sourced ChEBI structure, so the assertion checks
    // the chemistry rather than a self-consistent synthetic fixture.
    for (const [name, smiles, charge] of [
      ["neutral", SBP_NEUTRAL, 0],
      ["physiological tetraanion", SBP_TETRAANION, -2],
    ] as const) {
      const result = recognize(smiles)
      expect(result, name).not.toBeNull()
      expect(result?.ketone, name).toBe(true)
      expect(result?.topLabel, name).toBe("CH2OPO3")
      expect(result?.bottomLabel, name).toBe("CH2OPO3")
      expect(
        result?.centers.map((center) => center.ohSide),
        name,
      ).toEqual(["left", "right", "right", "right"])
      // Seven carbons: two terminal CH2OPO3 labels, one carbonyl, four centers.
      expect(result?.slots, name).toHaveLength(7)
      expect(result?.slots[0], name).toMatchObject({
        kind: "label",
        text: "CH2OPO3",
        phosphate: { charge },
      })
      expect(result?.slots[6], name).toMatchObject({
        kind: "label",
        text: "CH2OPO3",
        phosphate: { charge },
      })
    }
  })

  it("permits achiral DHAP but not the unphosphorylated ketotriose", () => {
    for (const [name, smiles, charge] of [
      ["neutral", "O=C(CO)COP(=O)(O)O", 0],
      ["physiological dianion", "O=C(CO)COP(=O)([O-])[O-]", -2],
    ] as const) {
      const result = recognize(smiles)
      expect(result, name).not.toBeNull()
      expect(result?.ketone, name).toBe(true)
      expect(result?.centers, name).toEqual([])
      expect(result?.slots, name).toMatchObject([
        { kind: "label", text: "CH2OH" },
        { kind: "carbonyl" },
        { kind: "label", text: "CH2OPO3", phosphate: { charge } },
      ])
    }
    expect(recognize("O=C(CO)CO")).toBeNull()
  })

  it("recognizes aldose phosphates (GAP and erythrose 4-phosphate)", () => {
    for (const [name, smiles, charge] of [
      ["GAP neutral", "O=C[C@H](O)COP(=O)(O)O", 0],
      ["GAP physiological", "O=C[C@H](O)COP(=O)([O-])[O-]", -2],
    ] as const) {
      const result = recognize(smiles)
      expect(result, name).not.toBeNull()
      expect(result?.ketone, name).toBe(false)
      expect(result?.topLabel, name).toBe("CHO")
      expect(result?.bottomLabel, name).toBe("CH2OPO3")
      expect(
        result?.centers.map((center) => center.ohSide),
        name,
      ).toEqual(["right"])
      expect(result?.slots[result.slots.length - 1], name).toMatchObject({
        kind: "label",
        text: "CH2OPO3",
        phosphate: { charge },
      })
    }

    const e4p = recognize("O=C[C@H](O)[C@H](O)COP(=O)(O)O")
    expect(e4p).not.toBeNull()
    expect(e4p?.topLabel).toBe("CHO")
    expect(e4p?.bottomLabel).toBe("CH2OPO3")
    expect(e4p?.centers.map((center) => center.ohSide)).toEqual(["right", "right"])
  })

  it("accepts an internal C3 phosphate and keeps the center's Fischer side", () => {
    const right = recognize("O=C[C@H](O)[C@H](OP(=O)(O)O)[C@H](O)CO")
    expect(right).not.toBeNull()
    expect(right?.centers.map((center) => center.ohSide)).toEqual(["right", "right", "right"])
    expect(right?.centers[1].phosphate).toEqual({ charge: 0 })

    const left = recognize("O=C[C@H](O)[C@@H](OP(=O)(O)O)[C@H](O)CO")
    expect(left).not.toBeNull()
    expect(left?.centers.map((center) => center.ohSide)).toEqual(["right", "left", "right"])
    expect(left?.centers[1].phosphate).toEqual({ charge: 0 })
  })

  it("fails closed for sugar acids and unsupported phosphorus chemistry", () => {
    const cases: [name: string, smiles: string][] = [
      ["3-phosphoglycerate", "O=C(O)C(O)COP(=O)(O)O"],
      ["glyceric acid", "O=C(O)[C@H](O)CO"],
      ["ribonic acid", "O=C(O)[C@H](O)[C@H](O)[C@H](O)CO"],
      ["phosphate diester", "O=C[C@H](O)COP(=O)(O)OC"],
      ["pyrophosphate", "O=C[C@H](O)COP(=O)(O)OP(=O)(O)O"],
      ["phosphonate (P-C)", "O=C[C@H](O)CP(=O)(O)O"],
      ["phosphoramidate (P-N)", "O=C[C@H](O)COP(=O)(O)N"],
      ["phosphorothioate (P-S)", "O=C[C@H](O)COP(=O)(O)S"],
      ["phosphorylated alditol", "OC[C@H](O)[C@H](O)COP(=O)(O)O"],
      ["non-sugar phosphate", "CCOP(=O)(O)O"],
      ["disconnected phosphate", "O=C[C@H](O)CO.COP(=O)(O)O"],
    ]
    for (const [name, smiles] of cases) {
      expect(recognize(smiles), name).toBeNull()
    }
  })

  it("anchors terminal phosphate labels to the ester bridge oxygen", () => {
    const cases = [F6P_CHARGES[2][1], FBP_NEUTRAL, SBP_NEUTRAL, "O=C[C@H](O)COP(=O)(O)O"]
    for (const smiles of cases) {
      const { snapshot, recognition } = recognizeWithSnapshot(smiles)
      expect(recognition, smiles).not.toBeNull()
      const terminalPhosphates = (recognition?.slots ?? []).filter(
        (slot) => slot.kind === "label" && slot.text === "CH2OPO3",
      )
      expect(terminalPhosphates.length, smiles).toBeGreaterThan(0)
      for (const slot of terminalPhosphates) {
        if (slot.kind !== "label") continue
        expect(slot.carbonAtomIdx, smiles).toBeDefined()
        expect(slot.oxygenAtomIdx, smiles).toBeDefined()
        const carbon = slot.carbonAtomIdx as number
        const oxygen = slot.oxygenAtomIdx as number
        expect(snapshot.atoms.get(oxygen)?.element, smiles).toBe("O")
        expect(snapshot.bondWeightOf(carbon, oxygen), smiles).toBe(1)
        const phosphorus = (snapshot.adjacency.get(oxygen) ?? []).filter(
          (neighbor) => snapshot.atoms.get(neighbor)?.element === "P",
        )
        expect(phosphorus, smiles).toHaveLength(1)
        expect(snapshot.bondWeightOf(oxygen, phosphorus[0]), smiles).toBe(1)
      }
    }
  })

  it("uses the ester bridge oxygen for internal phosphate centers", () => {
    for (const smiles of [
      "O=C[C@H](O)[C@H](OP(=O)(O)O)[C@H](O)CO",
      "O=C[C@H](O)[C@@H](OP(=O)(O)O)[C@H](O)CO",
    ]) {
      const { snapshot, recognition } = recognizeWithSnapshot(smiles)
      expect(recognition, smiles).not.toBeNull()
      const center = recognition?.centers[1]
      expect(center?.phosphate, smiles).toEqual({ charge: 0 })
      expect(center?.ohAtomIdx, smiles).toBeDefined()
      if (center?.ohAtomIdx === undefined) continue
      const oxygen = center.ohAtomIdx
      expect(snapshot.atoms.get(oxygen)?.element, smiles).toBe("O")
      expect(snapshot.bondWeightOf(center.atomIdx, oxygen), smiles).toBe(1)
      const phosphorus = (snapshot.adjacency.get(oxygen) ?? []).filter(
        (neighbor) => snapshot.atoms.get(neighbor)?.element === "P",
      )
      expect(phosphorus, smiles).toHaveLength(1)
      // The ester bridge carries no hydrogen; it is not a plain hydroxyl O.
      const hydrogens = (snapshot.adjacency.get(oxygen) ?? []).filter(
        (neighbor) => snapshot.atoms.get(neighbor)?.element === "H",
      )
      expect(hydrogens, smiles).toHaveLength(0)
    }
  })

  it("keeps carbonyl carbon/oxygen metadata on ketose and aldose slots", () => {
    for (const smiles of [OPEN_FRUCTOSE, FBP_NEUTRAL, SBP_NEUTRAL]) {
      const { snapshot, recognition } = recognizeWithSnapshot(smiles)
      expect(recognition, smiles).not.toBeNull()
      const carbonyl = recognition?.slots.find((slot) => slot.kind === "carbonyl")
      expect(carbonyl, smiles).toBeDefined()
      if (carbonyl?.kind !== "carbonyl") continue
      expect(carbonyl.carbonAtomIdx, smiles).toBeDefined()
      expect(carbonyl.oxygenAtomIdx, smiles).toBeDefined()
      expect(
        snapshot.bondWeightOf(carbonyl.carbonAtomIdx as number, carbonyl.oxygenAtomIdx as number),
        smiles,
      ).toBe(2)
    }

    const { snapshot, recognition } = recognizeWithSnapshot(OPEN_GLUCOSE)
    const top = recognition?.slots[0]
    expect(top?.kind).toBe("label")
    if (top?.kind !== "label") return
    expect(top.text).toBe("CHO")
    expect(top.carbonAtomIdx).toBeDefined()
    expect(top.oxygenAtomIdx).toBeDefined()
    expect(snapshot.bondWeightOf(top.carbonAtomIdx as number, top.oxygenAtomIdx as number)).toBe(2)
  })
})

describe("reduced sugars (alditols)", () => {
  // Reduction (CHO/CH2OH swap) preserves the drawn Fischer pattern of the
  // parent aldose, so every expected pattern below is the parent's – the
  // patterns the aldose tests above already pin down. The CIP codes do shift
  // (the arm priorities flip at C2/C3), which is exactly what the recognizer
  // must absorb.
  const SORBITOL = "C([C@H]([C@H]([C@@H]([C@H](CO)O)O)O)O)O" // reduced OPEN_GLUCOSE
  const D_MANNOSE = "C([C@H]([C@H]([C@@H]([C@@H](C=O)O)O)O)O)O" // C2-epimer of glucose
  const MANNITOL = "C([C@H]([C@H]([C@@H]([C@@H](CO)O)O)O)O)O"
  const RIBITOL = "OC[C@H](O)[C@H](O)[C@H](O)CO" // reduced OPEN_RIBOSE
  const XYLITOL = "OC[C@H](O)[C@@H](O)[C@H](O)CO"
  const ERYTHRITOL = "OC[C@H](O)[C@H](O)CO" // the meso form
  const GLYCEROL = "OCC(O)CO"
  const GLYCOL = "OCCO"
  const ETHER_POLYOL = "COC[C@@H](O)[C@H](O)CO"

  it("keeps the parent aldose pattern: sorbitol reads right, left, right, right", () => {
    const result = recognize(SORBITOL)
    expect(result).not.toBeNull()
    expect(result?.ketone).toBe(false)
    expect(result?.topLabel).toBe("CH2OH")
    expect(result?.bottomLabel).toBe("CH2OH")
    expect(result?.centers.map((center) => center.ohSide)).toEqual([
      "right",
      "left",
      "right",
      "right",
    ])
  })

  it("reads mannitol left, left, right, right like its D-mannose parent", () => {
    // The C2-epimer construction is verified through the sugar path first.
    expect(recognize(D_MANNOSE)?.centers.map((center) => center.ohSide)).toEqual([
      "left",
      "left",
      "right",
      "right",
    ])
    expect(recognize(MANNITOL)?.centers.map((center) => center.ohSide)).toEqual([
      "left",
      "left",
      "right",
      "right",
    ])
  })

  it("draws xylitol right, left, right via the rule-5 pseudoasymmetric middle", () => {
    const result = recognize(XYLITOL)
    expect(result).not.toBeNull()
    expect(result?.centers.map((center) => center.ohSide)).toEqual(["right", "left", "right"])
    // Spine: CH2OH label, three crossings, CH2OH label.
    expect(result?.slots).toHaveLength(5)
    expect(result?.slots[0]).toMatchObject({ kind: "label", text: "CH2OH" })
    expect(result?.slots[4]).toMatchObject({ kind: "label", text: "CH2OH" })
  })

  it("draws ribitol and meso-erythritol with the parent's palindromic pattern", () => {
    expect(recognize(RIBITOL)?.centers.map((center) => center.ohSide)).toEqual([
      "right",
      "right",
      "right",
    ])
    expect(recognize(ERYTHRITOL)?.centers.map((center) => center.ohSide)).toEqual([
      "right",
      "right",
    ])
  })

  it("rejects achiral or non-terminal polyols (glycerol, glycol, ethers)", () => {
    expect(recognize(GLYCEROL)).toBeNull()
    expect(recognize(GLYCOL)).toBeNull()
    expect(recognize(ETHER_POLYOL)).toBeNull()
  })

  it("renders both terminal CH2OH labels with true subscripts", () => {
    const recognition = recognize(XYLITOL)
    if (recognition === null) {
      throw new Error("xylitol not recognized")
    }
    const drawing = drawFischer(recognition)
    const texts = drawing.elements
      .filter((element) => element.kind === "text")
      .map((element) => (element as { text: string }).text)
    expect(texts.some((text) => text.includes("="))).toBe(false)
    expect(
      drawing.elements.filter(
        (element) =>
          element.kind === "text" &&
          (element as { text: string; fontSize?: number }).text === "2" &&
          (element as { fontSize?: number }).fontSize !== undefined,
      ),
    ).toHaveLength(2)
  })

  it("carries atom metadata on alditol centers and terminal labels", () => {
    for (const smiles of [XYLITOL, SORBITOL, "OC[C@@H](O)[C@H](O)[C@@H](O)CO"]) {
      const { snapshot, recognition } = recognizeWithSnapshot(smiles)
      expect(recognition, smiles).not.toBeNull()
      for (const center of recognition?.centers ?? []) {
        expect(center.ohAtomIdx, smiles).toBeDefined()
        if (center.ohAtomIdx === undefined) continue
        expect(snapshot.atoms.get(center.ohAtomIdx)?.element, smiles).toBe("O")
        expect(snapshot.bondWeightOf(center.atomIdx, center.ohAtomIdx), smiles).toBe(1)
      }
      const labels = (recognition?.slots ?? []).filter((slot) => slot.kind === "label")
      expect(labels, smiles).toHaveLength(2)
      for (const label of labels) {
        if (label.kind !== "label") continue
        expect(label.carbonAtomIdx, smiles).toBeDefined()
        expect(label.oxygenAtomIdx, smiles).toBeDefined()
        expect(
          snapshot.bondWeightOf(label.carbonAtomIdx as number, label.oxygenAtomIdx as number),
          smiles,
        ).toBe(1)
      }
    }
  })
})

describe("drawFischer", () => {
  // Aliases to the shared app palette (atom-palette.ts) – never re-hardcode
  // the hexes here, the projection must track the palette by reference.
  const OXYGEN_RED = ATOM_COLOR_OXYGEN
  const NEUTRAL_INK = ATOM_COLOR_NEUTRAL
  /** Layout plumbing shared with production: bond ≈ ARM, ink-to-bond-end gap 3 px. */
  const ARM_APPROX = 28 * 0.8
  const BOND_LABEL_GAP = 3
  /** Left-side (HO) ink keeps its own measured adjacency – further out than the right side. */
  const LEFT_BOND_LABEL_GAP = 7

  interface Glyph {
    text: string
    x: number
    y: number
    anchor?: string
    fill?: string
    fontSize?: number
  }

  function glyphsOf(drawing: ReturnType<typeof drawFischer>): Glyph[] {
    return drawing.elements
      .filter((element) => element.kind === "text")
      .map((element) => element as unknown as Glyph & { kind: "text" })
  }

  it("renders terminal labels as carbon-centered runs with red oxygens and a true subscript", () => {
    const recognition = recognize(OPEN_GLUCOSE)
    if (recognition === null) {
      throw new Error("glucose not recognized")
    }
    const drawing = drawFischer(recognition)
    const glyphs = glyphsOf(drawing)
    const texts = glyphs.map((glyph) => glyph.text)

    // Nothing is spelled with "=" and no whole-word carbon labels anywhere.
    expect(texts.some((text) => text.includes("="))).toBe(false)
    expect(texts).not.toContain("CHO")
    expect(texts).not.toContain("CH2OH")

    // Every oxygen letter takes the atom palette; carbons/hydrogens stay ink.
    for (const glyph of glyphs) {
      const expected = glyph.text === "O" ? OXYGEN_RED : NEUTRAL_INK
      expect(glyph.fill, `glyph ${glyph.text} fill`).toBe(expected)
    }

    // The two terminal carbons (CHO top and CH2OH bottom) share exactly one x,
    // centered on the vertical spine bond (half a letter left of it).
    const spineXs = new Set(
      drawing.elements
        .filter(
          (element): element is Extract<typeof element, { kind: "line" }> =>
            element.kind === "line" && element.x1 === element.x2,
        )
        .map((line) => line.x1),
    )
    expect(spineXs.size).toBe(1)
    const spineX = [...spineXs][0]
    const terminalCs = glyphs.filter((glyph) => glyph.text === "C")
    expect(terminalCs).toHaveLength(2)
    for (const glyph of terminalCs) {
      expect(Math.abs(glyph.x - (spineX - 5))).toBeLessThan(0.01)
    }

    // The "2" is a real subscript: smaller font and dropped below its siblings.
    const twos = glyphs.filter((glyph) => glyph.text === "2")
    expect(twos).toHaveLength(1)
    expect(twos[0].fontSize).toBeLessThan(20)
    const siblingRowGlyphs = glyphs.filter((glyph) => glyph.y === twos[0].y - 7)
    expect(siblingRowGlyphs.length, "CH2OH row carries its siblings").toBeGreaterThanOrEqual(4)

    // Terminal labels hug the chain: top row above every crossing, bottom row below.
    const crossingYs = drawing.elements
      .filter(
        (element): element is Extract<typeof element, { kind: "line" }> =>
          element.kind === "line" && element.y1 === element.y2 && element.x1 < element.x2,
      )
      .map((line) => line.y1)
    expect(crossingYs.length).toBeGreaterThan(0)
    const [topY, bottomY] = [
      Math.min(...terminalCs.map((glyph) => glyph.y)),
      Math.max(...terminalCs.map((glyph) => glyph.y)),
    ]
    for (const y of crossingYs) {
      expect(y).toBeGreaterThan(topY)
      expect(y).toBeLessThan(bottomY)
    }

    // Every hydroxyl pair reads like the rest of the app: "HO" on the LEFT of
    // its bond (H outermost letter), "OH" on the RIGHT (O bond-adjacent).
    let leftPairRows = 0
    let rightPairRows = 0
    const uniqueRowYs = [...new Set(crossingYs)]
    for (const rowY of uniqueRowYs) {
      const row = glyphs.filter((glyph) => Math.abs(glyph.y - rowY) < 0.01)
      const left = row.filter((glyph) => glyph.x < spineX).sort((a, b) => a.x - b.x)
      const right = row.filter((glyph) => glyph.x > spineX).sort((a, b) => a.x - b.x)
      const leftHasHO = left.some((g) => g.text === "H") && left.some((g) => g.text === "O")
      const rightHasHO = right.some((g) => g.text === "H") && right.some((g) => g.text === "O")
      if (leftHasHO) {
        leftPairRows += 1
        expect(left[0].text, "left side reads H-first: HO").toBe("H")
        expect(left[1].text, "left side then O adjacent to the bond").toBe("O")
      }
      if (rightHasHO) {
        rightPairRows += 1
        expect(right[0].text, "right side reads O-first: OH").toBe("O")
        expect(right[1].text, "right side then H").toBe("H")
      }
      // Letter-slot spacing: the two letters of every pair are one full slot
      // apart – identical to what the RDKit skeletal side gives them (no
      // crowding, no overlap).
      for (const pair of [left, right]) {
        for (let index = 0; index + 1 < pair.length; index += 1) {
          const step = pair[index + 1].x - pair[index].x
          expect(step, "one full letter slot between adjacent letters").toBeGreaterThan(12)
          expect(step).toBeLessThan(14)
        }
      }
    }
    expect(leftPairRows, "glucose carries exactly one left-side HO pair").toBe(1)
    expect(rightPairRows, "glucose carries the three right-side OH pairs").toBe(3)

    // Adjacent-to-bond placement like the rest of the app: on the right the
    // O begins 3 px past the bond end; on the left the O's ink ends 7 px from
    // it – letters nearly touch their bond, never float away.
    for (const rowY of uniqueRowYs) {
      const row = glyphs.filter((glyph) => Math.abs(glyph.y - rowY) < 0.01)
      const rightO = row.find((glyph) => glyph.text === "O" && glyph.x > spineX)
      if (rightO !== undefined) {
        expect(
          Math.abs(rightO.x - (spineX + ARM_APPROX + BOND_LABEL_GAP)),
          "right-side O hugs the bond end",
        ).toBeLessThan(0.01)
      }
      const leftO = row.find((glyph) => glyph.text === "O" && glyph.x < spineX)
      if (leftO !== undefined) {
        expect(
          Math.abs(spineX - ARM_APPROX - LEFT_BOND_LABEL_GAP - leftO.x - 10),
          "left-side O keeps its seven pixels of room",
        ).toBeLessThan(0.01)
      }
    }
  })

  it("renders a ketose with a real double-bonded oxygen on the right, never '='", () => {
    const recognition = recognize(OPEN_FRUCTOSE)
    if (recognition === null) {
      throw new Error("fructose not recognized")
    }
    const drawing = drawFischer(recognition)
    const glyphs = glyphsOf(drawing)
    const texts = glyphs.map((glyph) => glyph.text)

    expect(texts.some((text) => text.includes("="))).toBe(false)
    expect(texts).not.toContain("C=O")
    // Both CH2OH terminals decompose: two subscript "2" runs.
    expect(
      glyphs.filter((glyph) => glyph.text === "2" && glyph.fontSize !== undefined),
    ).toHaveLength(2)

    // Exactly one red O strictly to the right of the glycosidic OH side, joined
    // by two short parallel horizontal strokes of equal y-offset.
    const spineXs = new Set(
      drawing.elements
        .filter(
          (element): element is Extract<typeof element, { kind: "line" }> =>
            element.kind === "line" && element.x1 === element.x2,
        )
        .map((line) => line.x1),
    )
    const spineX = [...spineXs][0]
    // The ketone C2 vertex: locate it structurally from its double-bond
    // strokes (short parallel lines starting at the spine, ≈ARM long), then
    // look at the O on their baseline – independent of any letter arithmetic.
    const carbonylStrokes = drawing.elements.filter(
      (element): element is Extract<typeof element, { kind: "line" }> =>
        element.kind === "line" &&
        element.y1 === element.y2 &&
        Math.abs(element.x1 - spineX) < 0.01 &&
        Math.abs(element.x2 - element.x1 - ARM_APPROX) < 2.5,
    )
    const strokeYs = carbonylStrokes.map((line) => line.y1).sort((a, b) => a - b)
    expect(strokeYs, "the ketone double bond is two strokes at y ± 2").toHaveLength(2)
    const carbonylY = (strokeYs[0] + strokeYs[1]) / 2
    expect(Math.abs(strokeYs[1] - strokeYs[0] - 4)).toBeLessThan(0.01)

    const carbonylOxygen = glyphs.filter(
      (glyph) =>
        glyph.text === "O" && Math.abs(glyph.y - carbonylY) < 0.01 && glyph.x > spineX + 15,
    )
    expect(carbonylOxygen.length).toBeGreaterThan(0)
    for (const glyph of carbonylOxygen) {
      expect(glyph.fill).toBe(OXYGEN_RED)
    }

    // C2 is a junction, not a gap: vertical spine bonds run continuously
    // through the ketone slot – the bond arriving from above ends exactly at
    // the vertex's y and the bond leaving below starts exactly there.
    const spineLinks = drawing.elements
      .filter(
        (element): element is Extract<typeof element, { kind: "line" }> =>
          element.kind === "line" &&
          element.x1 === element.x2 &&
          Math.abs(element.x1 - spineX) < 0.01,
      )
      .sort((a, b) => a.y1 - b.y1)
    const arrivesAtVertex = spineLinks.some((line) => Math.abs(line.y2 - carbonylY) < 0.01)
    const leavesVertex = spineLinks.some((line) => Math.abs(line.y1 - carbonylY) < 0.01)
    expect(arrivesAtVertex, "upper bond meets the ketone vertex").toBe(true)
    expect(leavesVertex, "lower bond leaves the ketone vertex").toBe(true)
  })

  it("sizes up with chain length (glucose taller than ribose)", () => {
    const glucoseRecognition = recognize(OPEN_GLUCOSE)
    const riboseRecognition = recognize(OPEN_RIBOSE)
    if (glucoseRecognition === null || riboseRecognition === null) {
      throw new Error("aldoses not recognized")
    }
    const glucose = drawFischer(glucoseRecognition)
    const ribose = drawFischer(riboseRecognition)
    expect(glucose.height).toBeGreaterThan(ribose.height)
    expect(glucose.width).toBeGreaterThan(0)
  })

  it("renders terminal phosphate labels per letter with true subscripts and charge", () => {
    const cases = [
      [
        "neutral",
        "O=C(CO)[C@@H](O)[C@H](O)[C@H](O)COP(=O)(O)O",
        ["C", "H", "O", "P", "O", "H"],
        ["2", "3", "2"],
        [],
      ],
      [
        "monoanionic",
        "O=C(CO)[C@@H](O)[C@H](O)[C@H](O)COP(=O)(O)[O-]",
        ["C", "H", "O", "P", "O", "H"],
        ["2", "3"],
        ["⁻"],
      ],
      [
        "physiological dianion",
        "O=C(CO)[C@@H](O)[C@H](O)[C@H](O)COP(=O)([O-])[O-]",
        ["C", "H", "O", "P", "O"],
        ["2", "3"],
        ["²⁻"],
      ],
    ] as const

    for (const [name, smiles, baseExpected, subscriptExpected, chargeExpected] of cases) {
      const recognition = recognize(smiles)
      if (recognition === null) {
        throw new Error(`${name} F6P not recognized`)
      }
      const glyphs = glyphsOf(drawFischer(recognition))
      const texts = glyphs.map((glyph) => glyph.text)
      expect(texts, name).not.toContain("CH2OPO3")
      expect(texts, name).not.toContain("OPO3")
      expect(
        texts.some((text) => text.includes("=")),
        name,
      ).toBe(false)

      const phosphorus = glyphs.filter((glyph) => glyph.text === "P")
      expect(phosphorus, name).toHaveLength(1)
      expect(phosphorus[0].fill, name).toBe(ATOM_COLOR_PHOSPHORUS)
      const baseline = phosphorus[0].y

      const base = glyphs
        .filter((glyph) => Math.abs(glyph.y - baseline) < 0.01)
        .sort((a, b) => a.x - b.x)
      expect(
        base.map((glyph) => glyph.text),
        name,
      ).toEqual(baseExpected)
      const subscripts = glyphs
        .filter((glyph) => Math.abs(glyph.y - (baseline + 7)) < 0.01)
        .sort((a, b) => a.x - b.x)
      expect(
        subscripts.map((glyph) => glyph.text),
        name,
      ).toEqual(subscriptExpected)
      const superscripts = glyphs
        .filter((glyph) => Math.abs(glyph.y - (baseline - 7)) < 0.01)
        .sort((a, b) => a.x - b.x)
      expect(
        superscripts.map((glyph) => glyph.text),
        name,
      ).toEqual(chargeExpected)

      for (const glyph of [...subscripts, ...superscripts]) {
        expect(glyph.fontSize, `${name} ${glyph.text} is a true script`).toBeLessThan(20)
      }
      // Atom-palette coloring: every O red, P orange, C/H/scripts neutral.
      for (const glyph of glyphs) {
        const expected =
          glyph.text === "O" ? OXYGEN_RED : glyph.text === "P" ? ATOM_COLOR_PHOSPHORUS : NEUTRAL_INK
        expect(glyph.fill, `${name} glyph ${glyph.text}`).toBe(expected)
      }
    }
  })

  it("mirrors internal phosphate units on a left-side center without scrambling scripts", () => {
    const cases = [
      [
        "right-side C3 phosphate",
        "O=C[C@H](O)[C@H](OP(=O)(O)O)[C@H](O)CO",
        "right",
        ["O", "P", "O", "3", "H", "2"],
      ],
      [
        "left-side C3 phosphate",
        "O=C[C@H](O)[C@@H](OP(=O)(O)O)[C@H](O)CO",
        "left",
        ["H", "2", "O", "3", "P", "O"],
      ],
      [
        "left-side physiological C3 phosphate",
        "O=C[C@H](O)[C@@H](OP(=O)([O-])[O-])[C@H](O)CO",
        "left",
        ["²⁻", "O", "3", "P", "O"],
      ],
    ] as const

    for (const [name, smiles, side, expected] of cases) {
      const recognition = recognize(smiles)
      if (recognition === null) {
        throw new Error(`${name} not recognized`)
      }
      const glyphs = glyphsOf(drawFischer(recognition))
      const phosphorus = glyphs.filter((glyph) => glyph.text === "P")
      expect(phosphorus, name).toHaveLength(1)
      expect(phosphorus[0].fill, name).toBe(ATOM_COLOR_PHOSPHORUS)
      const p = phosphorus[0]
      const group = glyphs
        .filter(
          (glyph) =>
            Math.abs(glyph.y - p.y) <= 7.01 &&
            (side === "left" ? glyph.x <= p.x + 13.01 : glyph.x >= p.x - 13.01),
        )
        .sort((a, b) => a.x - b.x)
      expect(
        group.map((glyph) => glyph.text),
        name,
      ).toEqual(expected)
      for (const glyph of group) {
        if (glyph.text === "O") {
          expect(glyph.fill, name).toBe(OXYGEN_RED)
        }
        if (glyph.text === "2" || glyph.text === "3" || glyph.text === "²⁻") {
          expect(glyph.fontSize, `${name} ${glyph.text} is a true script`).toBeLessThan(20)
        }
      }
    }
  })

  it("tags the ester bridge bond and oxygen without misattributing phosphate glyphs", () => {
    const smiles = "O=C[C@H](O)[C@H](OP(=O)(O)O)[C@H](O)CO"
    const recognition = recognize(smiles)
    if (recognition === null) {
      throw new Error("internal phosphate not recognized")
    }
    const bonds = bondSnapshotOf(smiles)
    const center = recognition.centers[1]
    expect(center.phosphate).toEqual({ charge: 0 })
    const bridge = center.ohAtomIdx
    expect(bridge).toBeDefined()
    if (bridge === undefined) return
    const bondIndex = bonds.findIndex(
      (bond) =>
        (bond.beginIdx === center.atomIdx && bond.endIdx === bridge) ||
        (bond.beginIdx === bridge && bond.endIdx === center.atomIdx),
    )
    expect(bondIndex).toBeGreaterThanOrEqual(0)

    const drawing = drawFischer(recognition, bonds)
    const arm = drawing.elements.find(
      (element) =>
        element.kind === "line" &&
        (element.diffKey?.includes(`atom-${center.atomIdx}`) ?? false) &&
        (element.diffKey?.includes(`bond-${bondIndex}`) ?? false),
    )
    expect(arm).toBeDefined()
    const bridgeGlyph = drawing.elements.find(
      (element) =>
        element.kind === "text" && element.text === "O" && element.diffKey === `atom-${bridge}`,
    )
    expect(bridgeGlyph).toBeDefined()
    const phosphorusGlyph = drawing.elements.find(
      (element) => element.kind === "text" && element.text === "P",
    )
    expect(phosphorusGlyph?.diffKey).toBeUndefined()
  })
})
