import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { inStatisticsRange } from "@/pages/biomolecules-statistics-page"
import { StatisticsQuestionText } from "@/pages/statistics-page"

describe("inStatisticsRange", () => {
  const now = Date.parse("2026-12-07T12:00:00Z")

  it("includes submissions inside the selected period and excludes older ones", () => {
    expect(inStatisticsRange("2026-12-01T12:00:00Z", "30", now)).toBe(true)
    expect(inStatisticsRange("2026-10-01T12:00:00Z", "30", now)).toBe(false)
  })

  it("keeps drafts only in the all-time view", () => {
    expect(inStatisticsRange(null, "all", now)).toBe(true)
    expect(inStatisticsRange(null, "90", now)).toBe(false)
    expect(inStatisticsRange("not-a-date", "90", now)).toBe(false)
    expect(inStatisticsRange("not-a-date", "all", now)).toBe(false)
  })
})

describe("StatisticsQuestionText", () => {
  it("renders authored chemical notation instead of raw underscores", () => {
    const html = renderToStaticMarkup(
      <StatisticsQuestionText
        text="Vypočítejte hmotnost jedné molekuly glycinu (CH_2(NH_2)COOH). [m]"
        constants={{}}
      />,
    )

    expect(html).toContain("CH<sub>2</sub>")
    expect(html).toContain("NH<sub>2</sub>")
    expect(html).not.toContain("CH_2")
    expect(html).not.toContain("[m]")
  })

  it("renders fixed placeholders and superscripts while keeping variable placeholders", () => {
    const html = renderToStaticMarkup(
      <StatisticsQuestionText
        text="Disociační konstanta K_b = [[Kb=4*10^-7]], pH roztoku má hodnotu [[pH]]. [c][alpha]"
        constants={{}}
      />,
    )

    expect(html).toContain("K<sub>b</sub>")
    expect(html).toContain("4×10<sup>−7</sup>")
    expect(html).toContain("[[pH]]")
    expect(html).not.toContain("[c]")
    expect(html).not.toContain("[alpha]")
  })

  it("renders units with products and superscripts", () => {
    const html = renderToStaticMarkup(
      <StatisticsQuestionText
        text="Připravte roztok o koncentraci [[ws]] mg.ml^-1."
        constants={{}}
      />,
    )

    expect(html).toContain("mg×ml<sup>−1</sup>")
    expect(html).not.toContain("mg.ml^-1")
  })
})
