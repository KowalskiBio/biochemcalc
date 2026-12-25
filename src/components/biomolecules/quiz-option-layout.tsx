import { type ReactNode, useEffect, useRef, useState } from "react"

import { StructureView } from "@/components/ui/structure-view"
import type { QuizOption } from "@/lib/molecules/quiz"

const OPTION_CANVAS_HEIGHT = 276

export const STRUCTURE_OPTION_BUTTON_CLASS = "min-h-[308px] p-3 sm:p-4"

/** Text answers keep their compact grid; structures get room for a readable drawing. */
export function QuizOptionGrid({
  structures,
  children,
}: {
  structures: boolean
  children: ReactNode
}) {
  return (
    <div
      className={
        structures
          ? "grid grid-cols-1 gap-3 lg:grid-cols-[repeat(2,minmax(0,1fr))] lg:gap-4"
          : "grid grid-cols-1 gap-3 sm:grid-cols-2"
      }
    >
      {children}
    </div>
  )
}

/**
 * Option artwork drawn for its actual available rectangle. Wide structures
 * use the card's full inner width; tall ones use the shared vertical canvas.
 * Re-drawing on resize keeps atom labels legible and avoids distorting either.
 */
export function StructureOption({
  option,
  monochrome = false,
}: {
  option: QuizOption
  monochrome?: boolean
}) {
  const canvasRef = useRef<HTMLDivElement | null>(null)
  const [canvasWidth, setCanvasWidth] = useState(0)

  useEffect(() => {
    const canvas = canvasRef.current
    if (canvas === null) return
    const updateWidth = () => setCanvasWidth(canvas.clientWidth)
    updateWidth()

    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", updateWidth)
      return () => window.removeEventListener("resize", updateWidth)
    }
    const observer = new ResizeObserver(updateWidth)
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [])

  return (
    <div ref={canvasRef} aria-hidden="true" className="h-[276px] w-full min-w-0">
      {canvasWidth > 0 && (
        <StructureView
          smiles={option.smiles ?? ""}
          projection={option.projection}
          haworth={option.haworth ?? true}
          fischer={option.fischer ?? true}
          orientationDeg={option.orientationDeg}
          size={canvasWidth}
          height={OPTION_CANVAS_HEIGHT}
          monochrome={monochrome}
          className="!h-full !w-full leading-none [&>svg]:block [&>svg]:h-full [&>svg]:w-full"
        />
      )}
    </div>
  )
}
