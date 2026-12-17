// @vitest-environment jsdom

import { beforeAll, describe, expect, it } from "vitest"

import {
  exportDimensions,
  prepareSvgForExport,
  renderStructureForExport,
  STRUCTURE_EXPORT_LONG_EDGE,
} from "@/lib/molecules/render/export-structure"
import { ensureRdkit } from "@/lib/molecules/render/rdkit-engine"

const SVG_NAMESPACE = "http://www.w3.org/2000/svg"

function svgElement(name: string): SVGElement {
  return document.createElementNS(SVG_NAMESPACE, name)
}

beforeAll(async () => {
  await ensureRdkit()
})

describe("exportDimensions", () => {
  it("scales the long edge to 2048 px and preserves aspect ratio", () => {
    expect(exportDimensions(400, 200)).toEqual({ width: 2048, height: 1024 })
    expect(exportDimensions(200, 400)).toEqual({ width: 1024, height: 2048 })
    expect(exportDimensions(100, 1000)).toEqual({ width: 205, height: 2048 })
  })

  it("falls back to a square for invalid natural dimensions", () => {
    expect(exportDimensions(0, Number.NaN)).toEqual({
      width: STRUCTURE_EXPORT_LONG_EDGE,
      height: STRUCTURE_EXPORT_LONG_EDGE,
    })
  })
})

describe("prepareSvgForExport", () => {
  it("removes the white background, adds a title and sets export dimensions", () => {
    const svg = svgElement("svg") as SVGSVGElement
    svg.setAttribute("viewBox", "0 0 100 50")
    svg.setAttribute("width", "100")
    svg.setAttribute("height", "50")

    const background = svgElement("rect")
    background.setAttribute("width", "100")
    background.setAttribute("height", "50")
    background.setAttribute("fill", "#ffffff")
    svg.appendChild(background)

    const bond = svgElement("path")
    bond.setAttribute("d", "M 10 25 L 90 25")
    bond.setAttribute("stroke", "#000000")
    svg.appendChild(bond)

    const prepared = prepareSvgForExport(svg, { title: "Testovací peptid", longEdge: 1024 })

    expect(prepared.width).toBe(1024)
    expect(prepared.height).toBe(512)
    expect(prepared.markup).toContain('width="1024"')
    expect(prepared.markup).toContain('height="512"')
    expect(prepared.markup).toContain('viewBox="0 0 100 50"')
    expect(prepared.markup).toContain("<title>Testovací peptid</title>")
    expect(prepared.markup).not.toContain("<rect")
    expect(prepared.markup).toContain("<path")
    // The source element is cloned, never mutated.
    expect(svg.querySelector("rect")).not.toBeNull()
    expect(svg.getAttribute("width")).toBe("100")
  })
})

describe("renderStructureForExport", () => {
  it("renders a peptide as a standalone transparent SVG at high resolution", async () => {
    const prepared = await renderStructureForExport(
      { smiles: "N[C@@H](C)C(=O)O", theme: "light" },
      { title: "Alanin" },
    )

    expect(prepared.width).toBe(STRUCTURE_EXPORT_LONG_EDGE)
    expect(prepared.height).toBeGreaterThan(0)
    expect(prepared.height).toBeLessThanOrEqual(STRUCTURE_EXPORT_LONG_EDGE)

    const parsed = new DOMParser().parseFromString(prepared.markup, "image/svg+xml")
    expect(parsed.querySelector("parsererror")).toBeNull()
    const svg = parsed.documentElement
    expect(svg.localName).toBe("svg")
    expect(svg.getAttribute("xmlns")).toBe(SVG_NAMESPACE)
    expect(svg.getAttribute("width")).toBe(String(STRUCTURE_EXPORT_LONG_EDGE))
    expect(svg.getAttribute("viewBox")).not.toBeNull()
    expect(svg.querySelector("title")?.textContent).toBe("Alanin")

    for (const rect of Array.from(svg.querySelectorAll("rect"))) {
      const fill = (rect.getAttribute("fill") ?? "").trim().toLowerCase()
      const style = rect.getAttribute("style") ?? ""
      expect(fill === "#fff" || fill === "#ffffff" || fill === "white").toBe(false)
      expect(/fill:\s*#fff(?:fff)?\b/i.test(style)).toBe(false)
    }
  })
})
