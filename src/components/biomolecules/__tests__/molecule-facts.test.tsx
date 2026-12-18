import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { MoleculeFacts } from "@/components/biomolecules/molecule-facts"

describe("MoleculeFacts", () => {
  it("renders every fact as its own bullet with rich text intact", () => {
    const html = renderToStaticMarkup(
      <MoleculeFacts facts={["První poznámka", "Druhá s H_{2}O", "Třetí s NAD^{+}"]} />,
    )
    expect(html.match(/<li>/g)).toHaveLength(3)
    expect(html).toContain("První poznámka")
    expect(html).toContain("Druhá s H<sub>2</sub>O")
    expect(html).toContain("Třetí s NAD<sup>+</sup>")
  })

  it("renders one fact without inventing more and nothing for an empty list", () => {
    expect(renderToStaticMarkup(<MoleculeFacts facts={["Jediná"]} />).match(/<li>/g)).toHaveLength(
      1,
    )
    expect(renderToStaticMarkup(<MoleculeFacts facts={[]} />)).toBe("")
  })
})
