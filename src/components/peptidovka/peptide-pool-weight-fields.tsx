import { Input } from "@/components/ui/input"
import { RichText } from "@/components/ui/rich-text"
import type { Biomolecule } from "@/lib/biomolecules-api"
import { TRAIT, traitOf } from "@/lib/molecules"
import { cn } from "@/lib/utils"

/** The canonical twenty, in the same order as the built-in molecule library. */
export const STANDARD_AMINO_ACID_SLUGS = [
  "ala",
  "arg",
  "asn",
  "asp",
  "cys",
  "gln",
  "glu",
  "gly",
  "his",
  "ile",
  "leu",
  "lys",
  "met",
  "phe",
  "pro",
  "ser",
  "thr",
  "trp",
  "tyr",
  "val",
] as const

export const PEPTIDE_WEIGHT_MIN = 0
export const PEPTIDE_WEIGHT_MAX = 1
export const DEFAULT_PEPTIDE_WEIGHT = 1

/** New assigned tests select the standard twenty; U/O and custom acids start off. */
export function initialPeptideTestWeightTexts(): Record<string, string> {
  return Object.fromEntries(
    STANDARD_AMINO_ACID_SLUGS.map((slug) => [slug, formatPeptideWeight(DEFAULT_PEPTIDE_WEIGHT)]),
  )
}

/** Canonical two-decimal display; drafts still accept either comma or dot. */
export function formatPeptideWeight(weight: number): string {
  return weight.toFixed(2)
}

/** Decimal parse accepting either Czech comma or dot; blank/garbage is invalid. */
export function parsePeptideWeight(text: string): number | undefined {
  const trimmed = text.trim()
  if (!/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/i.test(trimmed)) {
    return undefined
  }
  const weight = Number(trimmed.replace(",", "."))
  return Number.isFinite(weight) ? weight : undefined
}

export function isPeptideWeightValid(weight: number | undefined): weight is number {
  return (
    weight !== undefined &&
    Number.isFinite(weight) &&
    weight >= PEPTIDE_WEIGHT_MIN &&
    weight <= PEPTIDE_WEIGHT_MAX
  )
}

interface PeptidePoolWeightFieldsProps {
  idPrefix: string
  pool: Biomolecule[]
  weightTexts: Record<string, string>
  defaultWeight: number | ((slug: string) => number)
  onWeightChange: (slug: string, text: string) => void
  /** Show only the one-letter code visually; the full name remains accessible. */
  compact?: boolean
}

/** Shared draft-input grid: zero disables an acid, positive values set its odds. */
export function PeptidePoolWeightFields({
  idPrefix,
  pool,
  weightTexts,
  defaultWeight,
  onWeightChange,
  compact = false,
}: PeptidePoolWeightFieldsProps) {
  return (
    <div className="@container">
      <div
        className={cn(
          "grid grid-cols-1 gap-y-1",
          compact
            ? "gap-x-3 @min-[21rem]:grid-cols-2 @min-[30rem]:grid-cols-4"
            : "gap-x-4 @min-[24rem]:grid-cols-2 @min-[48rem]:grid-cols-4",
        )}
      >
        {pool.map((molecule) => {
          const oneLetter = traitOf(molecule, TRAIT.oneLetter) ?? ""
          const fallbackWeight =
            typeof defaultWeight === "function" ? defaultWeight(molecule.slug) : defaultWeight
          const weightText = weightTexts[molecule.slug] ?? formatPeptideWeight(fallbackWeight)
          const weight = parsePeptideWeight(weightText)
          const weightValid = isPeptideWeightValid(weight)
          const off = weight === 0
          const fullName = molecule.name
          return (
            <div
              key={molecule.id}
              className={cn(
                "flex min-w-0 items-center rounded-[4px] px-1.5 py-1 transition-colors duration-150 hover:bg-muted/50",
                compact ? "gap-2" : "gap-3",
              )}
              title={compact ? fullName : undefined}
            >
              <span
                className={cn(
                  "w-4 shrink-0 text-center font-mono text-xs",
                  compact ? "text-foreground" : "text-muted-foreground",
                  off && "text-muted-foreground",
                )}
                aria-hidden={compact ? true : undefined}
              >
                {oneLetter}
              </span>
              {!compact && (
                <span
                  className={cn("min-w-0 flex-1 truncate text-sm", off && "text-muted-foreground")}
                >
                  <RichText text={fullName} />
                </span>
              )}
              <Input
                id={`${idPrefix}-weight-${molecule.slug}`}
                type="text"
                inputMode="decimal"
                value={weightText}
                onChange={(event) => onWeightChange(molecule.slug, event.target.value)}
                onBlur={() => {
                  // Keep invalid text visible for correction; format valid drafts.
                  if (weightValid) onWeightChange(molecule.slug, formatPeptideWeight(weight))
                }}
                aria-label={fullName}
                aria-invalid={!weightValid}
                autoComplete="off"
                className={cn(
                  "min-w-0 px-2 text-right font-mono tabular-nums",
                  compact ? "ml-auto w-full max-w-[4.5rem]" : "w-full max-w-20",
                )}
              />
            </div>
          )
        })}
      </div>
    </div>
  )
}
