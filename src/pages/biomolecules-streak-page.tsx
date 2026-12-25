import { ArrowLeft, Flag, RotateCcw, Target, Timer, Trophy } from "lucide-react"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link, useSearchParams } from "react-router-dom"
import {
  QuizOptionGrid,
  STRUCTURE_OPTION_BUTTON_CLASS,
  StructureOption,
} from "@/components/biomolecules/quiz-option-layout"
import { BiomoleculeReportQuestionDialog } from "@/components/biomolecules/report-question-dialog"
import {
  autopsyPairFor,
  autopsyUsesDifferenceColours,
  StructureAutopsy,
} from "@/components/biomolecules/structure-autopsy"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { RichText } from "@/components/ui/rich-text"
import { Skeleton } from "@/components/ui/skeleton"
import { StructureView } from "@/components/ui/structure-view"
import { cs } from "@/i18n/cs"
import { biomoleculeReportsApi, snapshotOfQuestion } from "@/lib/biomolecule-reports-api"
import { type BiomoleculeStreakKind, biomoleculesApi } from "@/lib/biomolecules-api"
import {
  type CategoryQuizConfig,
  generatableQuizTypes,
  generateQuizSession,
  getCategoryQuizConfig,
  isOpenAnswerCorrect,
  normalizeQuizAnswer,
  openAnswerNamePrefixFlags,
  type QuizMode,
  type QuizMolecule,
  type QuizOption,
  type QuizPrompt,
  type QuizQuestion,
  type QuizQuestionType,
} from "@/lib/molecules/quiz"
import { stripRichMarkup } from "@/lib/rich-text"
import { cn, formatDecimalComma } from "@/lib/utils"
import {
  useBiomoleculeDataLoaded,
  useBiomoleculeDataStore,
  useMoleculeCategories,
  useTopicText,
} from "@/stores/biomolecule-data-store"

const quizStrings = cs.biomolekuly.quiz
const streakStrings = cs.streak

const FOCUS_RING_CLASS =
  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"

function formatMinutesSeconds(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, "0")}`
}

/** One category's endless-run material: its quiz config plus the types this mode can generate. */
interface StreakCategory {
  slug: string
  config: CategoryQuizConfig
  types: QuizQuestionType[]
}

/** One served question, kept next to the config its labels/answers resolve against. */
interface Round {
  scopeSlug: string
  config: CategoryQuizConfig
  question: QuizQuestion
}

interface Run {
  startedAt: number
  /** Frozen at the moment of the first wrong answer – the timer stops with it. */
  endedAt: number | null
  correctCount: number
  phase: "active" | "failed" | "results"
}

/** Text options carry no display string – resolve name/letter from the config molecules. */
function optionLabel(molecules: QuizMolecule[], option: QuizOption): string {
  const molecule = molecules.find((m) => m.id === option.moleculeId)
  if (!molecule) return option.key
  // Letters only – the three-letter code would be a giveaway hint in letter questions.
  return option.display === "letter" ? (molecule.oneLetter ?? option.key) : molecule.name
}

/** The answer revealed after a wrong open answer – mirrors the quiz page's reveal. */
function correctAnswerText(question: QuizQuestion, molecules: QuizMolecule[]): string {
  const target = molecules.find((molecule) => molecule.id === question.targetId)
  const open = question.openAnswer
  if (open?.kind === "letter") {
    return (target?.oneLetter ?? open.acceptedAnswers[0] ?? "").toUpperCase()
  }
  return target?.name ?? open?.acceptedAnswers[0] ?? ""
}

function BackLink({ href, label }: { href: string; label: string }) {
  return (
    <Link
      to={href}
      className={cn(
        "-my-2 inline-flex min-h-[44px] items-center gap-1.5 rounded-[4px] py-2 text-sm text-muted-foreground",
        "transition-colors duration-150 hover:text-foreground",
        FOCUS_RING_CLASS,
      )}
    >
      <ArrowLeft className="size-4" strokeWidth={1.75} />
      {label}
    </Link>
  )
}

/**
 * The question's task ("Struktura → Název") above the prompt. Full-size and
 * in its own casing, so the student can tell at a glance whether to answer
 * with the name or the abbreviation, which matters most when typing.
 */
function TaskLabel({ children }: { children: string }) {
  return <div className="text-base font-semibold text-foreground">{children}</div>
}

/** What the typed answer should look like – shared wording with procvičování.
 * Name answers add what the expected name itself carries (L-/D-, α/β as a/b). */
function answerInstruction(question: QuizQuestion): string {
  const base =
    question.type === "nameToLetter" || question.type === "structureToLetter"
      ? quizStrings.instructionLetter
      : quizStrings.instructionName
  const open = question.openAnswer
  if (open === undefined || open.kind !== "name") {
    return base
  }
  const flags = openAnswerNamePrefixFlags(open.acceptedAnswers)
  const extras: string[] = []
  if (flags.stereo) extras.push(quizStrings.instructionNameStereo)
  if (flags.greek) extras.push(quizStrings.instructionNameGreek)
  return extras.length === 0 ? base : `${base} ${extras.join(" ")}`
}

function PromptView({ prompt, monochrome }: { prompt: QuizPrompt; monochrome: boolean }) {
  if (prompt.kind === "structure" && prompt.smiles) {
    return (
      // Mistr draws structures in a single flat ink – atom colour coding
      // would give away part of what the open answer is supposed to test.
      // The palette crush happens in applyTheme on the SMILES path and as a
      // label colour swap on the projection branch: one neutral ink per
      // theme, never the error fallback. Like the quiz prompt, this is a
      // single-molecule context, so `grow` keeps large molecules at 1:1
      // bonds instead of an unreadable square.
      <StructureView
        smiles={prompt.smiles}
        projection={prompt.projection}
        haworth={prompt.haworth ?? true}
        fischer={prompt.fischer ?? true}
        orientationDeg={prompt.orientationDeg}
        size={220}
        grow
        monochrome={monochrome}
        title={quizStrings.promptStructureLabel}
        className="mx-auto"
      />
    )
  }
  if (prompt.kind === "letter") {
    return <p className="font-mono tabular text-4xl font-semibold tracking-tight">{prompt.text}</p>
  }
  if (prompt.kind === "characteristic") {
    return (
      <p className="text-xl font-semibold tracking-tight">
        {prompt.predicate ? quizStrings.characteristicPrompts[prompt.predicate] : prompt.text}
      </p>
    )
  }
  return (
    <p className="text-2xl font-semibold tracking-tight">
      <RichText text={prompt.text} />
    </p>
  )
}

interface OptionButtonProps {
  option: QuizOption
  molecules: QuizMolecule[]
  index: number
  answered: boolean
  isSelected: boolean
  monochrome: boolean
  onSelect: () => void
}

function OptionButton({
  option,
  molecules,
  index,
  answered,
  isSelected,
  monochrome,
  onSelect,
}: OptionButtonProps) {
  const stateClass = answered
    ? option.correct
      ? "border-accent bg-accent/5 text-accent"
      : isSelected
        ? "border-destructive bg-destructive/10 text-destructive"
        : "opacity-60"
    : "cursor-pointer hover:border-primary/50"

  return (
    <button
      type="button"
      disabled={answered}
      onClick={onSelect}
      aria-label={
        option.display === "structure"
          ? quizStrings.structureOptionLabel.replace("{index}", String(index + 1))
          : undefined
      }
      className={cn(
        "flex min-h-[44px] min-w-0 items-center justify-center rounded-[4px] border bg-card p-2 sm:p-3",
        "transition-colors duration-150",
        FOCUS_RING_CLASS,
        option.display === "structure" && STRUCTURE_OPTION_BUTTON_CLASS,
        stateClass,
      )}
    >
      {option.display === "structure" ? (
        <StructureOption option={option} monochrome={monochrome} />
      ) : (
        <span
          className={cn(
            option.display === "letter" ? "font-mono tabular text-lg" : "text-sm font-medium",
          )}
        >
          <RichText text={optionLabel(molecules, option)} />
        </span>
      )}
    </button>
  )
}

interface OpenAnswerFormProps {
  answered: boolean
  verdict: "correct" | "incorrect" | null
  onSubmit: (value: string) => void
}

/**
 * Mistr's answer slot, mirroring the quiz page's hard-mode form including
 * the Enter bugfix: the input owns the Enter that grades (`stopPropagation`),
 * so it can never double as the "continue" keystroke. Correct answers advance
 * without a verdict; after a wrong answer the input is locked (and disabled
 * inputs can't be focused), so a later Enter bubbles up to the page's "Enter
 * = Zobrazit výsledky" listener. Remounted per question (`key`), so the draft
 * starts empty.
 */
function OpenAnswerForm({ answered, verdict, onSubmit }: OpenAnswerFormProps) {
  const [value, setValue] = useState("")
  // An input the grader would see as empty isn't worth locking in.
  const canSubmit = !answered && normalizeQuizAnswer(value) !== ""

  return (
    <div className="flex items-center justify-center gap-3">
      <Input
        value={value}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !answered) {
            event.preventDefault()
            event.stopPropagation()
            if (canSubmit) onSubmit(value)
          }
        }}
        placeholder={quizStrings.answerPlaceholder}
        aria-label={quizStrings.answerPlaceholder}
        autoComplete="off"
        spellCheck={false}
        autoFocus
        disabled={answered}
        className={cn(
          "max-w-xs text-center",
          verdict === "correct" && "border-accent bg-accent/5 text-accent",
          verdict === "incorrect" && "border-destructive bg-destructive/10 text-destructive",
          // A locked-in answer should read as graded, not greyed out.
          verdict !== null && "font-medium disabled:opacity-100",
        )}
      />
      {!answered && (
        <Button onClick={() => onSubmit(value)} disabled={!canSubmit}>
          {quizStrings.checkAnswer}
        </Button>
      )}
    </div>
  )
}

/**
 * The Biomolekuly streak run: one endless question at a time, every question
 * drawing from a random category, ending outright on the first wrong answer.
 * Učeň plays the easy multiple-choice types, Mistr the hard open-answer ones.
 * Unlike the calculations streak there is no server-side session – the quiz
 * engine is pure and stateless, so the run lives entirely in this component;
 * only the final {correctCount, totalSeconds} pair is posted, best effort,
 * the moment the run fails. A reload loses the in-progress run, same
 * limitation the calculations streak has.
 */
export function BiomoleculesStreakPage({ kind }: { kind: BiomoleculeStreakKind }) {
  const mode: QuizMode = kind === "apprentice" ? "easy" : "hard"
  const master = kind === "master"
  const loaded = useBiomoleculeDataLoaded()
  const categories = useMoleculeCategories()
  const allMolecules = useBiomoleculeDataStore((s) => s.molecules)
  const { nameOf: topicNameOf } = useTopicText()
  // Učeň picked on the Test page can be scoped to one topic (`?tema=slug`);
  // without it – and always for Mistr – the run draws from everything.
  const [searchParams] = useSearchParams()
  const topicScope = master ? null : searchParams.get("tema")

  // The endless pool: every category (of the scoped topic, if any) with at
  // least one generatable type in this mode, each with its config prebuilt
  // so a question is one seeded engine call away.
  const pool = useMemo<StreakCategory[]>(() => {
    const entries: StreakCategory[] = []
    for (const category of categories) {
      if (topicScope !== null && category.topicSlug !== topicScope) continue
      const config = getCategoryQuizConfig(
        category.slug,
        allMolecules.filter((molecule) => molecule.categorySlug === category.slug),
      )
      if (!config) continue
      const types = generatableQuizTypes(config.molecules, config.characteristics, mode)
      if (types.length > 0) entries.push({ slug: category.slug, config, types })
    }
    return entries
  }, [categories, allMolecules, mode, topicScope])

  const [run, setRun] = useState<Run | null>(null)
  const [round, setRound] = useState<Round | null>(null)
  const [questionNumber, setQuestionNumber] = useState(1)
  // Run identity for the answer form's remount key (see OpenAnswerForm below).
  const [runId, setRunId] = useState(0)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [isReportDialogOpen, setIsReportDialogOpen] = useState(false)
  // Synchronous double-grade guard: two clicks (or an Enter plus a click)
  // inside one React batch would both grade against the pre-grade state.
  const gradingRef = useRef(false)
  // Report identity: one seed per run plus a monotonic question counter, so
  // every served question gets `${runSeed}-${counter}` as its `uid`.
  const runSeedRef = useRef(0)
  const questionCounterRef = useRef(0)

  // Serve the next question: a crypto-seeded single-question session from a
  // random eligible category, so nothing about one question leaks into the next.
  const nextRound = useCallback((): Round | null => {
    if (pool.length === 0) return null
    const random = crypto.getRandomValues(new Uint32Array(2))
    const entry = pool[random[0] % pool.length]
    const [question] = generateQuizSession(entry.config.molecules, {
      types: entry.types,
      questionCount: 1,
      seed: random[1],
      characteristics: entry.config.characteristics,
      mode,
    })
    if (!question) return null
    questionCounterRef.current += 1
    return {
      scopeSlug: entry.slug,
      config: entry.config,
      question: {
        ...question,
        uid: `${runSeedRef.current}-${questionCounterRef.current}`,
      },
    }
  }, [pool, mode])

  const startRun = useCallback(() => {
    gradingRef.current = false
    runSeedRef.current = Date.now()
    questionCounterRef.current = 0
    // Bumped as run identity for the answer form's key – without it the key
    // is 1→1 on a round-1 restart and React keeps the stale draft mounted.
    setRunId((id) => id + 1)
    setSelectedKey(null)
    setQuestionNumber(1)
    setIsReportDialogOpen(false)
    setRound(nextRound())
    const startedAt = Date.now()
    setNow(startedAt)
    setRun({ startedAt, endedAt: null, correctCount: 0, phase: "active" })
  }, [nextRound])

  // Kick off the first run as soon as the dataset is there to draw from.
  // Before that `pool` is empty, and after it `run` is set – so this fires
  // exactly once per page entry (restart is startRun called from the UI).
  useEffect(() => {
    if (loaded && run === null && pool.length > 0) startRun()
  }, [loaded, run, pool.length, startRun])

  // Correct answer: the counter ticks up and the next question appears
  // immediately – there is deliberately no per-question celebration.
  const advance = useCallback(() => {
    gradingRef.current = false
    setSelectedKey(null)
    setQuestionNumber((n) => n + 1)
    setRound(nextRound())
  }, [nextRound])

  const grade = (correct: boolean) => {
    const current = run
    if (current?.phase !== "active" || gradingRef.current) return
    gradingRef.current = true
    if (correct) {
      setRun({ ...current, correctCount: current.correctCount + 1 })
      advance()
      return
    }
    const endedAt = Date.now()
    const totalSeconds = Math.max(0, Math.round((endedAt - current.startedAt) / 1000))
    // Best effort: a lost score only costs a leaderboard entry, not the
    // results the student is looking at.
    biomoleculesApi
      .recordStreakResult({ kind, correctCount: current.correctCount, totalSeconds })
      .catch(() => {})
    setRun({ ...current, endedAt, phase: "failed" })
  }

  const selectOption = (key: string) => {
    if (!round || run?.phase !== "active") return
    const option = round.question.options.find((candidate) => candidate.key === key)
    if (!option) return
    if (!option.correct) setSelectedKey(key)
    grade(option.correct)
  }

  const submitOpenAnswer = (input: string) => {
    if (!round) return
    grade(isOpenAnswerCorrect(round.question, input))
  }

  const showResults = () => {
    setRun((current) => (current?.phase === "failed" ? { ...current, phase: "results" } : current))
  }

  // The live timer: ticks once a second while the run is active, freezes the
  // moment it fails (`endedAt` takes over as the displayed end).
  const active = run?.phase === "active"
  useEffect(() => {
    if (!active) return
    const interval = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [active])

  // Enter opens the results once the run has failed – the mistro input that
  // could have swallowed this keystroke is disabled by then.
  useEffect(() => {
    if (run?.phase !== "failed" || isReportDialogOpen) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Enter") {
        event.preventDefault()
        // Functional update keeps this listener free of extra dependencies.
        setRun((current) =>
          current?.phase === "failed" ? { ...current, phase: "results" } : current,
        )
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [run?.phase, isReportDialogOpen])

  if (!loaded) {
    return (
      <div className="mx-auto w-full max-w-2xl space-y-6">
        <Skeleton className="h-8 w-48 rounded-[4px]" />
        <Skeleton className="h-24 rounded-[4px]" />
      </div>
    )
  }

  // A store with nothing this mode can ask about (e.g. every category too
  // small for four-option questions – or, for Mistr, none with letter codes)
  // gets a friendly state instead of a run that can never serve a question.
  if (pool.length === 0) {
    return (
      <div className="mx-auto w-full max-w-2xl space-y-6">
        <BackLink href="/biomolekuly/test" label={streakStrings.resultsBackToModes} />
        <Card>
          <CardContent className="space-y-2 py-10 text-center">
            <p className="font-medium">{cs.biomolekuly.test.streakEmptyTitle}</p>
            <p className="text-sm text-muted-foreground">
              {cs.biomolekuly.test.streakEmptyDescription}
            </p>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (!run) {
    // The dataset is loaded and the start effect is about to fire – a single
    // frame at most; render nothing rather than flicker a skeleton again.
    return null
  }

  const failed = run.phase === "failed"
  const elapsedSeconds = Math.max(0, Math.floor(((run.endedAt ?? now) - run.startedAt) / 1000))

  if (run.phase === "results") {
    // Pace per attempted question, including the one that ended the run –
    // a 0-streak otherwise couldn't show a meaningful average.
    const secondsPerAnswer = elapsedSeconds / (run.correctCount + 1)
    return (
      <div className="space-y-6 max-w-lg">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {streakStrings.resultsTitle}
          </h1>
          <p className="text-muted-foreground text-sm">
            {master ? streakStrings.kindMaster : streakStrings.kindApprentice}
            {topicScope !== null && ` · ${topicNameOf(topicScope)}`}
          </p>
        </div>

        <Card>
          <CardContent className="space-y-4 pt-6">
            <div className="flex items-center gap-3">
              <Trophy className="size-8 text-amber-500" />
              <p className="text-xl font-semibold">
                {streakStrings.resultsCorrectCount.replace("{count}", String(run.correctCount))}
              </p>
            </div>

            <div className="grid grid-cols-2 gap-4 pt-2 border-t">
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">
                  {streakStrings.resultsTotalTime.replace("{time}", "")}
                </p>
                <p className="text-lg font-semibold tabular-nums">
                  {formatMinutesSeconds(elapsedSeconds)}
                </p>
              </div>
              <div>
                <p className="text-xs uppercase tracking-wide text-muted-foreground">
                  {streakStrings.resultsTimePerAnswer.replace("{time}", "")}
                </p>
                <p className="text-lg font-semibold tabular-nums">
                  {formatDecimalComma(secondsPerAnswer.toFixed(1))} s
                </p>
              </div>
            </div>
          </CardContent>
        </Card>

        <div className="flex flex-wrap gap-2">
          <Button onClick={startRun}>
            <RotateCcw className="size-4 mr-2" />
            {streakStrings.resultsTryAgain}
          </Button>
          <Button variant="outline" asChild>
            <Link to="/biomolekuly/test">
              <Target className="size-4 mr-2" />
              {streakStrings.resultsBackToModes}
            </Link>
          </Button>
        </div>
      </div>
    )
  }

  const question = round?.question
  if (!question || !round) {
    return null
  }
  const selectedOption = question.options.find((option) => option.key === selectedKey)
  const correctOption = question.options.find((option) => option.correct)
  const autopsy =
    failed && !master
      ? autopsyPairFor(question, selectedOption, correctOption, round.config.molecules)
      : null
  const hasStructureOptions = question.options.some((option) => option.display === "structure")
  const wideStructureOptions = !master && !autopsy && hasStructureOptions
  const readingWidth = wideStructureOptions ? "mx-auto w-full max-w-2xl" : undefined

  // The dialog collects only the message; this callback freezes the snapshot
  // of the question on screen (the streak serves one at a time) and posts it.
  const reportQuestion = async (message: string) => {
    if (!question.uid) {
      throw new Error(cs.student.reportError)
    }
    await biomoleculeReportsApi.reportQuestion({
      questionUid: question.uid,
      scopeSlug: round.scopeSlug,
      message,
      snapshot: snapshotOfQuestion(question, {
        scopeSlug: round.scopeSlug,
        molecules: round.config.molecules,
        // A correct answer advances immediately, so the question on screen is
        // either unanswered (null) or the run-ending wrong one (false).
        answeredCorrect: failed ? false : null,
      }),
    })
  }

  return (
    <div
      className={cn("mx-auto w-full space-y-6", wideStructureOptions ? "max-w-5xl" : "max-w-2xl")}
    >
      <div className={readingWidth}>
        <BackLink href="/biomolekuly/test" label={streakStrings.resultsBackToModes} />
      </div>

      <div className={cn("flex items-start justify-between gap-4", readingWidth)}>
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {streakStrings.activeTitle}
          </h1>
          {topicScope !== null && (
            <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
              {topicNameOf(topicScope)}
            </p>
          )}
          <p className="text-muted-foreground text-sm" aria-live="polite">
            {streakStrings.correctSoFar.replace("{count}", String(run.correctCount))}
          </p>
        </div>
        <div className="text-right">
          <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground flex items-center gap-1 justify-end">
            <Timer className="size-3" />
            {streakStrings.elapsedTime}
          </p>
          <p className="text-lg font-semibold tabular-nums">
            {formatMinutesSeconds(elapsedSeconds)}
          </p>
        </div>
      </div>

      <div className={cn("relative space-y-2 py-2 text-center", readingWidth)}>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setIsReportDialogOpen(true)}
          className="absolute right-0 top-0 h-8 w-8"
          title={cs.student.report}
          aria-label={cs.student.report}
        >
          <Flag className="size-4" />
        </Button>
        <TaskLabel>{quizStrings.types[question.type]}</TaskLabel>
        <PromptView prompt={question.prompt} monochrome={master} />
      </div>

      {master ? (
        <div className="relative space-y-2">
          <p className="text-center text-sm text-muted-foreground">{answerInstruction(question)}</p>
          <OpenAnswerForm
            key={`${runId}-${questionNumber}`}
            answered={failed}
            verdict={failed ? "incorrect" : null}
            onSubmit={submitOpenAnswer}
          />
        </div>
      ) : autopsy ? (
        <StructureAutopsy
          selected={autopsy.selected}
          correct={autopsy.correct}
          selectedName={optionLabel(round.config.molecules, autopsy.selected)}
          correctName={optionLabel(round.config.molecules, autopsy.correct)}
          differenceColours={autopsyUsesDifferenceColours(
            question,
            round.config.molecules,
            categories,
          )}
        />
      ) : (
        <QuizOptionGrid structures={hasStructureOptions}>
          {question.options.map((option, i) => (
            <OptionButton
              key={option.key}
              option={option}
              molecules={round.config.molecules}
              index={i}
              answered={failed}
              isSelected={option.key === selectedKey}
              monochrome={false}
              onSelect={() => selectOption(option.key)}
            />
          ))}
        </QuizOptionGrid>
      )}

      {failed && (
        <div
          className={cn("flex items-center justify-between gap-4", readingWidth)}
          aria-live="polite"
        >
          <div className="space-y-0.5">
            <p className="text-sm font-medium text-destructive">
              {run.correctCount === 0
                ? streakStrings.failedMessageImmediate
                : streakStrings.failedMessage}
            </p>
            {!master && selectedOption && !autopsy && (
              <p className="text-sm text-muted-foreground">
                {quizStrings.yourAnswerWas.replace(
                  "{answer}",
                  stripRichMarkup(optionLabel(round.config.molecules, selectedOption)),
                )}
              </p>
            )}
            {master && (
              <p className="text-sm text-muted-foreground">
                {quizStrings.correctAnswerWas.replace(
                  "{answer}",
                  stripRichMarkup(correctAnswerText(question, round.config.molecules)),
                )}
              </p>
            )}
          </div>
          <Button onClick={showResults}>
            <Trophy className="size-4 mr-2" />
            {streakStrings.viewResults}
          </Button>
        </div>
      )}

      <BiomoleculeReportQuestionDialog
        open={isReportDialogOpen}
        onOpenChange={setIsReportDialogOpen}
        onSubmit={reportQuestion}
      />
    </div>
  )
}
