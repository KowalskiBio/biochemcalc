import { useCallback, useEffect, useMemo, useState } from "react"
import { Link, useNavigate } from "react-router-dom"

import { VerifiedScore } from "@/components/biomolecules/verified-score"
import { PeptideExportMenu } from "@/components/peptidovka/peptide-export-menu"
import {
  formatPeptideWeight,
  initialPeptideTestWeightTexts,
  isPeptideWeightValid,
  PeptidePoolWeightFields,
  parsePeptideWeight,
} from "@/components/peptidovka/peptide-pool-weight-fields"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { StructureView } from "@/components/ui/structure-view"
import { useToast } from "@/hooks/use-toast"
import { cs } from "@/i18n/cs"
import {
  biomoleculesApi,
  type PeptidovkaTest,
  type PeptidovkaTestQuestionSet,
  type PeptidovkaTestsTeacherPage,
  type PeptidovkaTestTeacherView,
} from "@/lib/biomolecules-api"
import { extractErrorMessage } from "@/lib/http"
import { PEPTIDE_FAMILY_SLUGS, TRAIT, traitOf } from "@/lib/molecules"
import {
  exportStructureSheetAsPng,
  exportStructureSheetAsSvg,
} from "@/lib/molecules/render/export-sheet"
import type { StructureExportOptions } from "@/lib/molecules/render/export-structure"
import { nLeftOrientationDeg } from "@/lib/peptides"
import { normalizeChainInput } from "@/lib/peptides/answer"
import {
  generatePeptidovkaTestRun,
  peptideBackboneForRender,
  regradePeptidovkaAttempt,
} from "@/lib/peptides/test"
import { stripRichMarkup } from "@/lib/rich-text"
import { cn } from "@/lib/utils"
import { useBiomoleculeDataLoaded, useBiomoleculeDataStore } from "@/stores/biomolecule-data-store"

const testyStrings = cs.peptidovka.testy
const peptidovkaStrings = cs.peptidovka
const quizStrings = cs.biomolekuly.quiz

const PEPTIDE_COUNT_MAX = 20
const PEPTIDE_LENGTH_MIN = 2
const PEPTIDE_LENGTH_MAX = 20

function formatWindowDate(value: string): string {
  return new Date(value).toLocaleString("cs-CZ", {
    day: "numeric",
    month: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

function questionCountText(count: number): string {
  const forms = testyStrings.peptideCount
  const form = count === 1 ? forms.one : count >= 2 && count <= 4 ? forms.few : forms.many
  return form.replace("{count}", String(count))
}

function formatBackboneBend(value: number | undefined): string {
  return formatPeptideWeight(value ?? 0)
}

function formatSecondsPerAa(value: number | undefined): string {
  const seconds = value ?? 0
  return seconds === 0
    ? testyStrings.noPersonalTimeLimit
    : testyStrings.secondsPerAaSummary.replace("{value}", String(seconds))
}

function windowPhase(
  availableFrom: string,
  availableTo: string,
  serverNow: string,
): "upcoming" | "open" | "closed" {
  const now = new Date(serverNow).getTime()
  if (now < new Date(availableFrom).getTime()) return "upcoming"
  if (now > new Date(availableTo).getTime()) return "closed"
  return "open"
}

function nLeftDeg(smiles: string, nIndex: number): number {
  try {
    return nLeftOrientationDeg(smiles, nIndex) ?? 0
  } catch {
    return 0
  }
}

const quizCorrect = quizStrings.correct
const quizIncorrect = quizStrings.incorrect

interface DraftState {
  title: string
  weightTexts: Record<string, string>
  countText: string
  secondsText: string
  audienceMode: "all" | "codes" | "print"
  assignedCodes: string[]
  minLengthText: string
  maxLengthText: string
  questionSet: PeptidovkaTestQuestionSet
  monochrome: boolean
  backboneBendText: string
  fromLocal: string
  toLocal: string
}

function initialDraft(): DraftState {
  return {
    title: "",
    weightTexts: initialPeptideTestWeightTexts(),
    countText: "5",
    secondsText: "15",
    audienceMode: "all",
    assignedCodes: [],
    minLengthText: "3",
    maxLengthText: "6",
    questionSet: "random",
    monochrome: false,
    backboneBendText: "0.00",
    fromLocal: "",
    toLocal: "",
  }
}

export function PeptidovkaTestCreatePage() {
  const allMolecules = useBiomoleculeDataStore((s) => s.molecules)
  const { toast } = useToast()
  const navigate = useNavigate()
  const [codes, setCodes] = useState<{ code: string; studentCount: number }[]>([])

  const [draft, setDraft] = useState<DraftState>(initialDraft)
  const [creating, setCreating] = useState(false)

  const pool = useMemo(
    () =>
      allMolecules.filter(
        (molecule) =>
          PEPTIDE_FAMILY_SLUGS.includes(molecule.categorySlug) &&
          (traitOf(molecule, TRAIT.oneLetter) ?? "").trim() !== "",
      ),
    [allMolecules],
  )

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const teacherPage = await biomoleculesApi.peptidovkaTests()
        if (!cancelled) setCodes(teacherPage.codes)
      } catch {
        // The picker degrades to "all students" without the code list.
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const setWeightText = (slug: string, text: string) => {
    setDraft((current) => ({
      ...current,
      weightTexts: { ...current.weightTexts, [slug]: text },
    }))
  }

  const parsedWeights = new Map(
    pool.map((molecule) => [
      molecule.slug,
      parsePeptideWeight(draft.weightTexts[molecule.slug] ?? "0"),
    ]),
  )
  const weightsValid = pool.every((molecule) =>
    isPeptideWeightValid(parsedWeights.get(molecule.slug)),
  )
  const poolWeights: Record<string, number> = {}
  for (const molecule of pool) {
    const weight = parsedWeights.get(molecule.slug)
    if (isPeptideWeightValid(weight) && weight > 0) poolWeights[molecule.slug] = weight
  }
  const poolSlugs = Object.keys(poolWeights)
  const backboneBend = parsePeptideWeight(draft.backboneBendText)
  const backboneBendValid = isPeptideWeightValid(backboneBend)

  const count = Number.parseInt(draft.countText, 10)
  const seconds = /^\d+$/.test(draft.secondsText.trim()) ? Number(draft.secondsText) : Number.NaN
  const secondsValid =
    Number.isInteger(seconds) && (seconds === 0 || (seconds >= 3 && seconds <= 120))
  const minLength = Number.parseInt(draft.minLengthText, 10)
  const maxLength = Number.parseInt(draft.maxLengthText, 10)
  const fromIso = draft.fromLocal === "" ? null : new Date(draft.fromLocal).toISOString()
  const toIso = draft.toLocal === "" ? null : new Date(draft.toLocal).toISOString()
  const isPrint = draft.audienceMode === "print"
  const windowValid =
    fromIso !== null && toIso !== null && new Date(fromIso).getTime() < new Date(toIso).getTime()
  const formValid =
    draft.title.trim().length > 0 &&
    draft.title.trim().length <= 120 &&
    weightsValid &&
    poolSlugs.length >= 2 &&
    backboneBendValid &&
    Number.isInteger(count) &&
    count >= 1 &&
    count <= PEPTIDE_COUNT_MAX &&
    (isPrint || secondsValid) &&
    Number.isInteger(minLength) &&
    Number.isInteger(maxLength) &&
    minLength >= PEPTIDE_LENGTH_MIN &&
    maxLength <= PEPTIDE_LENGTH_MAX &&
    minLength <= maxLength &&
    (isPrint || ((draft.audienceMode === "all" || draft.assignedCodes.length > 0) && windowValid))

  const invalidMessage = !formValid
    ? !weightsValid
      ? peptidovkaStrings.invalidWeight
      : poolSlugs.length < 2
        ? testyStrings.poolEmpty
        : !backboneBendValid
          ? peptidovkaStrings.invalidBackboneBend
          : !Number.isInteger(count) || count < 1 || count > PEPTIDE_COUNT_MAX
            ? testyStrings.invalidCount
            : !isPrint && !secondsValid
              ? peptidovkaStrings.invalidSeconds
              : !Number.isInteger(minLength) ||
                  !Number.isInteger(maxLength) ||
                  minLength < PEPTIDE_LENGTH_MIN ||
                  maxLength > PEPTIDE_LENGTH_MAX ||
                  minLength > maxLength
                ? testyStrings.invalidLength
                : !isPrint && draft.audienceMode === "codes" && draft.assignedCodes.length === 0
                  ? testyStrings.audienceEmpty
                  : null
    : null

  const create = async () => {
    if (!formValid || creating) return
    setCreating(true)
    try {
      const shared = {
        title: draft.title.trim(),
        poolSlugs,
        poolWeights,
        peptideCount: count,
        peptideMinLength: minLength,
        peptideMaxLength: maxLength,
        questionSet: draft.questionSet,
        monochrome: draft.monochrome,
        backboneBend,
      }
      if (isPrint) {
        await biomoleculesApi.createPeptidovkaTest({
          ...shared,
          secondsPerAa: 0,
          audience: "print",
          assignedCodes: [],
        })
      } else {
        await biomoleculesApi.createPeptidovkaTest({
          ...shared,
          secondsPerAa: seconds,
          assignedCodes: draft.audienceMode === "all" ? [] : draft.assignedCodes,
          availableFrom: fromIso ?? "",
          availableTo: toIso ?? "",
        })
      }
      toast({ title: testyStrings.createSuccess })
      setDraft((current) => ({
        ...initialDraft(),
        weightTexts: current.weightTexts,
        audienceMode: current.audienceMode,
        assignedCodes: current.assignedCodes,
        fromLocal: current.fromLocal,
        toLocal: current.toLocal,
      }))
      navigate("/biomolekuly/peptidovka/testy/vysledky")
    } catch (error) {
      toast({
        title: testyStrings.createError,
        description: extractErrorMessage(error, testyStrings.createError),
        variant: "destructive",
      })
    } finally {
      setCreating(false)
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-8">
      <div>
        <Link
          to="/biomolekuly/testy"
          className="inline-flex items-center gap-1.5 rounded-[4px] py-1 text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          {testyStrings.backToTests}
        </Link>
      </div>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{testyStrings.createTitle}</h1>
        <p className="text-sm text-muted-foreground">{testyStrings.createDescription}</p>
      </div>

      <Card>
        <CardContent className="space-y-5 pt-6">
          <div className="space-y-2">
            <Label htmlFor="peptide-test-title">{testyStrings.titleLabel}</Label>
            <Input
              id="peptide-test-title"
              value={draft.title}
              maxLength={120}
              placeholder={testyStrings.titlePlaceholder}
              onChange={(event) =>
                setDraft((current) => ({ ...current, title: event.target.value }))
              }
            />
          </div>

          <div className="space-y-2">
            <Label>{testyStrings.poolLabel}</Label>
            <PeptidePoolWeightFields
              idPrefix="peptide-test"
              pool={pool}
              weightTexts={draft.weightTexts}
              defaultWeight={0}
              onWeightChange={setWeightText}
              compact
            />
            {poolSlugs.length < 2 ? (
              <p className="text-xs text-muted-foreground">{testyStrings.poolEmpty}</p>
            ) : (
              <p className="text-xs text-muted-foreground">
                {testyStrings.poolSummary.replace("{count}", String(poolSlugs.length))}
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4 [&>div]:min-w-0">
            <div className="space-y-2">
              <Label htmlFor="peptide-count">{testyStrings.peptideCountLabel}</Label>
              <Input
                id="peptide-count"
                type="number"
                min={1}
                max={PEPTIDE_COUNT_MAX}
                value={draft.countText}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, countText: event.target.value }))
                }
                className="w-28 max-w-full font-mono tabular-nums"
              />
            </div>
            {!isPrint && (
              <div className="space-y-2">
                <Label htmlFor="peptide-seconds">{peptidovkaStrings.secondsPerAaLabel}</Label>
                <Input
                  id="peptide-seconds"
                  type="number"
                  inputMode="numeric"
                  min={0}
                  max={120}
                  step={1}
                  value={draft.secondsText}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, secondsText: event.target.value }))
                  }
                  aria-invalid={!secondsValid}
                  className="w-28 max-w-full font-mono tabular-nums"
                />
              </div>
            )}
            <div className="space-y-2">
              <Label htmlFor="peptide-min-length">{peptidovkaStrings.minLenLabel}</Label>
              <Input
                id="peptide-min-length"
                type="number"
                min={PEPTIDE_LENGTH_MIN}
                max={PEPTIDE_LENGTH_MAX}
                value={draft.minLengthText}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, minLengthText: event.target.value }))
                }
                className="w-28 max-w-full font-mono tabular-nums"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="peptide-max-length">{peptidovkaStrings.maxLenLabel}</Label>
              <Input
                id="peptide-max-length"
                type="number"
                min={PEPTIDE_LENGTH_MIN}
                max={PEPTIDE_LENGTH_MAX}
                value={draft.maxLengthText}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, maxLengthText: event.target.value }))
                }
                className="w-28 max-w-full font-mono tabular-nums"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="peptide-backbone-bend">{peptidovkaStrings.backboneBendLabel}</Label>
              <Input
                id="peptide-backbone-bend"
                type="text"
                inputMode="decimal"
                value={draft.backboneBendText}
                onChange={(event) =>
                  setDraft((current) => ({ ...current, backboneBendText: event.target.value }))
                }
                onBlur={() => {
                  if (backboneBendValid) {
                    setDraft((current) => ({
                      ...current,
                      backboneBendText: formatPeptideWeight(backboneBend),
                    }))
                  }
                }}
                aria-invalid={!backboneBendValid}
                autoComplete="off"
                className="w-28 max-w-full font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label>{testyStrings.questionSetLabel}</Label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {[
                {
                  value: "fixed" as const,
                  label: testyStrings.questionSetFixed,
                  hint: testyStrings.questionSetFixedHint,
                },
                {
                  value: "random" as const,
                  label: testyStrings.questionSetRandom,
                  hint: testyStrings.questionSetRandomHint,
                },
              ].map((candidate) => (
                <button
                  key={candidate.value}
                  type="button"
                  aria-pressed={draft.questionSet === candidate.value}
                  onClick={() =>
                    setDraft((current) => ({ ...current, questionSet: candidate.value }))
                  }
                  className={`rounded-[4px] border px-3 py-2 text-left transition-colors duration-150 ${
                    draft.questionSet === candidate.value
                      ? "border-primary bg-primary/10"
                      : "bg-card hover:border-primary/50"
                  }`}
                >
                  <span className="block text-sm font-medium">{candidate.label}</span>
                  <span className="block text-xs text-muted-foreground">{candidate.hint}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label>{testyStrings.monochromeLabel}</Label>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {[
                {
                  value: false,
                  label: testyStrings.monochromeColor,
                  hint: testyStrings.monochromeColorHint,
                },
                {
                  value: true,
                  label: testyStrings.monochromeMono,
                  hint: testyStrings.monochromeMonoHint,
                },
              ].map((candidate) => (
                <button
                  key={String(candidate.value)}
                  type="button"
                  aria-pressed={draft.monochrome === candidate.value}
                  onClick={() =>
                    setDraft((current) => ({ ...current, monochrome: candidate.value }))
                  }
                  className={`rounded-[4px] border px-3 py-2 text-left transition-colors duration-150 ${
                    draft.monochrome === candidate.value
                      ? "border-primary bg-primary/10"
                      : "bg-card hover:border-primary/50"
                  }`}
                >
                  <span className="block text-sm font-medium">{candidate.label}</span>
                  <span className="block text-xs text-muted-foreground">{candidate.hint}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <Label>{testyStrings.audienceLabel}</Label>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="peptidovka-audience-mode"
                  checked={draft.audienceMode === "all"}
                  onChange={() => setDraft((current) => ({ ...current, audienceMode: "all" }))}
                  className="size-4 accent-[var(--primary)]"
                />
                {testyStrings.audienceAll}
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="peptidovka-audience-mode"
                  checked={draft.audienceMode === "codes"}
                  onChange={() => setDraft((current) => ({ ...current, audienceMode: "codes" }))}
                  className="size-4 accent-[var(--primary)]"
                />
                {testyStrings.audienceCodes}
              </label>
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="peptidovka-audience-mode"
                  checked={draft.audienceMode === "print"}
                  onChange={() => setDraft((current) => ({ ...current, audienceMode: "print" }))}
                  className="size-4 accent-[var(--primary)]"
                />
                {testyStrings.audiencePrint}
              </label>
            </div>
            {draft.audienceMode === "print" && (
              <p className="text-xs text-muted-foreground">{testyStrings.audiencePrintHint}</p>
            )}
            {draft.audienceMode === "codes" && (
              <div className="max-h-40 space-y-1 overflow-y-auto rounded-[4px] border p-2">
                {(codes ?? []).map((entry) => {
                  const checked = draft.assignedCodes.includes(entry.code)
                  return (
                    <label
                      key={entry.code}
                      className="flex cursor-pointer items-center gap-2 rounded-[4px] px-1 py-0.5 text-sm hover:bg-muted/40"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() =>
                          setDraft((current) => {
                            const assignedCodes = current.assignedCodes.includes(entry.code)
                              ? current.assignedCodes.filter(
                                  (candidate) => candidate !== entry.code,
                                )
                              : [...current.assignedCodes, entry.code]
                            return { ...current, assignedCodes }
                          })
                        }
                        className="size-4 accent-[var(--primary)]"
                      />
                      <span className="font-mono text-xs">{entry.code}</span>
                      <span className="ml-auto text-xs text-muted-foreground">
                        {entry.studentCount}
                      </span>
                    </label>
                  )
                })}
              </div>
            )}
          </div>

          {!isPrint && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="peptide-test-from">{testyStrings.availableFromLabel}</Label>
                <Input
                  id="peptide-test-from"
                  type="datetime-local"
                  lang="cs-CZ"
                  value={draft.fromLocal}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, fromLocal: event.target.value }))
                  }
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="peptide-test-to">{testyStrings.availableToLabel}</Label>
                <Input
                  id="peptide-test-to"
                  type="datetime-local"
                  lang="cs-CZ"
                  value={draft.toLocal}
                  onChange={(event) =>
                    setDraft((current) => ({ ...current, toLocal: event.target.value }))
                  }
                />
              </div>
            </div>
          )}

          {invalidMessage !== null && <p className="text-sm text-destructive">{invalidMessage}</p>}

          <Button onClick={() => void create()} disabled={!formValid || creating}>
            {creating ? testyStrings.creating : testyStrings.createAction}
          </Button>
        </CardContent>
      </Card>
    </div>
  )
}

interface PeptidovkaAttemptSummaryLike {
  attemptId: string
  seed: number
  submittedAt: string | null
  totalCount: number | null
  correctCount: number | null
  detailJson: string | null
}

function AttemptRows({
  view,
  allMolecules,
  onDetail,
}: {
  view: PeptidovkaTestTeacherView
  allMolecules: import("@/lib/biomolecules-api").Biomolecule[]
  onDetail: (attempt: PeptidovkaAttemptSummaryLike & { userId: string; username: string }) => void
}) {
  const regraded = useMemo(
    () =>
      new Map(
        view.attempts
          .filter((attempt) => attempt.submittedAt !== null)
          .map((attempt) => [
            attempt.attemptId,
            regradePeptidovkaAttempt(view.test, attempt.seed, attempt.detailJson, allMolecules),
          ]),
      ),
    [view, allMolecules],
  )
  const byUser = new Map(view.attempts.map((attempt) => [attempt.userId, attempt]))
  const rows = [
    ...view.roster.map((student) => ({
      key: student.userId,
      username: student.username,
      attempt: byUser.get(student.userId) ?? null,
    })),
    ...view.attempts
      .filter((attempt) => !view.roster.some((student) => student.userId === attempt.userId))
      .map((attempt) => ({
        key: attempt.userId,
        username: attempt.username,
        attempt,
      })),
  ]

  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">{testyStrings.noStudents}</p>
  }

  return (
    <div className="overflow-x-auto rounded-[4px] border">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b bg-muted/40 text-left">
            <th className="px-3 py-2 font-medium">{testyStrings.studentColumn}</th>
            <th className="px-3 py-2 font-medium">{testyStrings.statusColumn}</th>
            <th className="px-3 py-2 font-medium">{testyStrings.submittedAtColumn}</th>
            <th className="px-3 py-2 text-right font-medium">{testyStrings.scoreColumn}</th>
            <th className="px-3 py-2" aria-label={testyStrings.expandStudents} />
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const attempt = row.attempt
            const submitted = attempt !== null && attempt.submittedAt !== null
            const status =
              attempt === null
                ? testyStrings.notSubmitted
                : submitted
                  ? testyStrings.statusSubmitted
                  : testyStrings.statusInProgress
            return (
              <tr key={row.key} className="border-b last:border-b-0">
                <td className="px-3 py-2">{row.username}</td>
                <td className="px-3 py-2">{status}</td>
                <td className="px-3 py-2 font-mono tabular text-xs text-muted-foreground">
                  {attempt !== null && attempt.submittedAt !== null
                    ? formatWindowDate(attempt.submittedAt)
                    : "–"}
                </td>
                <td className="px-3 py-2 text-right font-mono tabular">
                  {attempt !== null && submitted ? (
                    <VerifiedScore
                      claimed={attempt}
                      regraded={regraded.get(attempt.attemptId) ?? null}
                      strings={testyStrings}
                    />
                  ) : (
                    "–"
                  )}
                </td>
                <td className="px-3 py-2 text-right">
                  {submitted && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => onDetail(attempt)}
                      aria-label={`${testyStrings.expandStudents}: ${row.username}`}
                    >
                      {testyStrings.expandStudents}
                    </Button>
                  )}
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function PeptidovkaAttemptDetail({
  test,
  username,
  attempt,
  allMolecules,
}: {
  test: import("@/lib/biomolecules-api").PeptidovkaTest
  username: string
  attempt: PeptidovkaAttemptSummaryLike
  allMolecules: import("@/lib/biomolecules-api").Biomolecule[]
}) {
  const regraded = useMemo(
    () => regradePeptidovkaAttempt(test, attempt.seed, attempt.detailJson, allMolecules),
    [test, attempt.seed, attempt.detailJson, allMolecules],
  )

  if (regraded === null) {
    return <p className="text-sm text-muted-foreground">{testyStrings.detailUnavailable}</p>
  }
  const { run, rows } = regraded

  return (
    <div className="space-y-3">
      <div>
        <p className="text-sm font-medium">{username}</p>
        <p className="text-xs text-muted-foreground">
          {testyStrings.backboneBendSummary.replace(
            "{value}",
            formatBackboneBend(test.backboneBend),
          )}
        </p>
        <p className="text-xs text-muted-foreground">{formatSecondsPerAa(test.secondsPerAa)}</p>
      </div>
      <ol className="space-y-3">
        {run.chains.map((chain, index) => {
          const structure = run.structures[index] ?? { smiles: "", nIndex: 0 }
          const peptideBackbone = peptideBackboneForRender(run.peptideBackbones[index])
          const rawTyped = rows[index]?.typed ?? null
          // Older attempts stored the raw keystrokes ("pDWE"); show every
          // answer in the same uppercase form as the correct chain.
          const typed = rawTyped === null ? null : normalizeChainInput(rawTyped)
          const verdict = rows[index]?.correct ?? false
          return (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed list, and two rows may be identical
              key={`${attempt.attemptId}-${index}`}
              className="rounded-[4px] border p-3"
            >
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                  {testyStrings.peptideNumber.replace("{number}", String(index + 1))}
                </p>
                <span
                  className={cn(
                    "font-mono tabular text-xs font-semibold",
                    verdict ? "text-accent" : "text-destructive",
                  )}
                >
                  {verdict ? quizCorrect : quizIncorrect}
                </span>
              </div>
              <div className="mt-2 flex min-w-0 justify-center">
                <StructureView
                  smiles={structure.smiles}
                  orientationDeg={nLeftDeg(structure.smiles, structure.nIndex)}
                  monochrome={test.monochrome}
                  peptideBackbone={peptideBackbone}
                  size={200}
                  title={peptidovkaStrings.structureLabel}
                  className="max-w-full"
                />
              </div>
              <div className="mt-2 flex justify-center">
                <PeptideExportMenu
                  smiles={structure.smiles}
                  orientationDeg={nLeftDeg(structure.smiles, structure.nIndex)}
                  monochrome={test.monochrome}
                  peptideBackbone={peptideBackbone}
                  chain={chain}
                />
              </div>
              <div className="mt-3 rounded-[4px] border bg-muted/50 px-4 py-2 text-center">
                <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
                  {peptidovkaStrings.correctAnswerLabel}
                </p>
                <p className="break-all font-mono text-xl font-semibold tracking-[0.3em]">
                  {chain}
                </p>
              </div>
              <p className="mt-2 text-center text-sm">
                <span className="text-muted-foreground">{peptidovkaStrings.answerLabel}: </span>
                <span
                  className={cn(
                    "break-all font-mono font-semibold tracking-[0.2em]",
                    verdict ? "text-accent" : "text-destructive",
                  )}
                >
                  {typed ?? "–"}
                </span>
              </p>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

function PeptidovkaPrintPanel({
  test,
  allMolecules,
}: {
  test: PeptidovkaTest
  allMolecules: import("@/lib/biomolecules-api").Biomolecule[]
}) {
  const { toast } = useToast()
  const [exporting, setExporting] = useState<"svg" | "png" | null>(null)
  const run = useMemo(
    () => generatePeptidovkaTestRun(test, test.seed, allMolecules),
    [test, allMolecules],
  )

  if (run === null) {
    return <p className="text-sm text-muted-foreground">{testyStrings.detailUnavailable}</p>
  }

  const exportSheet = async (format: "svg" | "png") => {
    if (exporting !== null) return
    setExporting(format)
    const items: StructureExportOptions[] = run.chains.map((_, index) => {
      const structure = run.structures[index] ?? { smiles: "", nIndex: 0 }
      return {
        smiles: structure.smiles,
        orientationDeg: nLeftDeg(structure.smiles, structure.nIndex),
        monochrome: test.monochrome,
        peptideBackbone: peptideBackboneForRender(run.peptideBackbones[index]),
        fileName: `peptid-${index + 1}`,
        title: testyStrings.peptideNumber.replace("{number}", String(index + 1)),
      }
    })
    const options = {
      labels: run.chains.map((_, index) =>
        testyStrings.peptideNumber.replace("{number}", String(index + 1)),
      ),
      fileName: test.title,
    }
    try {
      if (format === "svg") await exportStructureSheetAsSvg(items, options)
      else await exportStructureSheetAsPng(items, options)
    } catch {
      toast({ title: peptidovkaStrings.export.error, variant: "destructive" })
    } finally {
      setExporting(null)
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium">{testyStrings.printPanelTitle}</p>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={exporting !== null}
            onClick={() => void exportSheet("svg")}
          >
            {exporting === "svg" ? peptidovkaStrings.export.exporting : testyStrings.exportSheetSvg}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={exporting !== null}
            onClick={() => void exportSheet("png")}
          >
            {exporting === "png" ? peptidovkaStrings.export.exporting : testyStrings.exportSheetPng}
          </Button>
        </div>
      </div>
      <ol className="space-y-3">
        {run.chains.map((chain, index) => {
          const structure = run.structures[index] ?? { smiles: "", nIndex: 0 }
          const peptideBackbone = peptideBackboneForRender(run.peptideBackbones[index])
          return (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: fixed list, and two peptides may be identical
              key={`${test.id}-${index}`}
              className="rounded-[4px] border p-3"
            >
              <p className="font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                {testyStrings.peptideNumber.replace("{number}", String(index + 1))}
              </p>
              <div className="mt-2 flex min-w-0 justify-center">
                <StructureView
                  smiles={structure.smiles}
                  orientationDeg={nLeftDeg(structure.smiles, structure.nIndex)}
                  monochrome={test.monochrome}
                  peptideBackbone={peptideBackbone}
                  size={200}
                  title={peptidovkaStrings.structureLabel}
                  className="max-w-full"
                />
              </div>
              <div className="mt-2 flex justify-center">
                <PeptideExportMenu
                  smiles={structure.smiles}
                  orientationDeg={nLeftDeg(structure.smiles, structure.nIndex)}
                  monochrome={test.monochrome}
                  peptideBackbone={peptideBackbone}
                  chain={chain}
                  fileName={`peptid-${index + 1}`}
                />
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

export function PeptidovkaTestResultsPage() {
  const loaded = useBiomoleculeDataLoaded()
  const allMolecules = useBiomoleculeDataStore((s) => s.molecules)
  const { toast } = useToast()
  const [page, setPage] = useState<PeptidovkaTestsTeacherPage | null>(null)
  const [listError, setListError] = useState<string | null>(null)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [detailAttempt, setDetailAttempt] = useState<{
    testId: string
    username: string
    attempt: PeptidovkaAttemptSummaryLike
  } | null>(null)
  const [deleting, setDeleting] = useState<{ id: string; title: string } | null>(null)

  const loadTests = useCallback(async () => {
    setListError(null)
    try {
      setPage(await biomoleculesApi.peptidovkaTests())
    } catch (error) {
      setListError(extractErrorMessage(error, testyStrings.loadError))
      setPage((current) => current ?? { tests: [], codes: [], serverNow: new Date().toISOString() })
    }
  }, [])

  useEffect(() => {
    if (loaded) void loadTests()
  }, [loaded, loadTests])

  const remove = async (testId: string) => {
    try {
      await biomoleculesApi.deletePeptidovkaTest(testId)
      toast({ title: testyStrings.deleteSuccess })
      await loadTests()
    } catch (error) {
      toast({
        title: testyStrings.deleteError,
        description: extractErrorMessage(error, testyStrings.deleteError),
        variant: "destructive",
      })
    }
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-8">
      <div>
        <Link
          to="/biomolekuly/testy"
          className="inline-flex items-center gap-1.5 rounded-[4px] py-1 text-sm text-muted-foreground transition-colors duration-150 hover:text-foreground"
        >
          {testyStrings.backToTests}
        </Link>
      </div>
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{testyStrings.listTitle}</h1>
      </div>

      {listError !== null && <p className="text-sm text-destructive">{listError}</p>}

      {page === null ? (
        <div className="space-y-3">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : page.tests.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center">
            <p className="font-medium">{testyStrings.listEmptyTitle}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {testyStrings.listEmptyDescription}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {page.tests.map((view) => {
            const phase = windowPhase(
              view.test.availableFrom,
              view.test.availableTo,
              page.serverNow,
            )
            const phaseLabel =
              phase === "upcoming"
                ? testyStrings.stateUpcoming
                : phase === "open"
                  ? testyStrings.stateOpen
                  : testyStrings.stateClosed
            const submitted = view.attempts.filter((attempt) => attempt.submittedAt !== null).length
            const expanded = expandedId === view.test.id
            return (
              <Card key={view.test.id}>
                <CardHeader className="space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <CardTitle className="text-lg leading-snug">{view.test.title}</CardTitle>
                    <Badge
                      variant="outline"
                      className={phase === "open" ? "border-accent/40 text-accent" : undefined}
                    >
                      {phaseLabel}
                    </Badge>
                  </div>
                  <CardDescription className="space-y-1">
                    <span className="block">
                      {testyStrings.windowLabel}: {formatWindowDate(view.test.availableFrom)} –{" "}
                      {formatWindowDate(view.test.availableTo)}
                    </span>
                    <span className="block">{questionCountText(view.test.peptideCount)}</span>
                    <span className="block">
                      {testyStrings.lengthRange
                        .replace("{min}", String(view.test.peptideMinLength))
                        .replace("{max}", String(view.test.peptideMaxLength))}
                    </span>
                    <span className="block">
                      {testyStrings.backboneBendSummary.replace(
                        "{value}",
                        formatBackboneBend(view.test.backboneBend),
                      )}
                    </span>
                    <span className="block">{formatSecondsPerAa(view.test.secondsPerAa)}</span>
                  </CardDescription>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge variant="secondary">
                      {view.test.questionSet === "fixed"
                        ? testyStrings.fixedBadge
                        : testyStrings.randomBadge}
                    </Badge>
                    <Badge variant="secondary">
                      {view.test.monochrome ? testyStrings.monoBadge : testyStrings.colorBadge}
                    </Badge>
                    <Badge variant="secondary">
                      {view.test.audience === "print"
                        ? testyStrings.audiencePrintBadge
                        : view.test.audience === "codes"
                          ? testyStrings.audienceCodesBadge.replace(
                              "{count}",
                              String(view.test.assignedCodes.length),
                            )
                          : testyStrings.audienceAllBadge}
                    </Badge>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-sm text-muted-foreground">
                      {testyStrings.submittedProgress
                        .replace("{submitted}", String(submitted))
                        .replace(
                          "{total}",
                          String(
                            view.roster.length +
                              view.attempts.filter(
                                (attempt) =>
                                  !view.roster.some((student) => student.userId === attempt.userId),
                              ).length,
                          ),
                        )}
                    </p>
                    <div className="flex items-center gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => setExpandedId(expanded ? null : view.test.id)}
                      >
                        {expanded ? testyStrings.collapseStudents : testyStrings.expandStudents}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setDeleting({
                            id: view.test.id,
                            title: stripRichMarkup(view.test.title),
                          })
                        }
                      >
                        {testyStrings.deleteAction}
                      </Button>
                    </div>
                  </div>

                  {expanded &&
                    (view.test.audience === "print" ? (
                      <PeptidovkaPrintPanel test={view.test} allMolecules={allMolecules} />
                    ) : (
                      <AttemptRows
                        view={view}
                        allMolecules={allMolecules}
                        onDetail={(attempt) =>
                          setDetailAttempt({
                            testId: view.test.id,
                            username: attempt.username,
                            attempt,
                          })
                        }
                      />
                    ))}
                  {detailAttempt !== null && detailAttempt.testId === view.test.id && (
                    <PeptidovkaAttemptDetail
                      test={view.test}
                      username={detailAttempt.username}
                      attempt={detailAttempt.attempt}
                      allMolecules={allMolecules}
                    />
                  )}
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      {deleting !== null && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (!open) setDeleting(null)
          }}
          title={testyStrings.deleteTitle}
          description={testyStrings.deleteConfirm.replace("{title}", deleting?.title ?? "")}
          confirmLabel={testyStrings.deleteAction}
          cancelLabel={testyStrings.cancel}
          onConfirm={() => {
            const id = deleting.id
            setDeleting(null)
            void remove(id)
          }}
        />
      )}
    </div>
  )
}
