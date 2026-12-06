import { useEffect, useMemo, useState } from "react"

import { RichText } from "@/components/ui/rich-text"
import { StructureView } from "@/components/ui/structure-view"
import { cs } from "@/i18n/cs"
import type { QuizOption } from "@/lib/molecules/quiz/question-generator"
import type { ProjectionChange } from "@/lib/molecules/render/projection-diff"
import { compareProjections } from "@/lib/molecules/render/projection-diff"
import { ensureRdkit } from "@/lib/molecules/render/rdkit-engine"
import {
  compareStructures,
  type StructureDiff,
  type StructureHighlight,
} from "@/lib/molecules/render/structure-diff"
import { stripRichMarkup } from "@/lib/rich-text"

const strings = cs.biomolekuly.quiz.autopsy
const EMPTY_HIGHLIGHT: StructureHighlight = { atoms: new Set<number>(), bonds: new Set<number>() }

function named(template: string, selectedName: string, correctName: string): string {
  return template
    .replace("{selected}", stripRichMarkup(selectedName))
    .replace("{correct}", stripRichMarkup(correctName))
}

/** High-confidence Czech explanation for a declarative projection diff. */
export function projectionAutopsyText(
  changes: ProjectionChange[],
  selectedName: string,
  correctName: string,
): string {
  if (changes.length !== 1) return named(strings.differenceGeneric, selectedName, correctName)
  const change = changes[0]
  if (change.kind === "ring") return named(strings.differenceRing, selectedName, correctName)
  if (change.kind === "missing") {
    return named(strings.differenceMissing, selectedName, correctName)
      .replace("{group}", change.group)
      .replace("{atom}", change.atom)
  }
  if (change.kind === "extra") {
    return named(strings.differenceExtra, selectedName, correctName)
      .replace("{group}", change.group)
      .replace("{atom}", change.atom)
  }
  return named(strings.differenceSide, selectedName, correctName)
    .replace("{group}", change.group)
    .replace("{atom}", change.atom)
    .replace("{correctSide}", change.correctSide === "up" ? strings.sideUp : strings.sideDown)
    .replace("{selectedSide}", change.selectedSide === "up" ? strings.sideUp : strings.sideDown)
}

/** Concise, honest graph-level fallback when no positional projection exists. */
export function graphAutopsyText(
  diff: StructureDiff | null | undefined,
  selectedName: string,
  correctName: string,
): string {
  if (diff === null || diff === undefined) {
    return named(strings.differenceGeneric, selectedName, correctName)
  }
  if (!diff.hasDifference) return named(strings.differenceIdentical, selectedName, correctName)
  if (diff.missingFromSelected > 0 && diff.extraInSelected === 0) {
    return named(strings.differenceMissingGraph, selectedName, correctName)
  }
  if (diff.extraInSelected > 0 && diff.missingFromSelected === 0) {
    return named(strings.differenceExtraGraph, selectedName, correctName)
  }
  if (diff.stereochemistry) return named(strings.differenceStereo, selectedName, correctName)
  return named(strings.differenceGeneric, selectedName, correctName)
}

interface StructureAutopsyProps {
  selected: QuizOption
  correct: QuizOption
  selectedName: string
  correctName: string
  /** Fixed square side for each SMILES depiction; projections use natural size. */
  size?: number
}

/** Side-by-side wrong-answer review with semantic grey/red differences. */
export function StructureAutopsy({
  selected,
  correct,
  selectedName,
  correctName,
  size = 160,
}: StructureAutopsyProps) {
  const projectionMode =
    selected.projection !== undefined &&
    correct.projection !== undefined &&
    selected.haworth !== false &&
    correct.haworth !== false
  const projectionDiff = useMemo(
    () =>
      projectionMode && selected.projection && correct.projection
        ? compareProjections(selected.projection, correct.projection)
        : null,
    [projectionMode, selected.projection, correct.projection],
  )
  const [graphDiff, setGraphDiff] = useState<StructureDiff | null | undefined>(undefined)

  useEffect(() => {
    if (projectionMode) return
    let cancelled = false
    setGraphDiff(undefined)
    ensureRdkit()
      .then(() => {
        if (!cancelled) {
          setGraphDiff(compareStructures(selected.smiles ?? "", correct.smiles ?? ""))
        }
      })
      .catch(() => {
        if (!cancelled) setGraphDiff(null)
      })
    return () => {
      cancelled = true
    }
  }, [projectionMode, selected.smiles, correct.smiles])

  const explanation = projectionDiff
    ? projectionAutopsyText(projectionDiff.changes, selectedName, correctName)
    : graphAutopsyText(graphDiff, selectedName, correctName)

  return (
    <section
      className="space-y-3 rounded-[4px] border bg-card p-3"
      aria-label={`${strings.yourAnswer} / ${strings.correctAnswer}`}
    >
      <div className="grid grid-cols-2 gap-3">
        {[
          {
            option: selected,
            name: selectedName,
            label: strings.yourAnswer,
            border: "border-destructive/50",
            difference: graphDiff?.selected ?? EMPTY_HIGHLIGHT,
            projectionDifference: projectionDiff?.selected,
          },
          {
            option: correct,
            name: correctName,
            label: strings.correctAnswer,
            border: "border-accent/60",
            difference: graphDiff?.correct ?? EMPTY_HIGHLIGHT,
            projectionDifference: projectionDiff?.correct,
          },
        ].map((panel) => (
          <figure
            key={panel.label}
            className={`min-w-0 rounded-[4px] border p-2 text-center ${panel.border}`}
          >
            <figcaption className="mb-2 space-y-0.5">
              <span className="block font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                {panel.label}
              </span>
              <span className="block text-sm font-medium">
                <RichText text={panel.name} />
              </span>
            </figcaption>
            <StructureView
              smiles={panel.option.smiles ?? ""}
              projection={projectionMode ? panel.option.projection : undefined}
              haworth={panel.option.haworth ?? true}
              fischer={panel.option.fischer ?? true}
              orientationDeg={0}
              size={size}
              difference={projectionMode ? undefined : panel.difference}
              projectionDifference={projectionMode ? panel.projectionDifference : undefined}
              title={`${panel.label}: ${stripRichMarkup(panel.name)}`}
              className="mx-auto max-w-full [&>svg]:h-auto [&>svg]:max-w-full"
            />
          </figure>
        ))}
      </div>
      <div aria-live="polite" className="space-y-1 text-center">
        <p className="text-sm font-medium">{explanation}</p>
        <p className="text-xs text-muted-foreground">{strings.legend}</p>
      </div>
    </section>
  )
}
