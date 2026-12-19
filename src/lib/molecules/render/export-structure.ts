// High-resolution structure export.
//
// The on-screen renderer already strips RDKit's white background rect. This
// module re-renders the same structure at its natural aspect ratio, then
// serializes it as a standalone SVG or rasterizes that SVG onto a transparent
// canvas. Both formats use a 2048 px long edge by default, so a PNG stays
// sharp in documents and on high-DPI screens while the SVG remains fully
// resolution-independent.

import { ensureRdkit } from "@/lib/molecules/render/rdkit-engine"
import { renderStructure } from "@/lib/molecules/render/render-structure"
import type { PeptideBackboneLayout } from "@/lib/peptides/backbone"
import { downloadBlob, sanitizeFilename } from "@/lib/utils"

const SVG_NAMESPACE = "http://www.w3.org/2000/svg"
export const STRUCTURE_EXPORT_LONG_EDGE = 2048

export interface StructureExportSource {
  smiles: string
  orientationDeg?: number
  monochrome?: boolean
  /** Defaults to light, which is the safest choice for printed material. */
  theme?: "light" | "dark"
  /**
   * Peptide backbone bending, shared with the on-screen pipeline so an
   * exported SVG/PNG matches the question exactly. See
   * `RenderStructureOptions.peptideBackbone`.
   */
  peptideBackbone?: PeptideBackboneLayout
}

export interface StructureExportOptions extends StructureExportSource {
  /** Base filename without extension, e.g. `peptid-MKY`. */
  fileName: string
  /** Accessible title embedded in the SVG. */
  title?: string
  /** Long-edge size in px for both SVG dimensions and PNG rasterization. */
  longEdge?: number
}

export interface PreparedSvgExport {
  markup: string
  width: number
  height: number
}

function positiveNumber(value: string | null): number | null {
  if (value === null) return null
  const parsed = Number.parseFloat(value)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function intrinsicSize(svg: SVGSVGElement): { width: number; height: number } {
  const viewBox = (svg.getAttribute("viewBox") ?? "")
    .trim()
    .split(/[\s,]+/)
    .map(Number)
  if (
    viewBox.length === 4 &&
    Number.isFinite(viewBox[2]) &&
    Number.isFinite(viewBox[3]) &&
    viewBox[2] > 0 &&
    viewBox[3] > 0
  ) {
    return { width: viewBox[2], height: viewBox[3] }
  }
  return {
    width: positiveNumber(svg.getAttribute("width")) ?? 1,
    height: positiveNumber(svg.getAttribute("height")) ?? 1,
  }
}

/** Scale to the requested long edge while preserving the aspect ratio. */
export function exportDimensions(
  naturalWidth: number,
  naturalHeight: number,
  longEdge: number = STRUCTURE_EXPORT_LONG_EDGE,
): { width: number; height: number } {
  const edge =
    Number.isFinite(longEdge) && longEdge > 0
      ? Math.max(1, Math.round(longEdge))
      : STRUCTURE_EXPORT_LONG_EDGE
  const width = Number.isFinite(naturalWidth) && naturalWidth > 0 ? naturalWidth : 1
  const height = Number.isFinite(naturalHeight) && naturalHeight > 0 ? naturalHeight : 1
  const scale = edge / Math.max(width, height)
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

function isWhite(fill: string): boolean {
  const normalized = fill.trim().toLowerCase()
  return (
    normalized === "#fff" ||
    normalized === "#ffffff" ||
    normalized === "white" ||
    normalized === "rgb(255,255,255)" ||
    normalized === "rgb(255, 255, 255)"
  )
}

/**
 * Remove the background RDKit paints by default. `renderStructure` already
 * does this, but the export boundary is the right place to guarantee that a
 * downloaded file is transparent even if the renderer changes.
 */
function stripOpaqueBackground(svg: SVGSVGElement): void {
  for (const rect of Array.from(svg.querySelectorAll("rect"))) {
    const style = rect.getAttribute("style") ?? ""
    const fill = rect.getAttribute("fill") ?? ""
    if (/fill:\s*#fff(?:fff)?\b/i.test(style) || isWhite(fill)) {
      rect.remove()
    }
  }
  const rootStyle = svg.getAttribute("style")
  if (rootStyle !== null) {
    const withoutBackground = rootStyle
      .split(";")
      .filter((declaration) => !/^\s*background(?:-color)?\s*:/i.test(declaration))
      .join(";")
      .trim()
    if (withoutBackground === "") svg.removeAttribute("style")
    else svg.setAttribute("style", withoutBackground)
  }
}

/**
 * Clone a rendered SVG into a standalone, transparent export document. The
 * viewBox keeps the drawing vector-clean; width/height are set to a useful
 * high-resolution size for editors and for the PNG rasterizer.
 */
export function prepareSvgForExport(
  source: SVGSVGElement,
  options: { title?: string; longEdge?: number } = {},
): PreparedSvgExport {
  const svg = source.cloneNode(true) as SVGSVGElement
  const natural = intrinsicSize(svg)
  const { width, height } = exportDimensions(
    natural.width,
    natural.height,
    options.longEdge ?? STRUCTURE_EXPORT_LONG_EDGE,
  )

  stripOpaqueBackground(svg)
  // Let XMLSerializer write the namespace declaration. Keeping the source
  // attribute as well makes jsdom emit a duplicate `xmlns`.
  svg.removeAttribute("xmlns")
  svg.setAttribute("width", String(width))
  svg.setAttribute("height", String(height))
  if (!svg.hasAttribute("viewBox")) {
    svg.setAttribute("viewBox", `0 0 ${natural.width} ${natural.height}`)
  }
  svg.removeAttribute("aria-hidden")
  svg.setAttribute("role", "img")

  for (const child of Array.from(svg.childNodes)) {
    if (child.nodeName.toLowerCase() === "title") svg.removeChild(child)
  }
  if (options.title !== undefined && options.title.trim() !== "") {
    const title = svg.ownerDocument.createElementNS(SVG_NAMESPACE, "title")
    title.textContent = options.title
    svg.insertBefore(title, svg.firstChild)
  }

  return {
    markup: new XMLSerializer().serializeToString(svg),
    width,
    height,
  }
}

/** Render a structure with the same pipeline as the UI, ready for export. */
export async function renderStructureForExport(
  source: StructureExportSource,
  options: { title?: string; longEdge?: number } = {},
): Promise<PreparedSvgExport> {
  await ensureRdkit()
  const rendered = renderStructure(source.smiles, {
    width: 256,
    height: 256,
    natural: true,
    bondLength: 28,
    orientationDeg: source.orientationDeg ?? 0,
    monochrome: source.monochrome ?? false,
    theme: source.theme ?? "light",
    peptideBackbone: source.peptideBackbone,
  })
  if (rendered === null) {
    throw new Error("Structure could not be rendered for export")
  }
  return prepareSvgForExport(rendered.svg, options)
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error("SVG could not be rasterized"))
    image.src = url
  })
}

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) reject(new Error("PNG encoding failed"))
      else resolve(blob)
    }, "image/png")
  })
}

/**
 * Rasterize a prepared SVG onto a transparent canvas. No fill is painted:
 * the canvas starts fully transparent and `clearRect` keeps it that way.
 */
export async function rasterizeSvgToPng(
  prepared: Pick<PreparedSvgExport, "markup" | "width" | "height">,
): Promise<Blob> {
  const svgBlob = new Blob([prepared.markup], { type: "image/svg+xml;charset=utf-8" })
  const url = URL.createObjectURL(svgBlob)
  try {
    const image = await loadImage(url)
    const canvas = document.createElement("canvas")
    canvas.width = prepared.width
    canvas.height = prepared.height
    const context = canvas.getContext("2d")
    if (context === null) {
      throw new Error("Canvas is not available")
    }
    context.clearRect(0, 0, canvas.width, canvas.height)
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    return await canvasToPng(canvas)
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function exportFilename(base: string, extension: "svg" | "png"): string {
  const safe = sanitizeFilename(base).replace(/\.(?:svg|png)$/i, "") || "peptid"
  return `${safe}.${extension}`
}

/** Render and download a transparent, high-resolution SVG. */
export async function exportStructureAsSvg(options: StructureExportOptions): Promise<void> {
  const prepared = await renderStructureForExport(options, options)
  const blob = new Blob([prepared.markup], { type: "image/svg+xml;charset=utf-8" })
  downloadBlob(exportFilename(options.fileName, "svg"), blob)
}

/** Render and download a transparent, high-resolution PNG. */
export async function exportStructureAsPng(options: StructureExportOptions): Promise<void> {
  const prepared = await renderStructureForExport(options, options)
  const blob = await rasterizeSvgToPng(prepared)
  downloadBlob(exportFilename(options.fileName, "png"), blob)
}
