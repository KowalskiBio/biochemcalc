import { ArrowLeft, History, RotateCcw, Trash2 } from "lucide-react"
import { useEffect, useState } from "react"
import { Link, useNavigate } from "react-router-dom"

import { MissedQuestionReview } from "@/components/biomolecules/question-review"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import { cs } from "@/i18n/cs"
import {
  type BiomoleculeResponseEntry,
  clearResponseHistory,
  loadResponseHistory,
} from "@/lib/learning/biomolecule-response-history"
import { useAuthStore } from "@/stores/auth-store"
import { useBiomoleculeDataStore } from "@/stores/biomolecule-data-store"

const strings = cs.biomolekuly.responseHistory

function entryDate(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString("cs-CZ")
}

/** The student's own finished Biomolekuly quiz sessions (this device). */
export function BiomoleculesResponseHistoryPage() {
  const userId = useAuthStore((state) => state.user?.id)
  const molecules = useBiomoleculeDataStore((state) => state.molecules)
  const navigate = useNavigate()
  const [entries, setEntries] = useState<BiomoleculeResponseEntry[]>([])
  const [openId, setOpenId] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)

  useEffect(() => {
    setEntries(loadResponseHistory(userId))
  }, [userId])

  const clear = () => {
    clearResponseHistory(userId)
    setEntries([])
    setOpenId(null)
    setClearing(false)
  }

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <Button variant="ghost" size="sm" asChild className="-ml-2">
            <Link to="/biomolekuly/procvicovani">
              <ArrowLeft />
              {strings.back}
            </Link>
          </Button>
          <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-foreground">
            <History className="size-6 text-primary" strokeWidth={1.75} />
            {strings.title}
          </h1>
          <p className="text-sm text-muted-foreground">{strings.description}</p>
        </div>
        {entries.length > 0 && (
          <Button variant="outline" size="sm" onClick={() => setClearing(true)}>
            <Trash2 />
            {strings.clear}
          </Button>
        )}
      </div>

      {entries.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-2 py-10 text-center">
            <p className="font-medium">{strings.emptyTitle}</p>
            <p className="text-sm text-muted-foreground">{strings.emptyDescription}</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {entries.map((entry) => {
            const mistakes = entry.answers.filter((answer) => !answer.correct)
            const open = openId === entry.id
            return (
              <Card key={entry.id}>
                <CardHeader className="space-y-1">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <CardTitle className="text-base">{entry.categoryName}</CardTitle>
                      <CardDescription>
                        {entryDate(entry.completedAt)} ·{" "}
                        {entry.mode === "easy" ? strings.modeEasy : strings.modeHard} ·{" "}
                        {strings.questionCount.replace("{count}", String(entry.total))}
                      </CardDescription>
                    </div>
                    <p className="font-mono text-lg font-semibold tabular-nums">
                      {strings.score
                        .replace("{correct}", String(entry.correct))
                        .replace("{total}", String(entry.total))}
                    </p>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setOpenId(open ? null : entry.id)}
                    >
                      {open ? strings.close : strings.open}
                    </Button>
                    {mistakes.length > 0 && (
                      <Button
                        size="sm"
                        onClick={() =>
                          navigate(
                            `/biomolekuly/procvicovani?retry=${encodeURIComponent(entry.id)}`,
                          )
                        }
                      >
                        <RotateCcw />
                        {strings.retryMistakes}
                      </Button>
                    )}
                    <span className="text-sm text-muted-foreground">
                      {strings.mistakes.replace("{count}", String(mistakes.length))}
                    </span>
                  </div>
                  {open && <MissedQuestionReview answers={entry.answers} molecules={molecules} />}
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      <ConfirmDialog
        open={clearing}
        onOpenChange={(open) => !open && setClearing(false)}
        title={strings.clear}
        description={strings.clearConfirm}
        confirmLabel={strings.clearAction}
        cancelLabel={strings.cancel}
        onConfirm={clear}
      />
    </div>
  )
}
