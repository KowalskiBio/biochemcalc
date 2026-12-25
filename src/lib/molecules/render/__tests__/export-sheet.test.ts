// @vitest-environment jsdom

import { describe, expect, it } from "vitest"

import {
  composeStructureSheetSvg,
  STRUCTURE_SHEET_DEFAULT_COLUMNS,
  STRUCTURE_SHEET_DEFAULT_GUTTER,
  STRUCTURE_SHEET_DEFAULT_PADDING,
  type StructureSheetCell,
} from "@/lib/molecules/render/export-sheet"

const SVG_NAMESPACE = "http://www.w3.org/2000/svg"

function cell(width: number, height: number, label?: string): StructureSheetCell {
  return {
    markup: `<svg xmlns="${SVG_NAMESPACE}" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><path d="M 0 0 L ${width} ${height}"/></svg>`,
    width,
    height,
    label,
  }
}

function parseSheet(markup: string): SVGSVGElement {
  const parsed = new DOMParser().parseFromString(markup, "image/svg+xml")
  expect(parsed.querySelector("parsererror")).toBeNull()
  return parsed.documentElement as unknown as SVGSVGElement
}

function directBackgroundRect(svg: SVGSVGElement): SVGRectElement {
  const rect = Array.from(svg.children).find((child) => child.localName === "rect")
  expect(rect).toBeDefined()
  return rect as SVGRectElement
}

function structureTransform(svg: SVGSVGElement, index: number): string {
  const group = svg.querySelector(`[data-sheet-structure="${index}"]`)
  expect(group).not.toBeNull()
  return group?.getAttribute("transform") ?? ""
}

describe("composeStructureSheetSvg", () => {
  it("lays cells out in a default two-column grid with uniform cell size", () => {
    const sheet = composeStructureSheetSvg([cell(100, 50), cell(200, 100), cell(120, 80)], {
      padding: 10,
      gutter: 20,
    })

    // 2 columns × 200 px + one 20 px gutter + 2 × 10 px padding.
    expect(sheet.width).toBe(440)
    // 2 rows × 100 px + one 20 px gutter + 2 × 10 px padding.
    expect(sheet.height).toBe(240)

    const svg = parseSheet(sheet.markup)
    expect(svg.getAttribute("width")).toBe("440")
    expect(svg.getAttribute("height")).toBe("240")
    expect(svg.getAttribute("viewBox")).toBe("0 0 440 240")
    expect(svg.querySelectorAll("[data-sheet-cell]")).toHaveLength(3)
    for (const group of Array.from(svg.querySelectorAll("[data-sheet-structure]"))) {
      expect(group.firstElementChild?.localName).toBe("svg")
    }

    // The third cell wraps to column 0 of row 1.
    expect(structureTransform(svg, 2)).toBe("translate(35, 130) scale(1.25)")
  })

  it("honours an explicit column count", () => {
    const sheet = composeStructureSheetSvg(
      [cell(80, 40), cell(80, 30), cell(80, 20), cell(80, 10)],
      { columns: 3, padding: 5, gutter: 10 },
    )

    expect(sheet.width).toBe(270)
    expect(sheet.height).toBe(100)
    const svg = parseSheet(sheet.markup)
    expect(structureTransform(svg, 2)).toBe("translate(185, 15) scale(1)")
    expect(structureTransform(svg, 3)).toBe("translate(5, 70) scale(1)")
  })

  it("uses a white background by default and accepts a custom one", () => {
    const white = composeStructureSheetSvg([cell(100, 50)], {
      columns: 1,
      padding: 8,
    })
    const whiteSvg = parseSheet(white.markup)
    const whiteRect = directBackgroundRect(whiteSvg)
    expect(whiteRect.getAttribute("fill")).toBe("#ffffff")
    expect(whiteRect.getAttribute("width")).toBe("116")
    expect(whiteRect.getAttribute("height")).toBe("66")

    const tinted = composeStructureSheetSvg([cell(100, 50)], {
      columns: 1,
      padding: 8,
      background: "#fafafa",
    })
    expect(directBackgroundRect(parseSheet(tinted.markup)).getAttribute("fill")).toBe("#fafafa")
  })

  it("places captions above every cell and reserves a shared label strip", () => {
    const sheet = composeStructureSheetSvg(
      [cell(100, 50, "Peptid 1"), cell(200, 100, "Peptid 2")],
      { padding: 10, gutter: 20 },
    )

    // The minimum cell dimension is 100 px, so the 14 px minimum label size
    // wins and the shared label strip is 14 × 1.5 = 21 px.
    expect(sheet.width).toBe(440)
    expect(sheet.height).toBe(141)

    const svg = parseSheet(sheet.markup)
    const labels = Array.from(svg.querySelectorAll("text"))
    expect(labels.map((label) => label.textContent)).toEqual(["Peptid 1", "Peptid 2"])
    expect(labels.map((label) => label.getAttribute("font-size"))).toEqual(["14", "14"])
    expect(labels.map((label) => label.getAttribute("y"))).toEqual(["24", "24"])
    expect(structureTransform(svg, 0)).toBe("translate(10, 31) scale(2)")
  })

  it("centres each scaled structure without distorting its aspect ratio", () => {
    const sheet = composeStructureSheetSvg([cell(100, 50), cell(50, 100)], {
      padding: 0,
      gutter: 0,
    })

    expect(sheet.width).toBe(200)
    expect(sheet.height).toBe(100)

    const svg = parseSheet(sheet.markup)
    expect(structureTransform(svg, 0)).toBe("translate(0, 25) scale(1)")
    expect(structureTransform(svg, 1)).toBe("translate(125, 0) scale(1)")
  })

  it("escapes caption text as XML while preserving the visible label", () => {
    const sheet = composeStructureSheetSvg([cell(100, 50, "A & B <beta>")], {
      columns: 1,
    })

    expect(sheet.markup).toContain("A &amp; B &lt;beta&gt;")
    const svg = parseSheet(sheet.markup)
    expect(svg.querySelector("text")?.textContent).toBe("A & B <beta>")
  })

  it("keeps default layout constants available for callers and tests", () => {
    expect(STRUCTURE_SHEET_DEFAULT_COLUMNS).toBe(2)
    expect(STRUCTURE_SHEET_DEFAULT_PADDING).toBeGreaterThan(0)
    expect(STRUCTURE_SHEET_DEFAULT_GUTTER).toBeGreaterThanOrEqual(0)
  })

  it("returns a minimal white sheet for an empty cell list", () => {
    const sheet = composeStructureSheetSvg([], { padding: 12 })
    expect(sheet.width).toBe(24)
    expect(sheet.height).toBe(24)
    expect(directBackgroundRect(parseSheet(sheet.markup)).getAttribute("fill")).toBe("#ffffff")
  })
})
