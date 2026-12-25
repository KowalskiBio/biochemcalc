import { useEffect, useRef, useState } from "react"

import { computeDepictionBounds } from "@/components/ui/depiction-bounds"
import { ProjectionView } from "@/components/ui/projection-view"
import type { ProjectionSpec } from "@/lib/molecules/render/projection"
import type { ProjectionHighlight } from "@/lib/molecules/render/projection-diff"
import { renderStructure } from "@/lib/molecules/render/render-structure"
import type { StructureHighlight } from "@/lib/molecules/render/structure-diff"
import { ensureRdkit } from "@/lib/molecules/render/rdkit-engine"
import type { PeptideBackboneLayout } from "@/lib/peptides/backbone"
import { cn } from "@/lib/utils"
import { useThemeStore } from "@/stores/ui-store"

export interface StructureViewProps {
  smiles: string
  /**
   * Parsed projection (Haworth, …). When set, the projection is drawn
   * INSTEAD of the SMILES pipeline below: `smiles` only survives as the
   * accessible-name fallback, and `size`/`theme` don't apply (a projection
   * draws at its natural size and follows `currentColor`). Raw projection
   * strings are parsed upstream with `parseProjection`.
   */
  projection?: ProjectionSpec
  /**
   * Gate saccharide auto-recognition and Haworth projection. Set false to
   * force skeletal rendering and ignore Haworth projections; default true.
   */
  haworth?: boolean
  /**
   * Gate open-chain sugar auto-recognition into a Fischer projection (runs
   * only when no sugar ring is recognized – mutually exclusive by structure).
   * Default true.
   */
  fischer?: boolean
  /** Canvas width in px; also its height unless `height` is supplied. */
  size?: number
  /**
   * Optional fixed canvas height in px for a rectangular depiction. Defaults
   * to `size`, preserving the original square canvas for existing callers.
   * Projections keep their natural viewBox and can be fitted with `className`.
   */
  height?: number
  /**
   * Adaptive sizing for single-molecule contexts (SMILES path only; a
   * projection already draws at its natural size). Default false keeps
   * the fixed `size` × `height` canvas (square by default). When true, the
   * element grows with the molecule's natural
   * bounds (1:1 bonds) up to `maxWidth` × 70%-of-viewport-height, and only
   * beyond the caps does the depiction shrink, uniformly. See
   * `computeDepictionBounds` for the exact semantics.
   */
  grow?: boolean
  /**
   * Width cap for `grow`, in px. Defaults to the parent container's width
   * at draw time (fallback 640 px); pass it explicitly wherever the parent
   * is shrink-to-fit, so its width can't feed back on the grown depiction.
   */
  maxWidth?: number
  /**
   * Rotation of the 2D layout, in degrees. Applied to the coordinates before
   * rendering (see `orientation.ts`), so atom labels always stay upright – a
   * positive angle is counter-clockwise in the y-up mathematical sense, which
   * reads as clockwise on the downward-y SVG screen. Recognised Haworth
   * skeletons stay canonical and ignore it.
   */
  orientationDeg?: number
  /**
   * Mirror the depiction across its vertical axis. This flips the
   * stereochemistry (an enantiomer for chiral molecules), so callers must only
   * enable it for achiral molecules (see `canMirrorStructure`).
   */
  mirror?: boolean
  /** Drawing theme. Defaults to the app theme from `useUiStore`. */
  theme?: "light" | "dark"
  /**
   * Draw the whole structure – bonds and atom labels alike – in the theme's
   * single neutral ink, hiding the colour coding. Mistr quiz prompts use
   * this so the palette can't give away part of the answer. On the
   * projection branch it swaps the label ink instead. Default false.
   */
  monochrome?: boolean
  /** Molecular-autopsy colours: shared structure grey, these atom/bond indices red. */
  difference?: StructureHighlight
  /** Declarative-projection counterpart of `difference`. */
  projectionDifference?: ProjectionHighlight
  /**
   * Educational depiction-only peptide backbone bending: deterministically
   * fold the chain by reflecting C-terminal suffixes about rotatable
   * backbone single bonds (N–Cα, Cα–C=O; never the amide C–N). `amount` 0 or
   * an unset prop keeps the straight legacy drawing; 1 aims for many
   * readable bends. While active the drawing is re-anchored N-left from the
   * final coordinates inside the renderer, so `orientationDeg` does not
   * apply (it can be a stale 0° from before RDKit finished loading).
   * SMILES branch only – projections ignore it.
   */
  peptideBackbone?: PeptideBackboneLayout
  className?: string
  /** Accessible name; falls back to the SMILES string when omitted. */
  title?: string
  /** Reports whether the SMILES parsed and drew – used by the editor form. */
  onValidityChange?: (valid: boolean) => void
}

/**
 * Post-draw adaptive sizing (SMILES path only). Measures the drawn content
 * (falling back to the viewBox under jsdom, where `getBBox` is unavailable)
 * and feeds `computeDepictionBounds`, then writes the result to the svg's own
 * width/height attributes plus the wrapper's style, so the error overlay
 * (`absolute inset-0` on the wrapper) keeps covering the drawing. The width
 * cap is `maxWidth` or the parent container's width at draw time (fallback
 * 640 px); the height cap is 70% of the viewport (fallback 560).
 *
 * `preferViewBox` (Fischer projections) measures the natural size from the
 * padded viewBox instead of the ink bbox: the padding is part of the layout,
 * so sizing the element to the ink box while keeping the padded viewBox
 * would scale the whole projection back down inside its element.
 */
function applyGrowBounds(
  wrapper: HTMLDivElement | null,
  svg: SVGSVGElement,
  size: number,
  maxWidth?: number,
  preferViewBox = false,
): void {
  let vbw = 0
  let vbh = 0
  if (!preferViewBox && typeof svg.getBBox === "function") {
    try {
      const box = svg.getBBox()
      vbw = box.width
      vbh = box.height
    } catch {
      // jsdom: fall through to the viewBox.
    }
  }
  if (!(vbw > 0) || !(vbh > 0)) {
    const viewBox = (svg.getAttribute("viewBox") ?? "").trim().split(/\s+/).map(Number)
    vbw = viewBox[2] ?? 0
    vbh = viewBox[3] ?? 0
  }
  const parentWidth = wrapper?.parentElement?.clientWidth ?? 0
  const capW = maxWidth ?? (parentWidth > 0 ? parentWidth : 640)
  const capH =
    typeof window !== "undefined" && window.innerHeight > 0 ? 0.7 * window.innerHeight : 560
  const { width, height } = computeDepictionBounds({ vbw, vbh, size, capW, capH, grow: true })
  svg.setAttribute("width", String(width))
  svg.setAttribute("height", String(height))
  if (wrapper !== null) {
    wrapper.style.width = `${width}px`
    wrapper.style.height = `${height}px`
  }
}

/**
 * The projection branch of StructureView. Validity is a settled question –
 * a `ProjectionSpec` only exists once `parseProjection` accepted the raw
 * string – so it reports `true` once per spec change, mirroring the SMILES
 * path's `onValidityChange` contract.
 */
function ProjectionStructureView({
  projection,
  orientationDeg,
  mirror,
  className,
  title,
  smiles,
  monochrome,
  projectionDifference,
  onValidityChange,
}: StructureViewProps & { projection: ProjectionSpec }) {
  useEffect(() => {
    onValidityChange?.(true)
    // Same reasoning as the SMILES effect: only the real input re-fires.
  }, [projection])

  return (
    <ProjectionView
      spec={projection}
      orientationDeg={orientationDeg}
      mirror={mirror}
      monochrome={monochrome}
      difference={projectionDifference}
      className={className}
      ariaLabel={title ?? smiles}
    />
  )
}

/**
 * Renders a 2D skeletal depiction of a molecule: its Haworth-style
 * `projection` when one is given, otherwise the SMILES with the RDKit
 * pipeline (`renderStructure`).
 *
 * The wrapper has a transparent background, so the caller decides the surface
 * the depiction sits on; the drawing theme (light/dark) is chosen to stay
 * legible against it.
 */
export function StructureView(props: StructureViewProps) {
  // No hooks here: the two branches are distinct components, so a
  // projection↔SMILES flip reconciles as a plain remount.
  if (props.projection && props.haworth !== false) {
    return <ProjectionStructureView {...props} projection={props.projection} />
  }
  return <SmilesStructureView {...props} />
}

function SmilesStructureView({
  smiles,
  size = 160,
  height,
  orientationDeg = 0,
  mirror = false,
  theme,
  monochrome = false,
  difference,
  peptideBackbone,
  className,
  title,
  onValidityChange,
  grow = false,
  maxWidth,
  haworth = true,
  fischer = true,
}: StructureViewProps) {
  const wrapperRef = useRef<HTMLDivElement | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [ready, setReady] = useState(false)
  const [hasError, setHasError] = useState(false)
  const appTheme = useThemeStore()
  const resolvedTheme = theme ?? appTheme
  const canvasHeight = height ?? size

  useEffect(() => {
    let cancelled = false
    ensureRdkit()
      .then(() => {
        if (!cancelled) {
          setReady(true)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasError(true)
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const svg = svgRef.current
    if (svg === null || !ready) {
      return
    }

    // Clear first, so a failed parse never leaves a stale drawing behind.
    svg.replaceChildren()
    setHasError(false)

    // Re-anchor the element on the fixed canvas before every draw. React only
    // writes the width/height attrs and style when those props change, so
    // without this a grown draw would leave the old dimensions behind.
    const wrapper = wrapperRef.current
    svg.setAttribute("width", String(size))
    svg.setAttribute("height", String(canvasHeight))
    if (wrapper !== null) {
      wrapper.style.width = `${size}px`
      wrapper.style.height = `${canvasHeight}px`
    }

    const rendered = renderStructure(smiles, {
      width: size,
      height: canvasHeight,
      orientationDeg,
      mirror,
      theme: resolvedTheme,
      monochrome,
      bondLength: 28,
      natural: grow,
      haworth,
      fischer,
      difference,
      peptideBackbone,
    })
    if (rendered === null) {
      setHasError(true)
      onValidityChange?.(false)
      return
    }

    svg.setAttribute(
      "viewBox",
      rendered.svg.getAttribute("viewBox") ?? `0 0 ${size} ${canvasHeight}`,
    )
    for (const child of Array.from(rendered.svg.childNodes)) {
      svg.appendChild(document.importNode(child, true))
    }
    onValidityChange?.(true)
    if (grow) {
      // Fully drawn (labels included): adaptive sizing can measure it.
      // Fischer projections fill the square like every other depiction, but
      // their natural measure is the padded viewBox (see applyGrowBounds).
      applyGrowBounds(wrapper, svg, size, maxWidth, rendered.recognized === "fischer")
    }
    // onValidityChange is intentionally not a dependency: its identity can
    // change per parent render, and only real inputs should trigger a redraw.
  }, [
    ready,
    smiles,
    size,
    canvasHeight,
    orientationDeg,
    mirror,
    resolvedTheme,
    monochrome,
    difference,
    peptideBackbone,
    grow,
    maxWidth,
    haworth,
    fischer,
  ])

  return (
    <div
      ref={wrapperRef}
      role="img"
      aria-label={title ?? smiles}
      className={cn("relative inline-block", className)}
      style={{ width: size, height: canvasHeight }}
    >
      <svg ref={svgRef} width={size} height={canvasHeight} aria-hidden="true" />
      {hasError && (
        <div className="absolute inset-0 flex items-center justify-center rounded-md border border-muted-foreground/40 border-dashed">
          <span className="font-mono text-muted-foreground text-xs">?</span>
        </div>
      )}
    </div>
  )
}
