import { BarChart3, Download, RefreshCw, Search } from "lucide-react"
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"

import { StatTable, statSearchKey } from "@/components/statistics/stat-table"
import { Badge } from "@/components/ui/badge"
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
  type ActivityGroupStat,
  type ActivityTotals,
  type ActivityUserStat,
  type BiomoleculePracticeStats,
  type BiomoleculeTestAttemptSummary,
  type BiomoleculeTestsTeacherPage,
  biomoleculesApi,
  type PeptidovkaActivityGroupStat,
  type PeptidovkaActivityUserStat,
  type PeptidovkaPracticeStats,
  type PeptidovkaTestAttemptSummary,
  type PeptidovkaTestsTeacherPage,
  type PracticeActivityStatistics,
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

/**
 * The range label an export may use. The selector can move while a request
 * is in flight, so only the range of the visible, successfully loaded data is
 * safe to export. A mismatch means the old response must not be relabelled.
 */
export function exportableRange(
  selected: RangeKey,
  loaded: RangeKey | null,
  busy: boolean,
  failed: boolean,
): RangeKey | null {
  if (busy || failed || loaded === null || loaded !== selected) return null
  return loaded
}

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

function byWeakness(a: { correct: number; answered: number }, b: typeof a): number {
  const aRate = a.answered === 0 ? 0 : a.correct / a.answered
  const bRate = b.answered === 0 ? 0 : b.correct / b.answered
  return aRate - bRate || b.answered - a.answered
}

export interface PracticeStatRow {
  key: string
  label: string
  sessions: number
  answered?: number
  correct?: number
  solved?: number
  totalSeconds?: number
}

export function activityUserRows(users: readonly ActivityUserStat[]): PracticeStatRow[] {
  return users
    .map((row) => ({
      key: row.userId,
      label: row.username,
      sessions: row.sessions,
      answered: row.answered,
      correct: row.correct,
    }))
    .sort(byWeakness)
}

export function activityGroupRows(
  groups: readonly ActivityGroupStat[],
  labelOf: (key: string) => string,
): PracticeStatRow[] {
  return groups
    .map((row) => ({
      key: row.key,
      label: labelOf(row.key),
      sessions: row.sessions,
      answered: row.answered,
      correct: row.correct,
    }))
    .sort(byWeakness)
}

export interface ActivityScopeKey {
  kind: "category" | "topic" | "all" | "unknown" | "legacy"
  slug: string
}

/** Split the server's namespaced scope key; raw keys remain legacy-compatible. */
export function parseActivityScopeKey(key: string): ActivityScopeKey {
  if (key === "*") return { kind: "all", slug: key }
  const separator = key.indexOf(":")
  if (separator > 0) {
    const kind = key.slice(0, separator)
    const slug = key.slice(separator + 1)
    if (
      kind === "category" ||
      kind === "topic" ||
      kind === "all" ||
      kind === "legacy" ||
      kind === "unknown"
    ) {
      return { kind, slug }
    }
  }
  return { kind: "legacy", slug: key }
}

function bySolved(
  a: { solved?: number; totalSeconds?: number; label: string },
  b: typeof a,
): number {
  return (
    (b.solved ?? 0) - (a.solved ?? 0) ||
    (a.totalSeconds ?? 0) - (b.totalSeconds ?? 0) ||
    a.label.localeCompare(b.label, "cs")
  )
}

export function peptidovkaUserRows(
  users: readonly PeptidovkaActivityUserStat[],
): PracticeStatRow[] {
  return users
    .map((row) => ({
      key: row.userId,
      label: row.username,
      sessions: row.sessions,
      solved: row.solved,
      totalSeconds: row.totalSeconds,
    }))
    .sort(bySolved)
}

export function peptidovkaGroupRows(
  groups: readonly PeptidovkaActivityGroupStat[],
  labelOf: (key: string) => string,
): PracticeStatRow[] {
  return groups
    .map((row) => ({
      key: row.key,
      label: labelOf(row.key),
      sessions: row.sessions,
      solved: row.solved,
      totalSeconds: row.totalSeconds,
    }))
    .sort(bySolved)
}

export function formatDuration(totalSeconds: number): string {
  const rounded = Math.max(0, Math.round(totalSeconds))
  const hours = Math.floor(rounded / 3600)
  const minutes = Math.floor((rounded % 3600) / 60)
  const seconds = rounded % 60
  if (hours > 0) {
    return cs.statisticsTime.hoursMinutes
      .replace("{hours}", String(hours))
      .replace("{minutes}", String(minutes))
  }
  if (minutes > 0) {
    return cs.statisticsTime.minutesSeconds
      .replace("{minutes}", String(minutes))
      .replace("{seconds}", String(seconds))
  }
  return `${seconds} s`
}

function biomoleculeModeLabel(key: string): string {
  if (key === "easy") return cs.biomolekuly.quiz.mode.easy
  if (key === "hard") return cs.biomolekuly.quiz.mode.hard
  return key
}

function peptidovkaModeLabel(key: string): string {
  if (key === "ucen") return cs.peptidovka.runTitle.ucen
  if (key === "mistr") return cs.peptidovka.runTitle.mistr
  return key
}

/** Free-practice table: Biomolekuly success rates or Peptidovka solved/time. */
function PracticeStatTable({
  title,
  description,
  rows,
  labelColumn,
  emptyText,
  searchPlaceholder,
  mode,
}: {
  title: string
  description: string
  rows: PracticeStatRow[]
  labelColumn: string
  emptyText: string
  searchPlaceholder?: string
  mode: "rate" | "time"
}) {
  const [query, setQuery] = useState("")
  const searchId = useId()
  const visibleRows = useMemo(() => {
    const key = statSearchKey(query.trim())
    if (key === "") return rows
    return rows.filter((row) => statSearchKey(row.label).includes(key))
  }, [query, rows])
  const showSearch = rows.length > 3

  return (
    <Card>
      <CardHeader className="space-y-3 p-4 pb-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1">
            <CardTitle className="text-base">{title}</CardTitle>
            <CardDescription>{description}</CardDescription>
          </div>
          {showSearch && query.trim() !== "" && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {visibleRows.length}/{rows.length}
            </span>
          )}
        </div>
        {showSearch && (
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id={searchId}
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={searchPlaceholder ?? common.searchTable}
              aria-label={searchPlaceholder ?? common.searchTable}
              className="h-8 pl-8 text-sm"
            />
          </div>
        )}
      </CardHeader>
      <CardContent className="p-4 pt-0">
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{emptyText}</p>
        ) : visibleRows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{common.noSearchResults}</p>
        ) : (
          <div className="max-h-72 overflow-auto rounded-[4px] border">
            <Table containerClassName="overflow-visible">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="sticky top-0 z-10 h-9 bg-card">{labelColumn}</TableHead>
                  <TableHead className="sticky top-0 z-10 h-9 bg-card text-right">
                    {strings.sessionsColumn}
                  </TableHead>
                  {mode === "rate" ? (
                    <>
                      <TableHead className="sticky top-0 z-10 h-9 bg-card text-right">
                        {common.columnAnswered}
                      </TableHead>
                      <TableHead className="sticky top-0 z-10 h-9 bg-card text-right">
                        {common.columnCorrect}
                      </TableHead>
                      <TableHead className="sticky top-0 z-10 h-9 bg-card text-right">
                        {common.columnRate}
                      </TableHead>
                    </>
                  ) : (
                    <>
                      <TableHead className="sticky top-0 z-10 h-9 bg-card text-right">
                        {strings.solvedColumn}
                      </TableHead>
                      <TableHead className="sticky top-0 z-10 h-9 bg-card text-right">
                        {strings.timeColumn}
                      </TableHead>
                    </>
                  )}
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRows.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell className="max-w-[28rem] py-1.5">{row.label}</TableCell>
                    <TableCell className="py-1.5 text-right tabular-nums">{row.sessions}</TableCell>
                    {mode === "rate" ? (
                      <>
                        <TableCell className="py-1.5 text-right tabular-nums">
                          {row.answered ?? 0}
                        </TableCell>
                        <TableCell className="py-1.5 text-right tabular-nums">
                          {row.correct ?? 0}
                        </TableCell>
                        <TableCell className="py-1.5 text-right tabular-nums">
                          {percent(row.correct ?? 0, row.answered ?? 0)}
                        </TableCell>
                      </>
                    ) : (
                      <>
                        <TableCell className="py-1.5 text-right tabular-nums">
                          {row.solved ?? 0}
                        </TableCell>
                        <TableCell className="py-1.5 text-right tabular-nums">
                          {formatDuration(row.totalSeconds ?? 0)}
                        </TableCell>
                      </>
                    )}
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

function activityCsvRows(
  title: string,
  totals: ActivityTotals,
  users: readonly ActivityUserStat[],
  groups: readonly (readonly [string, readonly ActivityGroupStat[]])[],
): (string | number)[][] {
  return [
    [title, strings.practiceBadge],
    [common.overall, percent(totals.correct, totals.answered)],
    [common.answeredLabel, totals.answered],
    [common.columnCorrect, totals.correct],
    [strings.sessionsLabel, totals.sessions],
    [strings.studentsLabel, totals.students],
    [],
    [
      common.byUserTitle,
      strings.sessionsColumn,
      common.columnAnswered,
      common.columnCorrect,
      common.columnRate,
    ],
    ...users.map((row) => [
      row.username,
      row.sessions,
      row.answered,
      row.correct,
      percent(row.correct, row.answered),
    ]),
    ...groups.flatMap(([groupTitle, rows]) => [
      [],
      [
        groupTitle,
        strings.sessionsColumn,
        common.columnAnswered,
        common.columnCorrect,
        common.columnRate,
      ],
      ...rows.map((row) => [
        row.key,
        row.sessions,
        row.answered,
        row.correct,
        percent(row.correct, row.answered),
      ]),
    ]),
  ]
}

function peptidovkaActivityCsvRows(
  practice: PeptidovkaPracticeStats,
  groups: readonly (readonly [string, readonly PeptidovkaActivityGroupStat[]])[],
): (string | number)[][] {
  return [
    [strings.peptidovkaPracticeTitle, strings.practiceBadge],
    [strings.solvedLabel, practice.solved],
    [strings.sessionsLabel, practice.sessions],
    [strings.studentsLabel, practice.students],
    [strings.timeColumn, formatDuration(practice.totalSeconds)],
    [],
    [common.byUserTitle, strings.sessionsColumn, strings.solvedColumn, strings.timeColumn],
    ...practice.byUser.map((row) => [
      row.username,
      row.sessions,
      row.solved,
      formatDuration(row.totalSeconds),
    ]),
    ...groups.flatMap(([groupTitle, rows]) => [
      [],
      [groupTitle, strings.sessionsColumn, strings.solvedColumn, strings.timeColumn],
      ...rows.map((row) => [row.key, row.sessions, row.solved, formatDuration(row.totalSeconds)]),
    ]),
  ]
}

function biomoleculeCsv(
  analytics: BiomoleculeOverviewAnalytics | null,
  practice: BiomoleculePracticeStats | null,
  range: RangeKey,
  scopeName: (key: string) => string,
): (string | number)[][] {
  const rows: (string | number)[][] = [
    [strings.title, strings.kindBiomolecules],
    [
      common.filterRange,
      range === "all" ? common.rangeAll : common.rangeDays.replace("{days}", range),
    ],
    [],
  ]
  if (practice !== null) {
    const practiceRows = activityCsvRows(strings.practiceTitle, practice, practice.byUser, [
      [strings.byScopeTitle, practice.byScope.map((row) => ({ ...row, key: scopeName(row.key) }))],
      [
        strings.byModeTitle,
        practice.byMode.map((row) => ({ ...row, key: biomoleculeModeLabel(row.key) })),
      ],
    ])
    rows.push(...practiceRows)
  }
  if (analytics === null || analytics.submitted === 0) return rows

  rows.push(
    [],
    [strings.testsTitle],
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
  )
  return rows
}

function peptidovkaCsv(
  analytics: PeptidovkaOverviewAnalytics | null,
  practice: PeptidovkaPracticeStats | null,
  range: RangeKey,
): (string | number)[][] {
  const rows: (string | number)[][] = [
    [strings.title, strings.kindPeptidovka],
    [
      common.filterRange,
      range === "all" ? common.rangeAll : common.rangeDays.replace("{days}", range),
    ],
    [],
  ]
  if (practice !== null) {
    rows.push(
      ...peptidovkaActivityCsvRows(practice, [
        [
          strings.byModeTitle,
          practice.byMode.map((row) => ({ ...row, key: peptidovkaModeLabel(row.key) })),
        ],
      ]),
    )
  }
  if (analytics === null || analytics.submitted === 0) return rows

  rows.push(
    [],
    [strings.testsTitle],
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
  )
  return rows
}

/** Teacher free-practice activity and verified Biomolekuly/Peptidovka tests. */
export function BiomoleculesStatisticsPage() {
  const loaded = useBiomoleculeDataLoaded()
  const molecules = useBiomoleculeDataStore((state) => state.molecules)
  const categories = useBiomoleculeDataStore((state) => state.categories)
  const topics = useBiomoleculeDataStore((state) => state.topics)
  const [pages, setPages] = useState<{
    biomolecules: BiomoleculeTestsTeacherPage
    peptidovka: PeptidovkaTestsTeacherPage
  } | null>(null)
  const [activity, setActivity] = useState<PracticeActivityStatistics | null>(null)
  const [kind, setKind] = useState<TestKind>("biomolecules")
  const [range, setRange] = useState<RangeKey>("90")
  // The range the visible data was actually loaded for. A selector change
  // must not export the previous response under the new range's label.
  const [loadedRange, setLoadedRange] = useState<RangeKey | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(0)

  const load = useCallback(async () => {
    const request = ++requestId.current
    setLoading(true)
    setError(null)
    try {
      const days = range === "all" ? null : (Number(range) as 30 | 90 | 365)
      const [biomolecules, peptidovka, practice] = await Promise.all([
        biomoleculesApi.biomoleculeTests(),
        biomoleculesApi.peptidovkaTests(),
        biomoleculesApi.activityStatistics(days),
      ])
      if (request !== requestId.current) return
      setPages({ biomolecules, peptidovka })
      setActivity(practice)
      setLoadedRange(range)
    } catch (cause) {
      if (request !== requestId.current) return
      setError(extractErrorMessage(cause, common.loadError))
    } finally {
      if (request === requestId.current) setLoading(false)
    }
  }, [range])

  useEffect(() => {
    void load()
  }, [load])

  const statisticsNow = useMemo(() => {
    const serverNow = Date.parse(pages?.biomolecules.serverNow ?? "")
    return Number.isFinite(serverNow) ? serverNow : Date.now()
  }, [pages])
  const scopeName = useCallback(
    (key: string) => {
      const scope = parseActivityScopeKey(key)
      if (scope.kind === "all") return strings.allUngroupedScope
      if (scope.kind === "category") {
        return categories.find((candidate) => candidate.slug === scope.slug)?.name ?? scope.slug
      }
      if (scope.kind === "topic") {
        const topic = topics.find((candidate) => candidate.slug === scope.slug)
        return topic ? `${topic.name} (${strings.topicScope})` : scope.slug
      }
      if (scope.kind === "unknown") {
        return `${scope.slug} (${strings.unknownScope})`
      }
      // Legacy key (or a server from before typed scopes): the old row did
      // not record its namespace. Keep the historical category-first label,
      // but mark it so it cannot be mistaken for a typed category/topic row.
      const category = categories.find((candidate) => candidate.slug === scope.slug)
      let legacyName = scope.slug
      if (category) {
        legacyName = category.name
      } else {
        const topic = topics.find((candidate) => candidate.slug === scope.slug)
        if (topic) legacyName = `${topic.name} (${strings.topicScope})`
      }
      return `${legacyName} (${strings.legacyScope})`
    },
    [categories, topics],
  )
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
  const biomoleculePractice = activity?.biomolecules ?? null
  const peptidovkaPractice = activity?.peptidovka ?? null
  const practice = kind === "biomolecules" ? biomoleculePractice : peptidovkaPractice
  const hasPractice = (practice?.sessions ?? 0) > 0
  const hasTests = (analytics?.submitted ?? 0) > 0
  const busy = loading || !loaded
  const exportRange = exportableRange(range, loadedRange, busy, error !== null)
  const canExport = exportRange !== null && (hasPractice || hasTests)

  const exportCsv = () => {
    if (!canExport || exportRange === null) return
    const rows =
      kind === "biomolecules"
        ? biomoleculeCsv(
            biomoleculeAnalytics,
            activity?.biomolecules ?? null,
            exportRange,
            scopeName,
          )
        : peptidovkaCsv(peptidovkaAnalytics, activity?.peptidovka ?? null, exportRange)
    downloadCsvFile(
      `${sanitizeFilename(strings.filename)}-${kind === "biomolecules" ? "biomolekuly" : "peptidovka"}-statistika.csv`,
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
  const practiceStudentRows =
    kind === "biomolecules"
      ? activityUserRows(biomoleculePractice?.byUser ?? [])
      : peptidovkaUserRows(peptidovkaPractice?.byUser ?? [])
  const practiceScopeRows = activityGroupRows(biomoleculePractice?.byScope ?? [], scopeName)
  const practiceModeRows =
    kind === "biomolecules"
      ? activityGroupRows(biomoleculePractice?.byMode ?? [], biomoleculeModeLabel)
      : peptidovkaGroupRows(peptidovkaPractice?.byMode ?? [], peptidovkaModeLabel)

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
          <Button size="sm" onClick={exportCsv} disabled={!canExport}>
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
      ) : (
        <div className="space-y-8">
          <section className="space-y-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold tracking-tight">
                  {kind === "biomolecules"
                    ? strings.practiceTitle
                    : strings.peptidovkaPracticeTitle}
                </h2>
                <Badge variant="secondary">{strings.practiceBadge}</Badge>
              </div>
              <p className="text-sm text-muted-foreground">
                {kind === "biomolecules"
                  ? strings.practiceDescription
                  : strings.peptidovkaPracticeDescription}
              </p>
            </div>

            {!hasPractice || practice === null ? (
              <Card>
                <CardContent className="py-8 text-center text-sm text-muted-foreground">
                  {strings.noPracticeData}
                </CardContent>
              </Card>
            ) : (
              <>
                <Card>
                  <CardContent className="flex flex-wrap items-center gap-x-8 gap-y-2 p-4">
                    {kind === "biomolecules" ? (
                      biomoleculePractice !== null && (
                        <p className="text-sm">
                          <span className="font-medium">{common.overall}:</span>{" "}
                          {percent(biomoleculePractice.correct, biomoleculePractice.answered)}{" "}
                          <span className="text-muted-foreground">
                            ({biomoleculePractice.correct}/{biomoleculePractice.answered})
                          </span>
                        </p>
                      )
                    ) : peptidovkaPractice !== null ? (
                      <p className="text-sm">
                        <span className="font-medium">{strings.solvedLabel}:</span>{" "}
                        {peptidovkaPractice.solved}
                      </p>
                    ) : null}
                    <p className="text-sm text-muted-foreground">
                      {strings.sessionsLabel}: {practice.sessions}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {strings.studentsLabel}: {practice.students}
                    </p>
                    {kind === "peptidovka" && peptidovkaPractice !== null && (
                      <p className="text-sm text-muted-foreground">
                        {strings.timeColumn}: {formatDuration(peptidovkaPractice.totalSeconds)}
                      </p>
                    )}
                  </CardContent>
                </Card>

                <div className="grid gap-6 xl:grid-cols-2">
                  <PracticeStatTable
                    title={common.byUserTitle}
                    description={
                      kind === "biomolecules"
                        ? common.byUserDescription
                        : strings.bySolvedDescription
                    }
                    rows={practiceStudentRows}
                    labelColumn={common.columnStudent}
                    emptyText={strings.noPracticeData}
                    searchPlaceholder={common.searchStudents}
                    mode={kind === "biomolecules" ? "rate" : "time"}
                  />
                  {kind === "biomolecules" ? (
                    <PracticeStatTable
                      title={strings.byScopeTitle}
                      description={strings.byScopeDescription}
                      rows={practiceScopeRows}
                      labelColumn={cs.biomolekuly.quiz.categoryLabel}
                      emptyText={strings.noPracticeData}
                      searchPlaceholder={common.searchTable}
                      mode="rate"
                    />
                  ) : (
                    <PracticeStatTable
                      title={strings.byModeTitle}
                      description={strings.bySolvedDescription}
                      rows={practiceModeRows}
                      labelColumn={cs.biomolekuly.quiz.modeLabel}
                      emptyText={strings.noPracticeData}
                      searchPlaceholder={common.searchTable}
                      mode="time"
                    />
                  )}
                </div>
                {kind === "biomolecules" && practiceModeRows.length > 0 && (
                  <div className="grid gap-6 xl:grid-cols-2">
                    <PracticeStatTable
                      title={strings.byModeTitle}
                      description={strings.byModeDescription}
                      rows={practiceModeRows}
                      labelColumn={cs.biomolekuly.quiz.modeLabel}
                      emptyText={strings.noPracticeData}
                      searchPlaceholder={common.searchTable}
                      mode="rate"
                    />
                  </div>
                )}
              </>
            )}
          </section>

          <section className="space-y-3">
            <div className="space-y-1">
              <h2 className="text-lg font-semibold tracking-tight">{strings.testsTitle}</h2>
              <p className="text-sm text-muted-foreground">{strings.testsDescription}</p>
            </div>

            {analytics === null || analytics.submitted === 0 ? (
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
          </section>
        </div>
      )}
    </div>
  )
}
