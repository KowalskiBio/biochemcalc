import { Download } from "lucide-react"
import { useMemo } from "react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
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
  type AnalyticsFraction,
  aggregateBiomoleculeAttempts,
  downloadCsvFile,
  percent,
} from "@/lib/analytics/biomolecule-analytics"
import type {
  Biomolecule,
  BiomoleculeTest,
  BiomoleculeTestAttemptSummary,
} from "@/lib/biomolecules-api"
import { sanitizeFilename } from "@/lib/utils"

const strings = cs.biomolekuly.testy.analytics
const typeStrings = cs.biomolekuly.quiz.types

function FractionCells({ value }: { value: AnalyticsFraction }) {
  return (
    <>
      <TableCell className="text-right tabular-nums">
        {value.correct}/{value.total}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {percent(value.correct, value.total)}
      </TableCell>
    </>
  )
}

/**
 * Teacher-only class analytics for one biomolecules test. Everything is
 * computed by regrading stored attempts against the current molecule
 * library, so the numbers match the per-student detail below.
 */
export function BiomoleculeTestAnalytics({
  test,
  attempts,
  molecules,
}: {
  test: BiomoleculeTest
  attempts: BiomoleculeTestAttemptSummary[]
  molecules: Biomolecule[]
}) {
  const analytics = useMemo(
    () => aggregateBiomoleculeAttempts(test, attempts, molecules),
    [test, attempts, molecules],
  )

  if (analytics.submitted === 0) {
    return <p className="text-sm text-muted-foreground">{strings.noData}</p>
  }

  const exportCsv = () => {
    const rows: (string | number)[][] = [
      [strings.title],
      [strings.overall, percent(analytics.correct, analytics.total)],
      [strings.submittedLabel, analytics.submitted, analytics.attempts],
      [],
      [strings.byTypeTitle, strings.columnCorrect, strings.columnTotal, strings.columnRate],
      ...analytics.byType.map((row) => [
        typeStrings[row.type],
        row.correct,
        row.total,
        percent(row.correct, row.total),
      ]),
      [],
      [strings.byMoleculeTitle, strings.columnCorrect, strings.columnTotal, strings.columnRate],
      ...analytics.byMolecule.map((row) => [
        row.name,
        row.correct,
        row.total,
        percent(row.correct, row.total),
      ]),
      [],
      [
        strings.confusionsTitle,
        strings.columnType,
        strings.columnSelected,
        strings.columnCorrectAnswer,
        strings.columnCount,
      ],
      ...analytics.confusions.map((row) => [
        typeStrings[row.type],
        `${row.selectedName} → ${row.correctName}`,
        row.selectedName,
        row.correctName,
        row.count,
      ]),
      [],
      [strings.studentsTitle, strings.columnCorrect, strings.columnTotal, strings.columnRate],
      ...analytics.students.map((row) => [
        row.username,
        row.correct,
        row.total,
        percent(row.correct, row.total),
      ]),
    ]
    downloadCsvFile(`${sanitizeFilename(test.title)}-statistika.csv`, rows)
  }

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3 space-y-0">
        <div className="space-y-1">
          <CardTitle className="text-base">{strings.title}</CardTitle>
          <CardDescription>
            {strings.description}
            {analytics.verifiable < analytics.submitted && (
              <>
                {" "}
                {strings.unverifiable.replace(
                  "{count}",
                  String(analytics.submitted - analytics.verifiable),
                )}
              </>
            )}
          </CardDescription>
        </div>
        <Button size="sm" variant="outline" onClick={exportCsv}>
          <Download />
          {strings.exportCsv}
        </Button>
      </CardHeader>
      <CardContent className="space-y-6">
        <p className="text-sm">
          <span className="font-medium">{strings.overall}:</span>{" "}
          {percent(analytics.correct, analytics.total)}{" "}
          <span className="text-muted-foreground">
            ({analytics.correct}/{analytics.total})
          </span>
        </p>

        <div className="grid gap-6 md:grid-cols-2">
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">{strings.byTypeTitle}</h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{strings.columnType}</TableHead>
                  <TableHead className="text-right">{strings.columnCorrect}</TableHead>
                  <TableHead className="text-right">{strings.columnRate}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {analytics.byType.map((row) => (
                  <TableRow key={row.type}>
                    <TableCell>{typeStrings[row.type]}</TableCell>
                    <FractionCells value={row} />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>

          <section className="space-y-2">
            <h3 className="text-sm font-semibold">{strings.studentsTitle}</h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{strings.columnStudent}</TableHead>
                  <TableHead className="text-right">{strings.columnCorrect}</TableHead>
                  <TableHead className="text-right">{strings.columnRate}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {analytics.students.map((row) => (
                  <TableRow key={row.userId}>
                    <TableCell>{row.username}</TableCell>
                    <FractionCells value={row} />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        </div>

        {analytics.byMolecule.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">{strings.byMoleculeTitle}</h3>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{strings.columnMolecule}</TableHead>
                  <TableHead className="text-right">{strings.columnCorrect}</TableHead>
                  <TableHead className="text-right">{strings.columnRate}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {analytics.byMolecule.slice(0, 10).map((row) => (
                  <TableRow key={row.moleculeId}>
                    <TableCell>{row.name}</TableCell>
                    <FractionCells value={row} />
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        )}

        {analytics.confusions.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">{strings.confusionsTitle}</h3>
            <ul className="space-y-1 text-sm text-muted-foreground">
              {analytics.confusions.slice(0, 10).map((row) => (
                <li key={`${row.type}-${row.selectedKey}-${row.correctKey}`}>
                  <span className="text-xs text-muted-foreground">{typeStrings[row.type]}</span>
                  {": "}
                  <span className="font-medium text-foreground">{row.selectedName}</span>
                  {" → "}
                  <span className="font-medium text-foreground">{row.correctName}</span>
                  <span className="ml-2 tabular-nums">×{row.count}</span>
                </li>
              ))}
            </ul>
          </section>
        )}
      </CardContent>
    </Card>
  )
}
