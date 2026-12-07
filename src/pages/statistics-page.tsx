import { BarChart3, Download, RefreshCw } from "lucide-react"
import { type ReactNode, useCallback, useEffect, useMemo, useState } from "react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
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
import { downloadCsvFile, percent } from "@/lib/analytics/biomolecule-analytics"
import { constantsApi, topicsApi } from "@/lib/api"
import { extractErrorMessage } from "@/lib/http"
import { type AttemptStatRow, type AttemptStats, practiceStatsApi } from "@/lib/practice-stats-api"
import { QuestionTextRenderer } from "@/lib/render-question-text"
import { stripRichMarkup } from "@/lib/rich-text"
import { sanitizeFilename } from "@/lib/utils"

const strings = cs.statistics

type RangeKey = "30" | "90" | "365" | "all"

function rate(row: { correct: number; answered: number }): number {
  return row.answered === 0 ? 0 : row.correct / row.answered
}

/** Weakest first; on equal rate, the more-answered row first. */
function byWeakness(a: AttemptStatRow, b: AttemptStatRow): number {
  return rate(a) - rate(b) || b.answered - a.answered || a.label.localeCompare(b.label)
}

/** Authored question text with chemical notation, placeholders and targets rendered. */
export function StatisticsQuestionText({
  text,
  constants,
}: {
  text: string
  constants: Record<string, number>
}) {
  return (
    <div className="[&_p]:!my-0">
      <QuestionTextRenderer text={text} variables={[]} constants={constants} />
    </div>
  )
}

function StatTable({
  title,
  description,
  rows,
  labelColumn,
  emptyText,
  renderLabel,
}: {
  title: string
  description: string
  rows: AttemptStatRow[]
  labelColumn: string
  emptyText: string
  /** Rich rendering for label columns that contain authored markup. */
  renderLabel?: (label: string) => ReactNode
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{emptyText}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{labelColumn}</TableHead>
                <TableHead className="text-right">{strings.columnAnswered}</TableHead>
                <TableHead className="text-right">{strings.columnCorrect}</TableHead>
                <TableHead className="text-right">{strings.columnRate}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.key}>
                  <TableCell className="max-w-[28rem]">
                    {renderLabel ? renderLabel(row.label) : row.label}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{row.answered}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.correct}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {percent(row.correct, row.answered)}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}

/** Teacher analytics over graded calculation practice/test answers. */
export function StatisticsPage() {
  const [stats, setStats] = useState<AttemptStats | null>(null)
  const [topics, setTopics] = useState<{ id: string; name: string }[]>([])
  const [topicId, setTopicId] = useState<string>("all")
  const [range, setRange] = useState<RangeKey>("90")
  const [constants, setConstants] = useState<Record<string, number>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    topicsApi
      .list()
      .then((loaded) => setTopics(loaded.map((topic) => ({ id: topic.id, name: topic.name }))))
      .catch(() => setTopics([]))
  }, [])

  useEffect(() => {
    let cancelled = false
    constantsApi
      .list()
      .then((allConstants) => {
        if (cancelled) return
        const map: Record<string, number> = {}
        for (const constant of allConstants) {
          map[constant.symbol] = constant.value
        }
        setConstants(map)
      })
      .catch(() => {
        if (!cancelled) setConstants({})
      })
    return () => {
      cancelled = true
    }
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      setStats(
        await practiceStatsApi.attemptStats({
          topicId: topicId === "all" ? undefined : topicId,
          days: range === "all" ? undefined : Number(range),
        }),
      )
    } catch (cause) {
      setError(extractErrorMessage(cause, strings.loadError))
    } finally {
      setLoading(false)
    }
  }, [topicId, range])

  useEffect(() => {
    void load()
  }, [load])

  const byTopic = useMemo(() => [...(stats?.byTopic ?? [])].sort(byWeakness), [stats])
  const byTemplate = useMemo(
    () =>
      [...(stats?.byTemplate ?? [])]
        .map((row) => ({ ...row, plainLabel: stripRichMarkup(row.label) }))
        .sort(
          (a, b) =>
            rate(a) - rate(b) ||
            b.answered - a.answered ||
            a.plainLabel.localeCompare(b.plainLabel),
        ),
    [stats],
  )
  const byUser = useMemo(() => [...(stats?.byUser ?? [])].sort(byWeakness), [stats])

  const exportCsv = () => {
    if (!stats) return
    const topicName = topicId === "all" ? "" : (topics.find((t) => t.id === topicId)?.name ?? "")
    const rows: (string | number)[][] = [
      [strings.title],
      [strings.overall, percent(stats.correct, stats.answered)],
      [strings.answeredLabel, stats.answered],
      [strings.filterTopic, topicName || strings.allTopics],
      [
        strings.filterRange,
        range === "all" ? strings.rangeAll : strings.rangeDays.replace("{days}", range),
      ],
      [],
      [strings.byTopicTitle, strings.columnAnswered, strings.columnCorrect, strings.columnRate],
      ...byTopic.map((row) => [
        row.label,
        row.answered,
        row.correct,
        percent(row.correct, row.answered),
      ]),
      [],
      [strings.byTemplateTitle, strings.columnAnswered, strings.columnCorrect, strings.columnRate],
      ...byTemplate.map((row) => [
        row.plainLabel,
        row.answered,
        row.correct,
        percent(row.correct, row.answered),
      ]),
      [],
      [strings.byUserTitle, strings.columnAnswered, strings.columnCorrect, strings.columnRate],
      ...byUser.map((row) => [
        row.label,
        row.answered,
        row.correct,
        percent(row.correct, row.answered),
      ]),
    ]
    downloadCsvFile(`${sanitizeFilename(strings.filename)}-statistika.csv`, rows)
  }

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
            {strings.refresh}
          </Button>
          <Button size="sm" onClick={exportCsv} disabled={!stats || stats.answered === 0}>
            <Download />
            {strings.exportCsv}
          </Button>
        </div>
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-end gap-4 pt-6">
          <div className="space-y-1.5">
            <Label htmlFor="stats-topic">{strings.filterTopic}</Label>
            <Select value={topicId} onValueChange={setTopicId}>
              <SelectTrigger id="stats-topic" className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{strings.allTopics}</SelectItem>
                {topics.map((topic) => (
                  <SelectItem key={topic.id} value={topic.id}>
                    {topic.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="stats-range">{strings.filterRange}</Label>
            <Select value={range} onValueChange={(value) => setRange(value as RangeKey)}>
              <SelectTrigger id="stats-range" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="30">{strings.rangeDays.replace("{days}", "30")}</SelectItem>
                <SelectItem value="90">{strings.rangeDays.replace("{days}", "90")}</SelectItem>
                <SelectItem value="365">{strings.rangeDays.replace("{days}", "365")}</SelectItem>
                <SelectItem value="all">{strings.rangeAll}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {loading ? (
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
              {strings.retry}
            </Button>
          </CardContent>
        </Card>
      ) : stats === null || stats.answered === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            {strings.noData}
          </CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardContent className="flex flex-wrap items-center gap-x-8 gap-y-2 pt-6">
              <p className="text-sm">
                <span className="font-medium">{strings.overall}:</span>{" "}
                {percent(stats.correct, stats.answered)}{" "}
                <span className="text-muted-foreground">
                  ({stats.correct}/{stats.answered})
                </span>
              </p>
            </CardContent>
          </Card>
          <div className="grid gap-6 lg:grid-cols-2">
            <StatTable
              title={strings.byTopicTitle}
              description={strings.byTopicDescription}
              rows={byTopic}
              labelColumn={strings.columnTopic}
              emptyText={strings.noData}
            />
            <StatTable
              title={strings.byUserTitle}
              description={strings.byUserDescription}
              rows={byUser}
              labelColumn={strings.columnStudent}
              emptyText={strings.noData}
            />
          </div>
          <StatTable
            title={strings.byTemplateTitle}
            description={strings.byTemplateDescription}
            rows={byTemplate}
            labelColumn={strings.columnQuestion}
            emptyText={strings.noData}
            renderLabel={(label) => <StatisticsQuestionText text={label} constants={constants} />}
          />
        </>
      )}
    </div>
  )
}
