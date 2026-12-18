import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  activityGroupRows,
  activityUserRows,
  formatDuration,
  inStatisticsRange,
  peptidovkaGroupRows,
  peptidovkaUserRows,
} from "@/pages/biomolecules-statistics-page"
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

describe("free-practice activity rows", () => {
  it("keeps quiz sessions and sorts weakest success first", () => {
    const rows = activityUserRows([
      { userId: "u1", username: "anna", sessions: 3, answered: 10, correct: 9 },
      { userId: "u2", username: "boris", sessions: 1, answered: 10, correct: 4 },
    ])

    expect(rows.map((row) => row.label)).toEqual(["boris", "anna"])
    expect(rows[1]).toMatchObject({ sessions: 3, answered: 10, correct: 9 })
  })

  it("maps category/topic scope keys to teacher-facing labels", () => {
    const rows = activityGroupRows(
      [{ key: "aminokyseliny", sessions: 2, answered: 8, correct: 6 }],
      () => "Aminokyseliny",
    )

    expect(rows[0]).toMatchObject({
      key: "aminokyseliny",
      label: "Aminokyseliny",
      sessions: 2,
    })
  })

  it("does not invent an attempt count or success rate for Peptidovka", () => {
    const rows = peptidovkaUserRows([
      { userId: "u1", username: "anna", sessions: 1, solved: 4, totalSeconds: 40 },
      { userId: "u2", username: "boris", sessions: 2, solved: 9, totalSeconds: 90 },
    ])

    expect(rows.map((row) => row.label)).toEqual(["boris", "anna"])
    expect(rows[0]).toEqual({
      key: "u2",
      label: "boris",
      sessions: 2,
      solved: 9,
      totalSeconds: 90,
    })
    expect(rows[0]).not.toHaveProperty("answered")
    expect(rows[0]).not.toHaveProperty("correct")
  })

  it("sorts Peptidovka modes by solved rounds, then faster time", () => {
    const rows = peptidovkaGroupRows(
      [
        { key: "mistr", sessions: 1, solved: 7, totalSeconds: 80 },
        { key: "ucen", sessions: 1, solved: 7, totalSeconds: 50 },
      ],
      (key) => key,
    )

    expect(rows.map((row) => row.key)).toEqual(["ucen", "mistr"])
  })
})

describe("formatDuration", () => {
  it("formats seconds, minutes, and hours", () => {
    expect(formatDuration(9)).toBe("9 s")
    expect(formatDuration(61)).toBe("1 min 1 s")
    expect(formatDuration(3661)).toBe("1 h 1 min")
    expect(formatDuration(-5)).toBe("0 s")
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
