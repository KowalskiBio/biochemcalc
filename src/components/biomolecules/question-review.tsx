import { RichText } from "@/components/ui/rich-text"
import { StructureView } from "@/components/ui/structure-view"
import { cs } from "@/i18n/cs"
import type { Biomolecule } from "@/lib/biomolecules-api"
import type { RecordedBiomoleculeAnswer } from "@/lib/learning/biomolecule-response-history"
import type { QuizPrompt, QuizQuestion } from "@/lib/molecules/quiz"
import { moleculeTraitFacts, type TraitFact, type TraitFactKind } from "@/lib/molecules/trait-facts"

const quizStrings = cs.biomolekuly.quiz
const detailStrings = cs.biomolekuly.detail

function lookup(map: object, value: string): string {
  return (map as Record<string, string>)[value] ?? value
}

function valueLabel(kind: TraitFactKind, value: string): string {
  switch (kind) {
    case "sideChain":
      return lookup(cs.biomolekuly.sideChainLabels, value)
    case "charge":
      return lookup(cs.biomolekuly.chargeLabels, value)
    case "polarity":
      return lookup(cs.biomolekuly.polarityLabels, value)
    case "ringSystem":
      return lookup(cs.biomolekuly.ringSystemLabels, value)
    case "anomer":
      return lookup(cs.biomolekuly.anomerLabels, value)
    case "ringForm":
      return lookup(cs.biomolekuly.ringFormLabels, value)
    case "deoxy":
      return lookup(cs.biomolekuly.deoxyLabels, value)
    case "essential":
      return detailStrings.yes
    default:
      return value
  }
}

function kindLabel(kind: TraitFactKind): string {
  switch (kind) {
    case "oneLetter":
      return cs.biomolekuly.manage.oneLetterLabel
    case "abbreviation":
      return detailStrings.abbreviationLabel
    case "sideChain":
      return detailStrings.sideChainLabel
    case "charge":
      return detailStrings.chargeLabel
    case "polarity":
      return detailStrings.polarityLabel
    case "ringSystem":
      return detailStrings.ringSystemLabel
    case "anomer":
      return detailStrings.anomerLabel
    case "ringForm":
      return detailStrings.ringFormLabel
    case "deoxy":
      return detailStrings.deoxyLabel
    case "essential":
      return detailStrings.essentialLabel
    case "pairsWith":
      return detailStrings.pairingLabel
  }
}

/** The molecule facts a student should take away after a wrong answer. */
export function TraitFacts({ facts }: { facts: TraitFact[] }) {
  if (facts.length === 0) return null
  return (
    <div className="space-y-1.5">
      <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
        {quizStrings.traitFactsTitle}
      </p>
      <dl className="grid gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr]">
        {facts.map((fact) => (
          <div key={`${fact.kind}-${fact.value}`} className="contents">
            <dt className="text-muted-foreground">{kindLabel(fact.kind)}</dt>
            <dd className="font-medium">{valueLabel(fact.kind, fact.value)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

function PromptSummary({ prompt }: { prompt: QuizPrompt }) {
  if (prompt.kind === "structure" && prompt.smiles) {
    return (
      <StructureView
        smiles={prompt.smiles}
        projection={prompt.projection}
        haworth={prompt.haworth ?? true}
        fischer={prompt.fischer ?? true}
        orientationDeg={prompt.orientationDeg}
        size={140}
        title={quizStrings.promptStructureLabel}
      />
    )
  }
  if (prompt.kind === "letter") {
    return <p className="font-mono text-xl font-semibold tracking-tight">{prompt.text}</p>
  }
  if (prompt.kind === "characteristic") {
    return (
      <p className="font-medium">
        {prompt.predicate
          ? (quizStrings.characteristicPrompts[prompt.predicate] ?? prompt.text)
          : prompt.text}
      </p>
    )
  }
  return (
    <p className="font-medium">
      <RichText text={prompt.text} />
    </p>
  )
}

function answerText(
  question: QuizQuestion,
  key: string | null,
  molecules: readonly Biomolecule[],
): string {
  const option = question.options.find((candidate) => candidate.key === key)
  const targetId = option?.moleculeId ?? question.targetId
  const molecule = molecules.find((candidate) => candidate.slug === targetId)
  if (option?.display === "letter") return molecule?.traits.oneLetter ?? option.key
  return molecule?.name ?? option?.key ?? key ?? "—"
}

export function ReviewedQuestion({
  recorded,
  molecules,
}: {
  recorded: RecordedBiomoleculeAnswer
  molecules: readonly Biomolecule[]
}) {
  const correctKey = recorded.question.options.find((option) => option.correct)?.key ?? null
  const target = molecules.find((molecule) => molecule.slug === recorded.question.targetId)
  const facts = moleculeTraitFacts(target, molecules)
  const selectedText = answerText(recorded.question, recorded.selectedKey, molecules)
  const correctText = answerText(recorded.question, correctKey, molecules)

  return (
    <div className="space-y-3">
      <div className="space-y-1">
        <p className="font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground">
          {quizStrings.types[recorded.question.type]}
        </p>
        <PromptSummary prompt={recorded.question.prompt} />
      </div>
      <div className="grid gap-2 text-sm sm:grid-cols-2">
        <p className="rounded-[4px] border border-destructive/40 bg-destructive/5 px-3 py-2">
          <span className="block text-xs text-muted-foreground">{quizStrings.yourAnswer}</span>
          <span className="font-medium text-destructive">{selectedText}</span>
        </p>
        <p className="rounded-[4px] border border-accent/40 bg-accent/5 px-3 py-2">
          <span className="block text-xs text-muted-foreground">
            {quizStrings.correctAnswerLabel}
          </span>
          <span className="font-medium text-accent">{correctText}</span>
        </p>
      </div>
      <TraitFacts facts={facts} />
    </div>
  )
}

/** All wrong answers from one session, openable one at a time. */
export function MissedQuestionReview({
  answers,
  molecules,
}: {
  answers: readonly RecordedBiomoleculeAnswer[]
  molecules: readonly Biomolecule[]
}) {
  const missed = answers.filter((answer) => !answer.correct)
  if (missed.length === 0) {
    return <p className="text-sm text-muted-foreground">{quizStrings.noMistakes}</p>
  }
  return (
    <div className="space-y-2">
      {missed.map((recorded, index) => (
        <details key={recorded.question.uid ?? index} className="rounded-[4px] border px-3 py-2">
          <summary className="cursor-pointer text-sm font-medium">
            {quizStrings.missedQuestion
              .replace("{index}", String(index + 1))
              .replace("{type}", quizStrings.types[recorded.question.type])}
          </summary>
          <div className="pt-3">
            <ReviewedQuestion recorded={recorded} molecules={molecules} />
          </div>
        </details>
      ))}
    </div>
  )
}
