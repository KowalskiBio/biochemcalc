import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  autopsyPairFor,
  autopsyUsesDifferenceColours,
  graphAutopsyText,
  projectionAutopsyText,
  StructureAutopsy,
} from "@/components/biomolecules/structure-autopsy"
import type {
  QuizMolecule,
  QuizOption,
  QuizQuestion,
} from "@/lib/molecules/quiz/question-generator"
import type { ProjectionSpec } from "@/lib/molecules/render/projection"

const GLUCOSE: ProjectionSpec = {
  type: "haworth",
  ringSize: 6,
  substituents: [
    { atom: "C1", group: "OH", side: "up" },
    { atom: "C2", group: "OH", side: "down" },
    { atom: "C3", group: "OH", side: "up" },
    { atom: "C4", group: "OH", side: "down" },
    { atom: "C5", group: "CH₂OH", side: "up" },
  ],
}
const GALACTOSE: ProjectionSpec = {
  ...GLUCOSE,
  substituents: GLUCOSE.substituents.map((substituent) =>
    substituent.atom === "C4" ? { ...substituent, side: "up" as const } : substituent,
  ),
}

function option(projection: ProjectionSpec, moleculeId: string, correct: boolean): QuizOption {
  return {
    key: moleculeId,
    display: "structure",
    moleculeId,
    correct,
    smiles: "CCO",
    projection,
  }
}

const SERINE: QuizMolecule = {
  id: "ser",
  name: "serin",
  smiles: "C(C(C(=O)O)N)O",
}
const GLUTAMINE: QuizMolecule = {
  id: "gln",
  name: "glutamin",
  smiles: "C(CC(=O)N)C(C(=O)O)N",
}

function nameOption(molecule: QuizMolecule, correct: boolean): QuizOption {
  return { key: molecule.id, display: "name", moleculeId: molecule.id, correct }
}

function letterOption(molecule: QuizMolecule, correct: boolean): QuizOption {
  return { key: molecule.id, display: "letter", moleculeId: molecule.id, correct }
}

describe("StructureAutopsy", () => {
  it("renders selected and correct projections with their names and exact Czech explanation", () => {
    const html = renderToStaticMarkup(
      <StructureAutopsy
        selected={option(GLUCOSE, "glucose", false)}
        correct={option(GALACTOSE, "galactose", true)}
        selectedName="β-D-glukóza"
        correctName="β-D-galaktóza"
      />,
    )
    expect(html.indexOf("Vaše odpověď")).toBeLessThan(html.indexOf("Správná odpověď"))
    expect(html).toContain("β-D-glukóza")
    expect(html).toContain("β-D-galaktóza")
    expect(html).toContain("OH na C4 je nahoře, ne dole → β-D-galaktóza, ne β-D-glukóza")
    expect(html).toContain("Společné části jsou šedé, rozdíly červené.")
    expect(html).toContain("text-destructive")
    expect(html).toContain("text-muted-foreground")
  })

  it("renders both projections in one neutral colour when difference colours are off", () => {
    const html = renderToStaticMarkup(
      <StructureAutopsy
        selected={option(GLUCOSE, "glucose", false)}
        correct={option(GALACTOSE, "galactose", true)}
        selectedName="β-D-glukóza"
        correctName="β-D-galaktóza"
        differenceColours={false}
      />,
    )
    expect(html).not.toContain("Společné části jsou šedé, rozdíly červené.")
    expect(html).not.toContain('class="text-destructive"')
    expect(html).not.toContain('class="text-muted-foreground"')
    expect(html).toContain("text-[#16281F]")
  })

  it("defers result-list comparisons until requested", () => {
    const html = renderToStaticMarkup(
      <StructureAutopsy
        selected={option(GLUCOSE, "glucose", false)}
        correct={option(GALACTOSE, "galactose", true)}
        selectedName="β-D-glukóza"
        correctName="β-D-galaktóza"
        defer
      />,
    )
    expect(html).toContain("Porovnat struktury")
    expect(html).not.toContain("<section")
    expect(html).not.toContain("OH na C4")
  })

  it("compares the named molecules when a structure-recognition answer is a name", () => {
    const selected = nameOption(GLUTAMINE, false)
    const correct = nameOption(SERINE, true)
    const question: QuizQuestion = {
      type: "structureToName",
      targetId: SERINE.id,
      prompt: { kind: "structure", text: "", smiles: SERINE.smiles },
      options: [selected, correct],
    }
    const pair = autopsyPairFor(question, selected, correct, [GLUTAMINE, SERINE])
    expect(pair?.selected).toMatchObject({
      display: "structure",
      moleculeId: GLUTAMINE.id,
      smiles: GLUTAMINE.smiles,
    })
    expect(pair?.correct).toMatchObject({
      display: "structure",
      moleculeId: SERINE.id,
      smiles: SERINE.smiles,
    })
    if (pair === null) return
    const html = renderToStaticMarkup(
      <StructureAutopsy
        selected={pair.selected}
        correct={pair.correct}
        selectedName={GLUTAMINE.name}
        correctName={SERINE.name}
      />,
    )
    expect(html).toContain("glutamin")
    expect(html).toContain("serin")
  })

  it("compares the named molecules when a structure-to-abbreviation answer is a letter", () => {
    const selected = letterOption(GLUTAMINE, false)
    const correct = letterOption(SERINE, true)
    const question: QuizQuestion = {
      type: "structureToLetter",
      targetId: SERINE.id,
      prompt: { kind: "structure", text: "", smiles: SERINE.smiles },
      options: [selected, correct],
    }
    const pair = autopsyPairFor(question, selected, correct, [GLUTAMINE, SERINE])
    expect(pair?.selected).toMatchObject({
      display: "structure",
      moleculeId: GLUTAMINE.id,
      smiles: GLUTAMINE.smiles,
    })
    expect(pair?.correct).toMatchObject({
      display: "structure",
      moleculeId: SERINE.id,
      smiles: SERINE.smiles,
    })
  })

  it("uses the structure options directly for abbreviation-to-structure answers", () => {
    const selected: QuizOption = {
      key: GLUTAMINE.id,
      display: "structure",
      moleculeId: GLUTAMINE.id,
      correct: false,
      smiles: GLUTAMINE.smiles,
    }
    const correct: QuizOption = {
      key: SERINE.id,
      display: "structure",
      moleculeId: SERINE.id,
      correct: true,
      smiles: SERINE.smiles,
    }
    const question: QuizQuestion = {
      type: "letterToStructure",
      targetId: SERINE.id,
      prompt: { kind: "letter", text: "S" },
      options: [selected, correct],
    }
    expect(autopsyPairFor(question, selected, correct, [GLUTAMINE, SERINE])).toEqual({
      selected,
      correct,
    })
  })

  it("does not add structure comparison to unrelated text questions", () => {
    const selected = nameOption(GLUTAMINE, false)
    const correct = nameOption(SERINE, true)
    const question: QuizQuestion = {
      type: "nameToLetter",
      targetId: SERINE.id,
      prompt: { kind: "name", text: SERINE.name },
      options: [selected, correct],
    }
    expect(autopsyPairFor(question, selected, correct, [GLUTAMINE, SERINE])).toBeNull()
  })

  it("explains missing and extra projection groups", () => {
    expect(
      projectionAutopsyText(
        [{ kind: "missing", atom: "C2", group: "OH" }],
        "deoxyribóza",
        "ribóza",
      ),
    ).toBe("Ve vaší odpovědi chybí OH na C2 → ribóza, ne deoxyribóza")
    expect(
      projectionAutopsyText([{ kind: "extra", atom: "C2", group: "OH" }], "ribóza", "deoxyribóza"),
    ).toBe("Ve vaší odpovědi je navíc OH na C2 → deoxyribóza, ne ribóza")
  })

  it("uses concise graph-level fallbacks", () => {
    expect(projectionAutopsyText([], "A", "B")).toBe("Struktura se liší → B, ne A")
    expect(graphAutopsyText(null, "A", "B")).toBe("Struktura se liší → B, ne A")
  })
})

describe("autopsyUsesDifferenceColours", () => {
  const question = { targetId: "target" }
  const target = (categorySlug?: string): QuizMolecule => ({
    id: "target",
    name: "Cílová molekula",
    smiles: "C",
    categorySlug,
  })

  it.each([
    ["aminokyseliny", "aminokyseliny"],
    ["specialni-aminokyseliny", "aminokyseliny"],
    ["dusikate-baze", "nukleove-kyseliny"],
    ["monosacharidy", "sacharidy"],
    ["mastne-kyseliny", "lipidy"],
  ])("enables the grey/red palette for %s", (categorySlug, topicSlug) => {
    expect(
      autopsyUsesDifferenceColours(
        question,
        [target(categorySlug)],
        [{ slug: categorySlug, topicSlug }],
      ),
    ).toBe(true)
  })

  it.each([
    ["glykolyza", "metabolismus"],
    ["vitaminy-a-kofaktory", "metabolismus"],
    ["bez-tematu", null],
  ])("uses one neutral colour for %s", (categorySlug, topicSlug) => {
    expect(
      autopsyUsesDifferenceColours(
        question,
        [target(categorySlug)],
        [{ slug: categorySlug, topicSlug }],
      ),
    ).toBe(false)
  })

  it("uses one neutral colour when category metadata is missing", () => {
    expect(autopsyUsesDifferenceColours(question, [target()], [])).toBe(false)
    expect(
      autopsyUsesDifferenceColours(
        question,
        [target("nezarazene")],
        [{ slug: "jine", topicSlug: "lipidy" }],
      ),
    ).toBe(false)
  })
})
