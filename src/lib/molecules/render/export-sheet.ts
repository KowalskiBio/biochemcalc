// Print-friendly composition of several exported peptide structures.
//
// `composeStructureSheetSvg` is deliberately pure string/geometry work: it can
// be tested without RDKit and reused by any caller that already has prepared
// SVG markup. The async helpers below render the individual structures through
// the same export pipeline as the single-peptide downloads, then lay them out
// on one white sheet.

import {
  exportFilename,
  rasterizeSvgToPng,
  renderStructureForExport,
  STRUCTURE_EXPORT_LONG_EDGE,
  type StructureExportOptions,
} from "@/lib/molecules/render/export-structure"
import { downloadBlob } from "@/lib/utils"

const SVG_NAMESPACE = "http://www.w3.org/2000/svg"

export const STRUCTURE_SHEET_DEFAULT_COLUMNS = 2
export const STRUCTURE_SHEET_DEFAULT_PADDING = 24
export const STRUCTURE_SHEET_DEFAULT_GUTTER = 16

const MIN_LABEL_FONT_SIZE = 14
const MAX_LABEL_FONT_SIZE = 64
const LABEL_LINE_HEIGHT = 1.5
const LABEL_FONT_FAMILY = "Arial, sans-serif"
const LABEL_FILL = "#111827"

export interface StructureSheetCell {
  markup: string
  width: number
  height: number
  /** Optional visible caption placed above the structure. */
  label?: string
}

export interface StructureSheetOptions {
  /** Number of grid columns. Defaults to 2. */
  columns?: number
  /** Outer whitespace around the whole grid, in SVG user units. */
  padding?: number
  /** Horizontal and vertical gap between neighbouring cells. */
  gutter?: number
  /** Sheet background. Defaults to white for print. */
  background?: string
}

export interface StructureSheet {
  markup: string
  width: number
  height: number
}

export interface StructureSheetDownloadOptions extends StructureSheetOptions {
  /** Visible captions, matched to items by index. */
  labels?: string[]
  /** Base filename without extension. */
  fileName: string
}

function roundLayout(value: number): number {
  return Math.round(value * 1000) / 1000
}

function positiveDimension(value: number): number {
  return Number.isFinite(value) && value > 0 ? roundLayout(value) : 1
}

function nonNegative(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 0 ? roundLayout(value) : fallback
}

function columnCount(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return STRUCTURE_SHEET_DEFAULT_COLUMNS
  }
  return Math.max(1, Math.floor(value))
}

/** Round transform/attribute noise without visibly changing the layout. */
function numberAttribute(value: number): string {
  return String(roundLayout(value))
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
}

function visibleLabel(label: string | undefined): string | null {
  if (label === undefined) return null
  const trimmed = label.trim()
  return trimmed === "" ? null : trimmed
}

function labelFontSize(cellWidth: number, cellHeight: number): number {
  const relative = Math.min(cellWidth, cellHeight) * 0.06
  return Math.round(Math.min(MAX_LABEL_FONT_SIZE, Math.max(MIN_LABEL_FONT_SIZE, relative)))
}

function stripXmlDeclaration(markup: string): string {
  return markup.trim().replace(/^<\?xml\b[^>]*\?>\s*/i, "")
}

/**
 * Compose prepared SVG structures into one print-ready SVG sheet.
 *
 * All grid slots share the largest source width/height. A structure is scaled
 * uniformly into its slot and centred, so differing peptide aspect ratios never
 * stretch. Captions, when supplied, occupy a shared strip above every row.
 */
export function composeStructureSheetSvg(
  cells: StructureSheetCell[],
  options: StructureSheetOptions = {},
): StructureSheet {
  const columns = columnCount(options.columns)
  const padding = nonNegative(options.padding, STRUCTURE_SHEET_DEFAULT_PADDING)
  const gutter = nonNegative(options.gutter, STRUCTURE_SHEET_DEFAULT_GUTTER)
  const background = options.background?.trim() || "#ffffff"

  if (cells.length === 0) {
    const width = roundLayout(padding * 2)
    const height = roundLayout(padding * 2)
    return {
      markup: `<svg xmlns="${SVG_NAMESPACE}" width="${numberAttribute(width)}" height="${numberAttribute(height)}" viewBox="0 0 ${numberAttribute(width)} ${numberAttribute(height)}" role="img" aria-label="Peptide sheet">\n<rect x="0" y="0" width="${numberAttribute(width)}" height="${numberAttribute(height)}" fill="${escapeXml(background)}"/>\n</svg>`,
      width,
      height,
    }
  }

  const sizes = cells.map((cell) => ({
    width: positiveDimension(cell.width),
    height: positiveDimension(cell.height),
  }))
  const cellWidth = Math.max(...sizes.map((size) => size.width))
  const cellHeight = Math.max(...sizes.map((size) => size.height))
  const rows = Math.ceil(cells.length / columns)

  const hasLabels = cells.some((cell) => visibleLabel(cell.label) !== null)
  const fontSize = hasLabels ? labelFontSize(cellWidth, cellHeight) : 0
  const labelHeight = hasLabels ? fontSize * LABEL_LINE_HEIGHT : 0
  const rowHeight = labelHeight + cellHeight

  const width = roundLayout(padding * 2 + columns * cellWidth + (columns - 1) * gutter)
  const height = roundLayout(padding * 2 + rows * rowHeight + (rows - 1) * gutter)
  const backgroundRect = `<rect x="0" y="0" width="${numberAttribute(width)}" height="${numberAttribute(height)}" fill="${escapeXml(background)}"/>`

  const cellMarkup = cells.map((cell, index) => {
    const column = index % columns
    const row = Math.floor(index / columns)
    const cellX = padding + column * (cellWidth + gutter)
    const rowY = padding + row * (rowHeight + gutter)
    const label = visibleLabel(cell.label)

    const parts = [`<g data-sheet-cell="${index}">`]
    if (label !== null) {
      parts.push(
        `<text x="${numberAttribute(cellX + cellWidth / 2)}" y="${numberAttribute(rowY + fontSize)}" text-anchor="middle" font-family="${LABEL_FONT_FAMILY}" font-size="${numberAttribute(fontSize)}" fill="${LABEL_FILL}">${escapeXml(label)}</text>`,
      )
    }

    const source = sizes[index]
    const scale = Math.min(cellWidth / source.width, cellHeight / source.height)
    const drawnWidth = source.width * scale
    const drawnHeight = source.height * scale
    const drawingX = cellX + (cellWidth - drawnWidth) / 2
    const drawingY = rowY + labelHeight + (cellHeight - drawnHeight) / 2
    parts.push(
      `<g data-sheet-structure="${index}" transform="translate(${numberAttribute(drawingX)}, ${numberAttribute(drawingY)}) scale(${numberAttribute(scale)})">${stripXmlDeclaration(cell.markup)}</g>`,
    )
    parts.push("</g>")
    return parts.join("\n")
  })

  return {
    markup: `<svg xmlns="${SVG_NAMESPACE}" width="${numberAttribute(width)}" height="${numberAttribute(height)}" viewBox="0 0 ${numberAttribute(width)} ${numberAttribute(height)}" role="img" aria-label="Peptide sheet">\n${[backgroundRect, ...cellMarkup].join("\n")}\n</svg>`,
    width,
    height,
  }
}

function sheetLayoutOptions(options: StructureSheetDownloadOptions): StructureSheetOptions {
  return {
    columns: options.columns,
    padding: options.padding,
    gutter: options.gutter,
    background: options.background,
  }
}

function cellLabels(labels: string[] | undefined, index: number): string | undefined {
  const label = labels?.[index]
  return label !== undefined && label.trim() !== "" ? label : undefined
}

async function prepareSheet(
  items: StructureExportOptions[],
  options: StructureSheetDownloadOptions,
): Promise<StructureSheet> {
  const cells = await Promise.all(
    items.map(async (item, index) => {
      const label = cellLabels(options.labels, index)
      const prepared = await renderStructureForExport(item, {
        title: item.title ?? label,
        longEdge: item.longEdge,
      })
      return {
        markup: prepared.markup,
        width: prepared.width,
        height: prepared.height,
        label,
      }
    }),
  )
  return composeStructureSheetSvg(cells, sheetLayoutOptions(options))
}

function resolveDownloadOptions(
  items: StructureExportOptions[],
  options: StructureSheetDownloadOptions | undefined,
): StructureSheetDownloadOptions {
  return options ?? { fileName: items[0]?.fileName ?? "peptidy" }
}

/** Render all structures and download them as one white SVG sheet. */
export async function exportStructureSheetAsSvg(
  items: StructureExportOptions[],
  options?: StructureSheetDownloadOptions,
): Promise<void> {
  const resolved = resolveDownloadOptions(items, options)
  const sheet = await prepareSheet(items, resolved)
  const blob = new Blob([sheet.markup], { type: "image/svg+xml;charset=utf-8" })
  downloadBlob(exportFilename(resolved.fileName, "svg"), blob)
}

/**
 * Render all structures and download one PNG whose width is 2048 px. The
 * height follows the sheet aspect ratio, so the printout is never distorted.
 */
export async function exportStructureSheetAsPng(
  items: StructureExportOptions[],
  options?: StructureSheetDownloadOptions,
): Promise<void> {
  const resolved = resolveDownloadOptions(items, options)
  const sheet = await prepareSheet(items, resolved)
  const width = STRUCTURE_EXPORT_LONG_EDGE
  const height = Math.max(1, Math.round((sheet.height * width) / sheet.width))
  const blob = await rasterizeSvgToPng({ markup: sheet.markup, width, height })
  downloadBlob(exportFilename(resolved.fileName, "png"), blob)
}
