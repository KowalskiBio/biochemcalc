import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  graphAutopsyText,
  projectionAutopsyText,
  StructureAutopsy,
} from "@/components/biomolecules/structure-autopsy"
import type { QuizOption } from "@/lib/molecules/quiz/question-generator"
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
