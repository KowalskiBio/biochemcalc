import { AlertTriangle, Loader2, Timer } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Navigate, useLocation, useNavigate } from "react-router-dom"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { FormattedResult } from "@/components/ui/formatted-result"
import { Input } from "@/components/ui/input"
import { UnitRenderer } from "@/components/ui/unit-renderer"
import { useCountdown } from "@/hooks/use-countdown"
import { useToast } from "@/hooks/use-toast"
import { cs } from "@/i18n/cs"
import { extractErrorMessage } from "@/lib/http"
import {
  answersForRun,
  loadTestRun,
  type StoredTestRun,
  saveTestRun,
} from "@/lib/learning/test-draft"
import { resolveOptionsPrecision } from "@/lib/math-utils"
import { QuestionTextRenderer } from "@/lib/render-question-text"
import { studentApi } from "@/lib/student-api"
import { countCompleteAnswers, findInvalidOpenAnswers, validateOpenAnswer } from "@/lib/test-answer"
import { autoSubmitMarginMs, clockOffsetMs } from "@/lib/test-clock"
import type {
  PracticeAnswerResult,
  PracticeQuestion,
  StartTestInput,
  TestAnswer,
  TestReviewItem,
  TestSessionView,
} from "@/lib/types"
import { cn } from "@/lib/utils"
import { useAuthStore } from "@/stores/auth-store"

const OPTION_LABELS = ["a", "b", "c", "d", "e", "f"] as const

/** Server refusals whose meaning is final: retrying cannot change them. */
const ALREADY_GRADED = "vyhodnocena"
const DEADLINE_PASSED = "Čas na test už vypršel"
const TEST_FINISHED = "Test už byl ukončen"

function isTerminalSubmissionRefusal(message: string): boolean {
  return message.includes(DEADLINE_PASSED) || message.includes(TEST_FINISHED)
}

function formatMinutesSeconds(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, "0")}`
}

function QuestionCard({
  index,
  question,
  answer,
  onChange,
  disabled,
}: {
  index: number
  question: PracticeQuestion
  answer: TestAnswer
  onChange: (next: TestAnswer) => void
  disabled: boolean
}) {
  const isClosed = question.mode === "closed"
  const optionRowCount = question.answerSlots[0]?.numericOptions?.length ?? 0
  const optionsPrecision = question.answerSlots.map((slot) =>
    resolveOptionsPrecision(slot.numericOptions ?? []),
  )

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-4 space-y-0">
        <CardTitle className="text-base">
          {index + 1}. {cs.student.questionHeading}
        </CardTitle>
        <Badge variant="outline">
          {cs.student.difficultyPoints.replace("{value}", String(question.pointValue))}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-4">
        <QuestionTextRenderer
          text={question.questionText}
          variables={question.variables}
          variant={{
            assignedValues: question.assignedValues,
            assignedStrings: question.assignedStrings,
          }}
          constants={question.constants}
        />

        {isClosed ? (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {Array.from({ length: optionRowCount }, (_, rowIdx) => {
              const label = OPTION_LABELS[rowIdx] ?? String(rowIdx + 1)
              const option = rowIdx + 1
              const isSelected = answer.selectedOption === option
              return (
                <button
                  key={label}
                  type="button"
                  disabled={disabled}
                  onClick={() => onChange({ selectedOption: option })}
                  className={cn(
                    "flex items-center gap-2 rounded-md border px-3 py-2 text-left text-sm transition-colors",
                    isSelected && "border-primary bg-primary/10",
                    !isSelected && "hover:bg-muted/50",
                  )}
                >
                  <span className="font-semibold">{label})</span>
                  <span>
                    {question.answerSlots.map((slot, slotIdx) => {
                      const value = slot.numericOptions?.[rowIdx]
                      if (value == null) return null
                      return (
                        <span key={slot.symbol ?? slotIdx}>
                          {slotIdx > 0 && ", "}
                          <FormattedResult
                            value={value}
                            unit={slot.unit ?? question.resultUnit}
                            precision={optionsPrecision[slotIdx]}
                            significantDigits={
                              slot.optionSigDigits?.[rowIdx] ?? slot.significantDigits
                            }
                            notation={question.forceScientific ? "scientific" : "normal"}
                          />
                        </span>
                      )
                    })}
                  </span>
                </button>
              )
            })}
          </div>
        ) : (
          <div className="flex flex-wrap gap-3">
            {question.answerSlots.map((slot, slotIdx) => (
              <div key={slot.symbol ?? slotIdx} className="flex items-center gap-2">
                <Input
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={cs.student.answerPlaceholder}
                  value={answer.answers?.[slotIdx] ?? ""}
                  disabled={disabled}
                  className="w-28"
                  onChange={(e) => {
                    const next = [...(answer.answers ?? question.answerSlots.map(() => ""))]
                    next[slotIdx] = e.target.value
                    onChange({ answers: next })
                  }}
                />
                {(slot.unit ?? question.resultUnit) && (
                  <UnitRenderer
                    unit={slot.unit ?? question.resultUnit}
                    className="text-sm font-medium text-foreground"
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  )
}

interface TestRouteState {
  session?: TestSessionView
  input?: StartTestInput
}

/** An answer whose submission the server (or the network) rejected. */
interface SubmissionFailure {
  attemptId: string
  message: string
}

/**
 * A fixed batch of questions generated all at once by `/test`, answered
 * together and graded only once submitted. The session and every keystroke
 * are mirrored into local storage, so a reload (or a crash) resumes exactly
 * where the student left off instead of losing a timed attempt.
 */
export function StudentTestPage() {
  const { toast } = useToast()
  const navigate = useNavigate()
  const location = useLocation()
  const userId = useAuthStore((state) => state.user?.id)
  const authStatus = useAuthStore((state) => state.status)
  const routeState = location.state as TestRouteState | null
  const routeSession = routeState?.session

  const [recovered, setRecovered] = useState<StoredTestRun | null>(null)
  const [recoveryChecked, setRecoveryChecked] = useState(false)
  const [answersByAttempt, setAnswersByAttempt] = useState<Record<string, TestAnswer>>({})
  const [submittedAnswers, setSubmittedAnswers] = useState<Record<string, TestAnswer>>({})
  const [gradedResults, setGradedResults] = useState<Record<string, PracticeAnswerResult>>({})
  const [gradedAttemptIds, setGradedAttemptIds] = useState<string[]>([])
  const [failedAttemptIds, setFailedAttemptIds] = useState<string[]>([])
  const [failures, setFailures] = useState<SubmissionFailure[]>([])
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [showConfirm, setShowConfirm] = useState(false)
  const [clockOffset, setClockOffset] = useState(0)
  const [autoMarginMs, setAutoMarginMs] = useState<number | null>(null)
  const [hydratedSessionId, setHydratedSessionId] = useState<string>()
  const [finishCompleted, setFinishCompleted] = useState(false)
  const [autoRetryNonce, setAutoRetryNonce] = useState(0)
  const autoSubmitted = useRef(false)
  const submittingRef = useRef(false)
  const autoRetryTimer = useRef<number | undefined>(undefined)

  // Router state wins for a freshly started test; otherwise fall back to the
  // local draft. Authentication resolves asynchronously after a reload.
  useEffect(() => {
    if (authStatus === "unknown") return
    setRecovered(loadTestRun(userId))
    setRecoveryChecked(true)
  }, [userId, authStatus])

  // A history entry can carry an older session than the draft (Back from a
  // freshly restarted test, for example). The server stamps `startedAt`, so
  // the newer session is the one the student is actually sitting; a stale
  // route must not overwrite its draft or results.
  const session = useMemo(() => {
    if (routeSession && recovered && routeSession.sessionId !== recovered.session.sessionId) {
      const routeStarted = Date.parse(routeSession.startedAt)
      const storedStarted = Date.parse(recovered.session.startedAt)
      if (Number.isFinite(routeStarted) && Number.isFinite(storedStarted)) {
        return storedStarted > routeStarted ? recovered.session : routeSession
      }
    }
    return routeSession ?? recovered?.session
  }, [routeSession, recovered])

  const sessionIsRoute =
    routeSession != null && session != null && routeSession.sessionId === session.sessionId
  const storedForSession =
    recovered && session && recovered.session.sessionId === session.sessionId
      ? recovered
      : undefined
  const startInput = sessionIsRoute
    ? (routeState?.input ?? storedForSession?.input)
    : storedForSession?.input

  // Restore answers, verdicts, failures, and the measured clock for the
  // exact session being shown. This is the only place that fills them in,
  // and `hydratedSessionId` gates both persistence and auto-submit: before
  // it matches, the state on screen is still the empty initial state and
  // writing it back would clobber the real draft (or auto-submit a blank
  // test over a restored one).
  useEffect(() => {
    if (!recoveryChecked || !session) return
    const stored = storedForSession
    if (stored) {
      setAnswersByAttempt(answersForRun(stored, session.sessionId))
      setSubmittedAnswers(stored.submittedAnswers ?? {})
      setFailedAttemptIds(stored.failedAttemptIds ?? [])
      setFailures(stored.failures ?? [])
      const restored: Record<string, PracticeAnswerResult> = {}
      const restoredGradedIds = new Set(stored.gradedAttemptIds ?? [])
      for (const item of stored.review ?? []) {
        if (item.result) {
          restored[item.question.attemptId] = item.result
          restoredGradedIds.add(item.question.attemptId)
        }
      }
      setGradedResults(restored)
      setGradedAttemptIds([...restoredGradedIds])
    } else {
      setAnswersByAttempt({})
      setSubmittedAnswers({})
      setFailedAttemptIds([])
      setFailures([])
      setGradedResults({})
      setGradedAttemptIds([])
    }

    let offset = stored?.clockOffsetMs
    if (offset == null && sessionIsRoute) offset = routeSession?.clockOffsetMs
    if (offset == null && session.serverNow) {
      offset = clockOffsetMs(session.serverNow, Date.now())
    }
    offset ??= 0
    setClockOffset(offset)

    // The auto-submit margin is decided once per session from the time left
    // when it opened (a late start gets no early margin), not recomputed on
    // every render.
    if (session.timeLimitSeconds) {
      const serverDeadline = Date.parse(session.startedAt) + session.timeLimitSeconds * 1000
      const leftAtOpen = serverDeadline - (Date.now() + offset)
      setAutoMarginMs(autoSubmitMarginMs(leftAtOpen))
    } else {
      setAutoMarginMs(null)
    }
    setHydratedSessionId(session.sessionId)
  }, [recoveryChecked, session, storedForSession, sessionIsRoute, routeSession])

  /**
   * Both test kinds share this component, one route pair each. The kind
   * comes from the start input that travelled here (or the recovered
   * draft); without it there is nothing to go back to but the mode picker.
   */
  const backToStart = startInput ? `/test/${startInput.kind}` : "/test"

  // Persist the full resumable snapshot, including already-graded verdicts
  // and any rejected submissions that still need a retry. Gated on the
  // session being hydrated so the pre-restore empty state can never win.
  useEffect(() => {
    if (!userId || !session || hydratedSessionId !== session.sessionId) return
    const review: TestReviewItem[] = session.questions.map((question) => ({
      question,
      answer: answersByAttempt[question.attemptId] ?? {},
      result: gradedResults[question.attemptId],
    }))
    const previous = loadTestRun(userId)
    const sameSession = previous?.session.sessionId === session.sessionId ? previous : undefined
    const run: StoredTestRun = {
      session,
      input: startInput,
      answers: answersByAttempt,
      clockOffsetMs: clockOffset,
      results: sameSession?.results,
      review,
      submittedAnswers,
      gradedAttemptIds,
      failedAttemptIds,
      failures,
    }
    saveTestRun(userId, run)
  }, [
    userId,
    session,
    startInput,
    answersByAttempt,
    submittedAnswers,
    gradedResults,
    gradedAttemptIds,
    clockOffset,
    failedAttemptIds,
    failures,
    hydratedSessionId,
  ])

  const deadlineDeviceMs = useMemo(() => {
    if (!session?.timeLimitSeconds) return undefined
    const serverDeadline = Date.parse(session.startedAt) + session.timeLimitSeconds * 1000
    return serverDeadline - clockOffset
  }, [session, clockOffset])

  // Auto-submit fires shortly before the real deadline so the answers reach
  // the server inside its submission grace window, not after it.
  const autoSubmitDeadlineMs = useMemo(() => {
    if (deadlineDeviceMs == null || autoMarginMs == null) return undefined
    return deadlineDeviceMs - autoMarginMs
  }, [deadlineDeviceMs, autoMarginMs])

  const { remainingSeconds, expired } = useCountdown(deadlineDeviceMs)
  const { expired: autoSubmitExpired } = useCountdown(autoSubmitDeadlineMs)

  const answeredCount = session ? countCompleteAnswers(session.questions, answersByAttempt) : 0

  const scheduleAutoRetry = useCallback(() => {
    if (autoRetryTimer.current != null) window.clearTimeout(autoRetryTimer.current)
    autoRetryTimer.current = window.setTimeout(() => {
      setAutoRetryNonce((nonce) => nonce + 1)
    }, 5000)
  }, [])

  useEffect(
    () => () => {
      if (autoRetryTimer.current != null) window.clearTimeout(autoRetryTimer.current)
    },
    [],
  )

  const handleFinish = useCallback(
    async ({ auto = false }: { auto?: boolean } = {}) => {
      if (!session || submittingRef.current) return
      if (hydratedSessionId !== session.sessionId) return

      // A half-filled or malformed open answer must not silently become a
      // skipped question: make the student fix it first. Auto-submit cannot
      // block (the deadline is absolute), so there it leaves the question
      // untouched in the review instead.
      if (!auto) {
        const issues = findInvalidOpenAnswers(session.questions, answersByAttempt)
        if (issues.length > 0) {
          const numbers = [...new Set(issues.map((issue) => issue.index + 1))].sort((a, b) => a - b)
          toast({
            title: cs.test.invalidAnswersTitle,
            description: cs.test.invalidAnswersDetail.replace("{questions}", numbers.join(", ")),
            variant: "destructive",
          })
          return
        }
      }

      submittingRef.current = true
      setIsSubmitting(true)
      const terminal = { waived: false }
      // Attempts already accepted by the server (including ones whose verdict
      // response was lost) must never be submitted or edited again.
      const lockedAttemptIds = new Set(gradedAttemptIds)
      const alreadyGradedAttemptIds = new Set<string>()
      const firstSubmittedAnswers = { ...submittedAnswers }
      let firstSubmissionSnapshotChanged = false
      const noteFirstSubmission = (attemptId: string, answer: TestAnswer) => {
        if (firstSubmittedAnswers[attemptId] !== undefined) return
        firstSubmittedAnswers[attemptId] = answer
        firstSubmissionSnapshotChanged = true
      }
      try {
        // Grade every answered question, keeping each verdict so the results
        // page can show what was right/wrong per question. A skipped question
        // naturally stays ungraded; a *rejected* submission is different — it
        // must be surfaced instead of silently turning into a skipped answer.
        const resultsByAttempt = new Map<string, PracticeAnswerResult>()
        for (const [attemptId, result] of Object.entries(gradedResults)) {
          resultsByAttempt.set(attemptId, result)
        }
        const rejected: SubmissionFailure[] = []

        const pending = session.questions.map(
          async (
            question,
          ): Promise<{
            attemptId: string
            result: PracticeAnswerResult | null
          } | null> => {
            if (
              resultsByAttempt.has(question.attemptId) ||
              lockedAttemptIds.has(question.attemptId)
            ) {
              return null
            }
            const answer = answersByAttempt[question.attemptId]
            if (!answer) return null

            const classifyFailure = (error: unknown): null => {
              const message = extractErrorMessage(error, cs.test.finishError)
              if (message.includes(ALREADY_GRADED)) {
                // The first response was lost, so the retry hits a row the
                // server already graded. The answer counts; only its
                // verdict is unavailable for the review. Both modes use
                // this same server error. Remember the lock so a reload
                // cannot make the answer editable again.
                lockedAttemptIds.add(question.attemptId)
                alreadyGradedAttemptIds.add(question.attemptId)
                return null
              }
              if (isTerminalSubmissionRefusal(message)) {
                // The server's clock is final. Keep the answers it did
                // accept and finish anyway instead of dead-ending on a
                // rejection that can never succeed.
                terminal.waived = true
                return null
              }
              rejected.push({ attemptId: question.attemptId, message })
              return null
            }

            if (question.mode === "closed") {
              if (answer.selectedOption == null) return null
              noteFirstSubmission(question.attemptId, answer)
              try {
                const result = await studentApi.submitAnswer({
                  attemptId: question.attemptId,
                  selectedOption: answer.selectedOption,
                })
                return { attemptId: question.attemptId, result }
              } catch (error) {
                classifyFailure(error)
                return null
              }
            }

            const validation = validateOpenAnswer(question, answer)
            const anyFilled = (answer.answers ?? []).some((value) => value.trim() !== "")
            if (!anyFilled) return null
            if (!validation.complete || !validation.valid) {
              // Manual finish was blocked above; auto-submit reaches here
              // only with an answer it cannot send, so it stays ungraded.
              return null
            }
            noteFirstSubmission(question.attemptId, answer)
            try {
              const result = await studentApi.submitAnswer({
                attemptId: question.attemptId,
                answers: validation.parsed,
              })
              return { attemptId: question.attemptId, result }
            } catch (error) {
              classifyFailure(error)
              return null
            }
          },
        )

        // Persist the first answer sent before any request can race a reload.
        // If the response is lost, a later retry can then show what the server
        // actually kept instead of an answer edited in the meantime.
        if (firstSubmissionSnapshotChanged) {
          setSubmittedAnswers(firstSubmittedAnswers)
          if (userId) {
            const previous = loadTestRun(userId)
            const sameSession = previous?.session.sessionId === session.sessionId
            saveTestRun(userId, {
              session,
              input: startInput,
              answers: answersByAttempt,
              clockOffsetMs: clockOffset,
              results: sameSession ? previous?.results : undefined,
              review: session.questions.map((question) => ({
                question,
                answer: answersByAttempt[question.attemptId] ?? {},
                result: gradedResults[question.attemptId],
              })),
              submittedAnswers: firstSubmittedAnswers,
              gradedAttemptIds,
              failedAttemptIds,
              failures,
            })
          }
        }

        const outcomes = await Promise.allSettled(pending)

        for (const outcome of outcomes) {
          if (outcome.status === "fulfilled" && outcome.value?.result) {
            resultsByAttempt.set(outcome.value.attemptId, outcome.value.result)
          }
        }
        for (const attemptId of resultsByAttempt.keys()) lockedAttemptIds.add(attemptId)
        const nextGradedAttemptIds = session.questions
          .map((question) => question.attemptId)
          .filter((attemptId) => lockedAttemptIds.has(attemptId))
        setGradedAttemptIds(nextGradedAttemptIds)

        const nextGraded: Record<string, PracticeAnswerResult> = {}
        for (const [attemptId, result] of resultsByAttempt) nextGraded[attemptId] = result
        setGradedResults(nextGraded)

        // An ALREADY_GRADED retry may follow an edit made while the first
        // request was in flight. Restore the first answer actually sent so
        // the locked question and the final review agree with the server.
        const reviewAnswers = { ...answersByAttempt }
        for (const attemptId of alreadyGradedAttemptIds) {
          const original = firstSubmittedAnswers[attemptId]
          if (original !== undefined) reviewAnswers[attemptId] = original
        }
        if (alreadyGradedAttemptIds.size > 0) setAnswersByAttempt(reviewAnswers)

        const review: TestReviewItem[] = session.questions.map((question) => ({
          question,
          answer: reviewAnswers[question.attemptId] ?? {},
          result: resultsByAttempt.get(question.attemptId),
        }))

        if (rejected.length > 0) {
          const ids = rejected.map((failure) => failure.attemptId)
          setFailedAttemptIds(ids)
          setFailures(rejected)
          if (userId) {
            saveTestRun(userId, {
              session,
              input: startInput,
              answers: reviewAnswers,
              clockOffsetMs: clockOffset,
              review,
              submittedAnswers: firstSubmittedAnswers,
              gradedAttemptIds: nextGradedAttemptIds,
              failedAttemptIds: ids,
              failures: rejected,
            })
          }
          toast({
            title: cs.test.submitRejected.replace("{count}", String(rejected.length)),
            description: rejected[0]?.message,
            variant: "destructive",
          })
          return
        }
        setFailedAttemptIds([])
        setFailures([])

        const results = await studentApi.finishTest({ sessionId: session.sessionId })
        if (userId) {
          saveTestRun(userId, {
            session,
            input: startInput,
            answers: reviewAnswers,
            clockOffsetMs: clockOffset,
            results,
            review,
            submittedAnswers: firstSubmittedAnswers,
            gradedAttemptIds: nextGradedAttemptIds,
            failedAttemptIds: [],
            failures: [],
          })
        }
        setFinishCompleted(true)
        if (terminal.waived) {
          toast({ title: cs.test.graceExpiredNotice })
        }
        const resultsPath = startInput ? `${backToStart}/results` : null
        if (resultsPath) {
          navigate(resultsPath, {
            state: { results, review, input: startInput },
            replace: true,
          })
        } else {
          // An old draft without the start input has no per-kind results
          // route to return to; the test itself is still finished.
          navigate("/test", { replace: true })
        }
      } catch (error) {
        if (auto) {
          // A failed auto-submit must not stay latched: retry shortly, and
          // the countdown/visibility tick will also get another chance.
          autoSubmitted.current = false
          scheduleAutoRetry()
        }
        toast({ title: extractErrorMessage(error, cs.test.finishError), variant: "destructive" })
      } finally {
        submittingRef.current = false
        setIsSubmitting(false)
      }
    },
    [
      session,
      hydratedSessionId,
      gradedResults,
      gradedAttemptIds,
      answersByAttempt,
      submittedAnswers,
      failedAttemptIds,
      failures,
      userId,
      startInput,
      clockOffset,
      backToStart,
      navigate,
      toast,
      scheduleAutoRetry,
    ],
  )

  const handleFinishRef = useRef(handleFinish)
  useEffect(() => {
    handleFinishRef.current = handleFinish
  }, [handleFinish])

  // `autoRetryNonce` is deliberately a dependency: a failed automatic
  // submission rearms the effect through this timer-driven value.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentional retry trigger
  useEffect(() => {
    if (!autoSubmitExpired || autoSubmitted.current || !session) return
    if (hydratedSessionId !== session.sessionId) return
    if (submittingRef.current) return
    autoSubmitted.current = true
    toast({ title: cs.test.autoSubmitMessage })
    void handleFinishRef.current({ auto: true })
  }, [autoSubmitExpired, session, hydratedSessionId, toast, autoRetryNonce])

  // Leaving while the final submissions are in flight can orphan an answer
  // between the client and the server.
  useEffect(() => {
    if (!isSubmitting) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ""
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [isSubmitting])

  // A draft that already reached the results screen belongs there; this also
  // covers a reload that lost the results page's router state.
  if (session && storedForSession?.results) {
    const target = startInput ? `/test/${startInput.kind}/results` : "/test"
    return (
      <Navigate
        to={target}
        replace
        state={{
          results: storedForSession.results,
          review: storedForSession.review,
          input: storedForSession.input,
        }}
      />
    )
  }

  if (!session) {
    if (!recoveryChecked) {
      return (
        <Card>
          <CardContent className="flex items-center gap-2 py-8 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            {cs.test.starting}
          </CardContent>
        </Card>
      )
    }
    return (
      <Card>
        <CardHeader>
          <CardTitle>{cs.test.inProgressTitle}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="text-muted-foreground">{cs.test.noActiveTest}</p>
          <Button onClick={() => navigate(backToStart)}>{cs.test.startButton}</Button>
        </CardContent>
      </Card>
    )
  }

  const failedQuestionNumbers = failedAttemptIds
    .map((attemptId) => session.questions.findIndex((q) => q.attemptId === attemptId) + 1)
    .filter((position) => position > 0)
    .sort((a, b) => a - b)

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {cs.test.inProgressTitle}
          </h1>
          <p className="text-muted-foreground text-sm">
            {cs.test.resultsAnswered
              .replace("{count}", String(answeredCount))
              .replace("{total}", String(session.questions.length))}
          </p>
        </div>
        <div className="text-right">
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground flex items-center gap-1 justify-end">
            <Timer className="size-3" />
            {cs.test.timeRemaining}
          </p>
          <p className="text-lg font-semibold tabular-nums">
            {remainingSeconds != null ? formatMinutesSeconds(remainingSeconds) : cs.test.untimed}
          </p>
        </div>
      </div>

      {expired && finishCompleted && (
        <p className="text-sm text-muted-foreground">{cs.test.timeUpMessage}</p>
      )}

      {failedAttemptIds.length > 0 && (
        <Card className="border-destructive/50 bg-destructive/5">
          <CardContent className="space-y-3 py-4">
            <p className="flex items-start gap-2 font-medium text-destructive">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              {cs.test.submitRejectedTitle}
            </p>
            <p className="text-sm text-muted-foreground">
              {cs.test.submitRejectedDetail
                .replace("{questions}", failedQuestionNumbers.join(", "))
                .replace("{count}", String(failedAttemptIds.length))}
            </p>
            {failures.length > 0 && (
              <p className="text-xs text-muted-foreground">{failures[0]?.message}</p>
            )}
            <Button onClick={() => void handleFinish()} disabled={isSubmitting}>
              {isSubmitting ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
              {isSubmitting ? cs.test.submitting : cs.test.retrySubmit}
            </Button>
          </CardContent>
        </Card>
      )}

      <div className="space-y-4">
        {session.questions.map((question, index) => (
          <QuestionCard
            key={question.attemptId}
            index={index}
            question={question}
            answer={answersByAttempt[question.attemptId] ?? {}}
            disabled={
              isSubmitting ||
              gradedResults[question.attemptId] != null ||
              gradedAttemptIds.includes(question.attemptId)
            }
            onChange={(next) =>
              setAnswersByAttempt((prev) => ({ ...prev, [question.attemptId]: next }))
            }
          />
        ))}
      </div>

      <Button
        onClick={() => (failedAttemptIds.length > 0 ? void handleFinish() : setShowConfirm(true))}
        disabled={isSubmitting}
        size="lg"
      >
        {isSubmitting ? <Loader2 className="size-4 mr-2 animate-spin" /> : null}
        {isSubmitting ? cs.test.submitting : cs.test.submitButton}
      </Button>

      <Dialog open={showConfirm} onOpenChange={setShowConfirm}>
        <DialogContent className="sm:max-w-[425px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="size-4 text-amber-500" />
              {cs.test.submitConfirmTitle}
            </DialogTitle>
            <DialogDescription>
              {session.questions.length - answeredCount > 0
                ? cs.test.submitConfirmUnanswered.replace(
                    "{count}",
                    String(session.questions.length - answeredCount),
                  )
                : cs.test.submitConfirmAllAnswered}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowConfirm(false)}>
              {cs.test.submitConfirmCancel}
            </Button>
            <Button
              onClick={() => {
                setShowConfirm(false)
                void handleFinish()
              }}
            >
              {cs.test.submitConfirmConfirm}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
