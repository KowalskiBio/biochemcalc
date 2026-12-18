import { Search } from "lucide-react"
import { type ReactNode, useId, useMemo, useState } from "react"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { cs } from "@/i18n/cs"
import { percent } from "@/lib/analytics/biomolecule-analytics"

const strings = cs.statistics

export interface StatTableRow {
  key: string
  label: string
  answered: number
  correct: number
  /** Plain text used by the search box when `label` contains authored markup. */
  searchText?: string
}

/** Case- and diacritics-insensitive matching for teacher lookup fields. */
export function statSearchKey(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("cs")
}

/**
 * A compact teacher-statistics table. Long result sets stay inside a bounded
 * scroll area with a sticky header and a local search box, so one large class
 * does not push every following table far down the page.
 */
export function StatTable({
  title,
  description,
  rows,
  labelColumn,
  emptyText,
  renderLabel,
  searchPlaceholder,
}: {
  title: string
  description: string
  rows: StatTableRow[]
  labelColumn: string
  emptyText: string
  /** Rich rendering for label columns that contain authored markup. */
  renderLabel?: (label: string) => ReactNode
  searchPlaceholder?: string
}) {
  const [query, setQuery] = useState("")
  const searchId = useId()
  const visibleRows = useMemo(() => {
    const key = statSearchKey(query.trim())
    if (key === "") return rows
    return rows.filter((row) => statSearchKey(row.searchText ?? row.label).includes(key))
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
              placeholder={searchPlaceholder ?? strings.searchTable}
              aria-label={searchPlaceholder ?? strings.searchTable}
              className="h-8 pl-8 text-sm"
            />
          </div>
        )}
      </CardHeader>
      <CardContent className="p-4 pt-0">
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{emptyText}</p>
        ) : visibleRows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{strings.noSearchResults}</p>
        ) : (
          <div className="max-h-72 overflow-auto rounded-[4px] border">
            <Table containerClassName="overflow-visible">
              <TableHeader>
                <TableRow className="hover:bg-transparent">
                  <TableHead className="sticky top-0 z-10 h-9 bg-card">{labelColumn}</TableHead>
                  <TableHead className="sticky top-0 z-10 h-9 bg-card text-right">
                    {strings.columnAnswered}
                  </TableHead>
                  <TableHead className="sticky top-0 z-10 h-9 bg-card text-right">
                    {strings.columnCorrect}
                  </TableHead>
                  <TableHead className="sticky top-0 z-10 h-9 bg-card text-right">
                    {strings.columnRate}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visibleRows.map((row) => (
                  <TableRow key={row.key}>
                    <TableCell className="max-w-[28rem] py-1.5">
                      {renderLabel ? renderLabel(row.label) : row.label}
                    </TableCell>
                    <TableCell className="py-1.5 text-right tabular-nums">{row.answered}</TableCell>
                    <TableCell className="py-1.5 text-right tabular-nums">{row.correct}</TableCell>
                    <TableCell className="py-1.5 text-right tabular-nums">
                      {percent(row.correct, row.answered)}
                    </TableCell>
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
