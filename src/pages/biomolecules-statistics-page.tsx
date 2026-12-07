import { BarChart3, Download, RefreshCw, Search } from "lucide-react"
import { useCallback, useEffect, useId, useMemo, useState } from "react"

import { StatTable, statSearchKey } from "@/components/statistics/stat-table"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { cs } from "@/i18n/cs"
import {
  aggregateBiomoleculeTests,
  type BiomoleculeOverviewAnalytics,
  type ConfusionAnalytics,
  downloadCsvFile,
  percent,
} from "@/lib/analytics/biomolecule-analytics"
import {
  aggregatePeptidovkaTests,
  type PeptidovkaOverviewAnalytics,
} from "@/lib/analytics/peptidovka-analytics"
import {
  type BiomoleculeTestAttemptSummary,
  type BiomoleculeTestsTeacherPage,
  biomoleculesApi,
  type PeptidovkaTestAttemptSummary,
  type PeptidovkaTestsTeacherPage,
} from "@/lib/biomolecules-api"
import { extractErrorMessage } from "@/lib/http"
import { stripRichMarkup } from "@/lib/rich-text"
import { sanitizeFilename } from "@/lib/utils"
import { useBiomoleculeDataLoaded, useBiomoleculeDataStore } from "@/stores/biomolecule-data-store"

const common = cs.statistics
const strings = cs.biomoleculeStatistics
const analyticsStrings = cs.biomolekuly.testy.analytics
const typeStrings = cs.biomolekuly.quiz.types

type RangeKey = "30" | "90" | "365" | "all"
type TestKind = "biomolecules" | "peptidovka"

/** Whether a submission belongs to the selected period. Drafts only count in "all". */
export function inStatisticsRange(
  submittedAt: string | null,
  range: RangeKey,
  now = Date.now(),
): boolean {
  if (submittedAt === null) return range === "all"
  const submitted = Date.parse(submittedAt)
  if (!Number.isFinite(submitted)) return false
  if (range === "all") return true
  return submitted >= now - Number(range) * 24 * 60 * 60 * 1000
}

function filterAttempts<T extends BiomoleculeTestAttemptSummary | PeptidovkaTestAttemptSummary>(
  attempts: readonly T[],
  range: RangeKey,
  now: number,
): T[] {
  return attempts.filter((attempt) => inStatisticsRange(attempt.submittedAt, range, now))
}

function ConfusionsCard({ rows }: { rows: ConfusionAnalytics[] }) {
  const [query, setQuery] = useState("")
  const searchId = useId()
  const visible = useMemo(() => {
    const key = statSearchKey(query.trim())
    if (key === "") return rows
    return rows.filter((row) =>
      statSearchKey(`${typeStrings[row.type]} ${row.selectedName} ${row.correctName}`).includes(
        key,
      ),
    )
  }, [query, rows])

  return (
    <Card>
      <CardHeader className="space-y-3 p-4 pb-3">
        <CardTitle className="text-base">{analyticsStrings.confusionsTitle}</CardTitle>
        <CardDescription>{strings.confusionsDescription}</CardDescription>
        {rows.length > 3 && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id={searchId}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={common.searchTable}
              aria-label={common.searchTable}
              className="h-8 pl-8 text-sm"
            />
          </div>
        )}
      </CardHeader>
      <CardContent className="p-4 pt-0">
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{common.noData}</p>
        ) : visible.length === 0 ? (
          <p className="text-sm text-muted-foreground">{common.noSearchResults}</p>
        ) : (
          <div className="max-h-72 overflow-auto rounded-[4px] border">
            <Table containerClassName="overflow-visible">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="sticky top-0 z-10 h-9 bg-card">
                    {analyticsStrings.columnType}
                  </TableHead>
                  <TableHead className="sticky top-0 z-10 h-9 bg-card">
                    {analyticsStrings.columnSelected}
                  </TableHead>
                  <TableHead className="sticky top-0 z-10 h-9 bg-card">
                    {analyticsStrings.columnCorrectAnswer}
                  </TableHead>
                  <TableHead className="sticky top-0 z-10 h-9 bg-card text-right">
                    {analyticsStrings.columnCount}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((row) => (
                  <TableRow key={`${row.type}\u0000${row.selectedName}\u0000${row.correctName}`}>
                    <TableCell className="py-1.5">{typeStrings[row.type]}</TableCell>
                    <TableCell className="py-1.5">{row.selectedName}</TableCell>
                    <TableCell className="py-1.5">{row.correctName}</TableCell>
                    <TableCell className="py-1.5 text-right tabular-nums">{row.count}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
    </Card>
  )
}

function biomoleculeCsv(
  analytics: BiomoleculeOverviewAnalytics,
  range: RangeKey,
): (string | number)[][] {
  return [
    [strings.title, strings.kindBiomolecules],
    [
      common.filterRange,
      range === "all" ? common.rangeAll : common.rangeDays.replace("{days}", range),
    ],
    [common.overall, percent(analytics.correct, analytics.total)],
    [common.answeredLabel, analytics.total],
    [strings.submittedLabel, analytics.submitted],
    [],
    [strings.byTestTitle, common.columnAnswered, common.columnCorrect, common.columnRate],
    ...analytics.byTest.map((row) => [
      stripRichMarkup(row.title),
      row.total,
      row.correct,
      percent(row.correct, row.total),
    ]),
    [],
    [analyticsStrings.byTypeTitle, common.columnAnswered, common.columnCorrect, common.columnRate],
    ...analytics.byType.map((row) => [
      typeStrings[row.type],
      row.total,
      row.correct,
      percent(row.correct, row.total),
    ]),
    [],
    [
      analyticsStrings.byMoleculeTitle,
      common.columnAnswered,
      common.columnCorrect,
      common.columnRate,
    ],
    ...analytics.byMolecule.map((row) => [
      row.name,
      row.total,
      row.correct,
      percent(row.correct, row.total),
    ]),
    [],
    [
      analyticsStrings.confusionsTitle,
      analyticsStrings.columnType,
      analyticsStrings.columnSelected,
      analyticsStrings.columnCorrectAnswer,
      analyticsStrings.columnCount,
    ],
    ...analytics.confusions.map((row) => [
      typeStrings[row.type],
      row.selectedName,
      row.correctName,
      row.count,
    ]),
    [],
    [common.byUserTitle, common.columnAnswered, common.columnCorrect, common.columnRate],
    ...analytics.students.map((row) => [
      row.username,
      row.total,
      row.correct,
      percent(row.correct, row.total),
    ]),
  ]
}

function peptidovkaCsv(
  analytics: PeptidovkaOverviewAnalytics,
  range: RangeKey,
): (string | number)[][] {
  return [
    [strings.title, strings.kindPeptidovka],
    [
      common.filterRange,
      range === "all" ? common.rangeAll : common.rangeDays.replace("{days}", range),
    ],
    [common.overall, percent(analytics.correct, analytics.total)],
    [common.answeredLabel, analytics.total],
    [strings.submittedLabel, analytics.submitted],
    [],
    [strings.byTestTitle, common.columnAnswered, common.columnCorrect, common.columnRate],
    ...analytics.byTest.map((row) => [
      stripRichMarkup(row.title),
      row.total,
      row.correct,
      percent(row.correct, row.total),
    ]),
    [],
    [common.byUserTitle, common.columnAnswered, common.columnCorrect, common.columnRate],
    ...analytics.students.map((row) => [
      row.username,
      row.total,
      row.correct,
      percent(row.correct, row.total),
    ]),
  ]
}

/** Teacher statistics across all classic Biomolekuly and Peptidovka tests. */
export function BiomoleculesStatisticsPage() {
  const loaded = useBiomoleculeDataLoaded()
  const molecules = useBiomoleculeDataStore((state) => state.molecules)
  const [pages, setPages] = useState<{
    biomolecules: BiomoleculeTestsTeacherPage
    peptidovka: PeptidovkaTestsTeacherPage
  } | null>(null)
  const [kind, setKind] = useState<TestKind>("biomolecules")
  const [range, setRange] = useState<RangeKey>("90")
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [biomolecules, peptidovka] = await Promise.all([
        biomoleculesApi.biomoleculeTests(),
        biomoleculesApi.peptidovkaTests(),
      ])
      setPages({ biomolecules, peptidovka })
    } catch (cause) {
      setError(extractErrorMessage(cause, common.loadError))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const statisticsNow = useMemo(() => {
    const serverNow = Date.parse(pages?.biomolecules.serverNow ?? "")
    return Number.isFinite(serverNow) ? serverNow : Date.now()
  }, [pages])
  const biomoleculeSources = useMemo(
    () =>
      (pages?.biomolecules.tests ?? []).map((view) => ({
        test: view.test,
        attempts: filterAttempts(view.attempts, range, statisticsNow),
      })),
    [pages, range, statisticsNow],
  )
  const peptidovkaSources = useMemo(
    () =>
      (pages?.peptidovka.tests ?? []).map((view) => ({
        test: view.test,
        attempts: filterAttempts(view.attempts, range, statisticsNow),
      })),
    [pages, range, statisticsNow],
  )
  const biomoleculeAnalytics = useMemo(
    () =>
      loaded && kind === "biomolecules"
        ? aggregateBiomoleculeTests(biomoleculeSources, molecules)
        : null,
    [biomoleculeSources, kind, loaded, molecules],
  )
  const peptidovkaAnalytics = useMemo(
    () =>
      loaded && kind === "peptidovka"
        ? aggregatePeptidovkaTests(peptidovkaSources, molecules)
        : null,
    [kind, loaded, molecules, peptidovkaSources],
  )

  const analytics = kind === "biomolecules" ? biomoleculeAnalytics : peptidovkaAnalytics
  const busy = loading || !loaded

  const exportCsv = () => {
    if (analytics === null || analytics.submitted === 0) return
    const rows =
      kind === "biomolecules" && biomoleculeAnalytics !== null
        ? biomoleculeCsv(biomoleculeAnalytics, range)
        : peptidovkaAnalytics !== null
          ? peptidovkaCsv(peptidovkaAnalytics, range)
          : null
    if (rows === null) return
    downloadCsvFile(
      `${sanitizeFilename(strings.filename)}-${kind === "biomolecules" ? "testy" : "peptidovka"}-statistika.csv`,
      rows,
    )
  }

  const testRows =
    analytics?.byTest.map((row) => ({
      key: row.testId,
      label: stripRichMarkup(row.title),
      answered: row.total,
      correct: row.correct,
    })) ?? []
  const studentRows =
    analytics?.students.map((row) => ({
      key: row.userId,
      label: row.username,
      answered: row.total,
      correct: row.correct,
    })) ?? []
  const typeRows =
    biomoleculeAnalytics?.byType.map((row) => ({
      key: row.type,
      label: typeStrings[row.type],
      answered: row.total,
      correct: row.correct,
    })) ?? []
  const moleculeRows =
    biomoleculeAnalytics?.byMolecule.map((row) => ({
      key: row.moleculeId,
      label: row.name,
      answered: row.total,
      correct: row.correct,
    })) ?? []

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-foreground">
            <BarChart3 className="size-6 text-primary" strokeWidth={1.75} />
            {strings.title}
          </h1>
          <p className="text-sm text-muted-foreground">{strings.description}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => void load()}>
            <RefreshCw />
            {common.refresh}
          </Button>
          <Button
            size="sm"
            onClick={exportCsv}
            disabled={analytics === null || analytics.submitted === 0}
          >
            <Download />
            {common.exportCsv}
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 p-4">
          <div className="space-y-1.5">
            <Label htmlFor="bio-stats-kind">{strings.filterKind}</Label>
            <Select value={kind} onValueChange={(value) => setKind(value as TestKind)}>
              <SelectTrigger id="bio-stats-kind" className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="biomolecules">{strings.kindBiomolecules}</SelectItem>
                <SelectItem value="peptidovka">{strings.kindPeptidovka}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bio-stats-range">{common.filterRange}</Label>
            <Select value={range} onValueChange={(value) => setRange(value as RangeKey)}>
              <SelectTrigger id="bio-stats-range" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="30">{common.rangeDays.replace("{days}", "30")}</SelectItem>
                <SelectItem value="90">{common.rangeDays.replace("{days}", "90")}</SelectItem>
                <SelectItem value="365">{common.rangeDays.replace("{days}", "365")}</SelectItem>
                <SelectItem value="all">{common.rangeAll}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {busy ? (
        <div className="space-y-3">
          <Skeleton className="h-24 rounded-[4px]" />
          <Skeleton className="h-48 rounded-[4px]" />
        </div>
      ) : error !== null ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-8 text-center">
            <p className="font-medium text-destructive">{error}</p>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              <RefreshCw />
              {common.retry}
            </Button>
          </CardContent>
        </Card>
      ) : analytics === null || analytics.submitted === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            {strings.noData}
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-center gap-x-8 gap-y-2 p-4">
              <p className="text-sm">
                <span className="font-medium">{common.overall}:</span>{" "}
                {percent(analytics.correct, analytics.total)}{" "}
                <span className="text-muted-foreground">
                  ({analytics.correct}/{analytics.total})
                </span>
              </p>
              <p className="text-sm text-muted-foreground">
                {strings.submittedLabel}: {analytics.submitted}
              </p>
              {analytics.verifiable < analytics.submitted && (
                <p className="text-sm text-muted-foreground">
                  {analyticsStrings.unverifiable.replace(
                    "{count}",
                    String(analytics.submitted - analytics.verifiable),
                  )}
                </p>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-6 xl:grid-cols-2">
            <StatTable
              title={strings.byTestTitle}
              description={strings.byTestDescription}
              rows={testRows}
              labelColumn={strings.columnTest}
              emptyText={strings.noData}
              searchPlaceholder={common.searchTests}
            />
            <StatTable
              title={common.byUserTitle}
              description={common.byUserDescription}
              rows={studentRows}
              labelColumn={common.columnStudent}
              emptyText={strings.noData}
              searchPlaceholder={common.searchStudents}
            />
          </div>

          {kind === "biomolecules" && biomoleculeAnalytics !== null && (
            <>
              <div className="grid gap-6 xl:grid-cols-2">
                <StatTable
                  title={analyticsStrings.byTypeTitle}
                  description={strings.byTypeDescription}
                  rows={typeRows}
                  labelColumn={analyticsStrings.columnType}
                  emptyText={strings.noData}
                  searchPlaceholder={common.searchTable}
                />
                <StatTable
                  title={analyticsStrings.byMoleculeTitle}
                  description={strings.byMoleculeDescription}
                  rows={moleculeRows}
                  labelColumn={analyticsStrings.columnMolecule}
                  emptyText={strings.noData}
                  searchPlaceholder={common.searchTable}
                />
              </div>
              <ConfusionsCard rows={biomoleculeAnalytics.confusions} />
            </>
          )}
        </>
      )}
    </div>
  )
}
