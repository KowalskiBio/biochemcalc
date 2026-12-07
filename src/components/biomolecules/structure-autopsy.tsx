import { useEffect, useMemo, useState } from "react"

import { Button } from "@/components/ui/button"
import { RichText } from "@/components/ui/rich-text"
import { StructureView } from "@/components/ui/structure-view"
import { cs } from "@/i18n/cs"
import type { BiomoleculeCategoryInfo } from "@/lib/biomolecules-api"
import type {
  QuizMolecule,
  QuizOption,
  QuizQuestion,
} from "@/lib/molecules/quiz/question-generator"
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
const comparisonCache = new Map<string, Promise<StructureDiff | null>>()

/** Topics whose structural differences are taught with the grey/red palette. */
const DIFFERENCE_COLOUR_TOPICS: ReadonlySet<string> = new Set([
  "aminokyseliny",
  "nukleove-kyseliny",
  "sacharidy",
  "lipidy",
])

/** One cached comparison per option pair; failed RDKit initialization may retry. */
function comparisonFor(
  selectedSmiles: string,
  correctSmiles: string,
): Promise<StructureDiff | null> {
  const key = `${selectedSmiles}\u0000${correctSmiles}`
  const cached = comparisonCache.get(key)
  if (cached !== undefined) return cached
  const comparison = ensureRdkit()
    .then(() => compareStructures(selectedSmiles, correctSmiles))
    .catch(() => {
      comparisonCache.delete(key)
      return null
    })
  comparisonCache.set(key, comparison)
  return comparison
}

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
  /** Result lists: mount the comparison only after the student asks for it. */
  defer?: boolean
  /** Grey/red difference colours; false renders both structures in one neutral ink. */
  differenceColours?: boolean
}

/** Rebuild a text answer as the structure of the molecule it names. */
function structureOptionForMolecule(
  option: QuizOption,
  molecules: readonly QuizMolecule[],
): QuizOption | null {
  const molecule = molecules.find((candidate) => candidate.id === option.moleculeId)
  if (molecule === undefined) return null
  return {
    ...option,
    display: "structure",
    smiles: molecule.smiles,
    orientationDeg: 0,
    projection: molecule.projection,
    haworth: molecule.haworth,
    fischer: molecule.fischer,
  }
}

/**
 * Resolve the two structures behind a wrong answer. Structure answers already
 * carry their depiction; name/abbreviation answers need it looked up from the
 * quiz pool. Only structure-recognition questions opt into the latter so
 * letter-to-name and characteristic questions keep their existing feedback.
 */
export function autopsyPairFor(
  question: Pick<QuizQuestion, "type">,
  selected: QuizOption | undefined,
  correct: QuizOption | undefined,
  molecules: readonly QuizMolecule[],
): { selected: QuizOption; correct: QuizOption } | null {
  if (selected === undefined || correct === undefined) return null
  if (selected.display === "structure" && correct.display === "structure") {
    return { selected, correct }
  }
  if (question.type !== "structureToName" && question.type !== "structureToLetter") {
    return null
  }
  const selectedStructure = structureOptionForMolecule(selected, molecules)
  const correctStructure = structureOptionForMolecule(correct, molecules)
  if (selectedStructure === null || correctStructure === null) return null
  return { selected: selectedStructure, correct: correctStructure }
}

/**
 * Whether this question's category belongs to a topic that uses the grey/red
 * difference palette. Other categories keep the comparison, but render both
 * structures in one neutral colour.
 */
export function autopsyUsesDifferenceColours(
  question: Pick<QuizQuestion, "targetId">,
  molecules: readonly QuizMolecule[],
  categories: readonly Pick<BiomoleculeCategoryInfo, "slug" | "topicSlug">[],
): boolean {
  const categorySlug = molecules.find((molecule) => molecule.id === question.targetId)?.categorySlug
  if (categorySlug === undefined) return false
  const topicSlug = categories.find((category) => category.slug === categorySlug)?.topicSlug
  return topicSlug != null && DIFFERENCE_COLOUR_TOPICS.has(topicSlug)
}

/** Side-by-side wrong-answer review with semantic grey/red differences. */
export function StructureAutopsy({
  selected,
  correct,
  selectedName,
  correctName,
  size = 160,
  defer = false,
  differenceColours = true,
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
  const [expanded, setExpanded] = useState(false)

  useEffect(() => {
    if (projectionMode || (defer && !expanded)) return
    let cancelled = false
    setGraphDiff(undefined)
    comparisonFor(selected.smiles ?? "", correct.smiles ?? "").then((diff) => {
      if (!cancelled) setGraphDiff(diff)
    })
    return () => {
      cancelled = true
    }
  }, [projectionMode, defer, expanded, selected.smiles, correct.smiles])

  if (defer && !expanded) {
    return (
      <Button variant="outline" className="w-full" onClick={() => setExpanded(true)}>
        {strings.compareStructures}
      </Button>
    )
  }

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
            difference: differenceColours ? (graphDiff?.selected ?? EMPTY_HIGHLIGHT) : undefined,
            projectionDifference: differenceColours ? projectionDiff?.selected : undefined,
          },
          {
            option: correct,
            name: correctName,
            label: strings.correctAnswer,
            border: "border-accent/60",
            difference: differenceColours ? (graphDiff?.correct ?? EMPTY_HIGHLIGHT) : undefined,
            projectionDifference: differenceColours ? projectionDiff?.correct : undefined,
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
              monochrome={!differenceColours}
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
        {differenceColours && <p className="text-xs text-muted-foreground">{strings.legend}</p>}
      </div>
    </section>
  )
}
