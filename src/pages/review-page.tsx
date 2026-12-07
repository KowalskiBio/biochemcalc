import { CalendarClock, FlaskConical, Layers, RefreshCw, Repeat } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { Link } from "react-router-dom"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { allowedSections } from "@/hooks/use-section"
import { cs } from "@/i18n/cs"
import type { LearningReviewItem, LearningReviewSummary } from "@/lib/student-api"
import { studentApi } from "@/lib/student-api"
import type { PracticeTopic, Section } from "@/lib/types"
import { useAuthStore } from "@/stores/auth-store"
import { useBiomoleculeDataStore, useCategoryNames } from "@/stores/biomolecule-data-store"

const strings = cs.review

/** The calculations item key is one question template: `template:<uuid>`. */
function templateIdOf(item: LearningReviewItem): string | null {
  return item.itemKey.startsWith("template:") ? item.itemKey.slice("template:".length) : null
}

/** The biomolecules item key is one molecule: `molecule:<slug>`. */
function moleculeSlugOf(item: LearningReviewItem): string | null {
  return item.itemKey.startsWith("molecule:") ? item.itemKey.slice("molecule:".length) : null
}

/** The Leitner level, phrased for students: how long a correct answer buys. */
function intervalLabel(intervalDays: number): string {
  if (intervalDays <= 0) return strings.intervalSoon
  if (intervalDays === 1) return strings.intervalOneDay
  if (intervalDays <= 4) return strings.intervalDays.replace("{days}", String(intervalDays))
  if (intervalDays <= 8) return strings.intervalWeek
  return strings.intervalWeeks.replace("{weeks}", String(Math.round(intervalDays / 7)))
}

function DueMeta({ item }: { item: LearningReviewItem }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1">
        <CalendarClock className="size-3.5" strokeWidth={1.75} />
        {intervalLabel(item.intervalDays)}
      </span>
      {item.successStreak > 0 && (
        <span>{strings.streak.replace("{count}", String(item.successStreak))}</span>
      )}
    </div>
  )
}

/** One due calculations template: reopens it inside its topic's practice. */
function CalculationsDueCard({
  item,
  topic,
}: {
  item: LearningReviewItem
  topic: PracticeTopic | null
}) {
  const templateId = templateIdOf(item)
  const topicId = typeof item.context.topicId === "string" ? item.context.topicId : null
  const pointValue = typeof item.context.pointValue === "number" ? item.context.pointValue : null

  const params = new URLSearchParams()
  if (topicId) params.set("topic", topicId)
  if (pointValue !== null) params.set("difficulty", String(pointValue))
  if (templateId) params.set("template", templateId)
  const href = `/procvicovani?${params.toString()}`

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center justify-between gap-3 py-4">
        <div className="min-w-0 space-y-1">
          <p className="truncate font-medium">{topic?.name ?? strings.unknownTopic}</p>
          <DueMeta item={item} />
        </div>
        <Button asChild variant="outline" size="sm">
          <Link to={href}>{strings.practiceNow}</Link>
        </Button>
      </CardContent>
    </Card>
  )
}

/** Due molecules of one biomolecules category, reviewed in a biased session. */
function BiomoleculesDueCard({
  categorySlug,
  categoryName,
  items,
  moleculeNames,
}: {
  categorySlug: string
  categoryName: string
  items: LearningReviewItem[]
  moleculeNames: Map<string, string>
}) {
  const slugs = items
    .map((item) => moleculeSlugOf(item))
    .filter((slug): slug is string => slug !== null)
  const href = `/biomolekuly/${categorySlug}/procvicovani?due=${encodeURIComponent(slugs.join(","))}`

  return (
    <Card>
      <CardContent className="space-y-3 py-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="font-medium">{categoryName}</p>
          <Button asChild variant="outline" size="sm">
            <Link to={href}>{strings.practiceCategory}</Link>
          </Button>
        </div>
        <ul className="flex flex-wrap gap-1.5">
          {slugs.map((slug) => (
            <li key={slug}>
              <Badge variant="secondary">{moleculeNames.get(slug) ?? slug}</Badge>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  )
}

function ReviewSummaryChips({ summaries }: { summaries: LearningReviewSummary[] }) {
  if (summaries.length === 0) return null
  const total = summaries.reduce((sum, entry) => sum + entry.due, 0)
  const mastered = summaries.reduce((sum, entry) => sum + entry.mastered, 0)
  return (
    <div className="flex flex-wrap gap-2 text-sm">
      <Badge variant={total > 0 ? "default" : "secondary"}>
        {strings.dueCount.replace("{count}", String(total))}
      </Badge>
      {mastered > 0 && (
        <Badge variant="secondary">
          {strings.masteredCount.replace("{count}", String(mastered))}
        </Badge>
      )}
    </div>
  )
}

/** The student's cross-section mastery queue (`/opakovani`). */
export function ReviewPage() {
  const access = useAuthStore((s) => s.user?.sections ?? "calculations")
  // Memoized: `allowedSections` returns a fresh array, and an unstable
  // dependency here would refetch the topic list on every render.
  const allowed = useMemo(() => allowedSections(access), [access])

  const [items, setItems] = useState<LearningReviewItem[] | null>(null)
  const [summaries, setSummaries] = useState<LearningReviewSummary[] | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)
  const [topics, setTopics] = useState<PracticeTopic[]>([])
  const molecules = useBiomoleculeDataStore((s) => s.molecules)
  const categoryNameOf = useCategoryNames()

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadKey is the retry handle, not data
  useEffect(() => {
    let cancelled = false
    setLoadError(false)
    studentApi
      .reviewItems({ dueOnly: true })
      .then((loaded) => {
        if (!cancelled) setItems(loaded)
      })
      .catch(() => {
        // Keep `items` null so the error card shows instead of an empty queue.
        if (!cancelled) {
          setLoadError(true)
          setSummaries([])
        }
      })
    studentApi
      .reviewSummary()
      .then((loaded) => {
        if (!cancelled) setSummaries(loaded)
      })
      .catch(() => {
        if (!cancelled) setSummaries([])
      })
    return () => {
      cancelled = true
    }
  }, [reloadKey])

  useEffect(() => {
    if (!allowed.includes("calculations")) return
    let cancelled = false
    studentApi
      .topics()
      .then((loaded) => {
        if (!cancelled) setTopics(loaded)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [allowed])

  const topicById = useMemo(() => new Map(topics.map((topic) => [topic.id, topic])), [topics])
  const moleculeNames = useMemo(
    () => new Map(molecules.map((molecule) => [molecule.slug, molecule.name])),
    [molecules],
  )

  const bySection = useMemo(() => {
    const result: Record<Section, LearningReviewItem[]> = {
      calculations: [],
      biomolecules: [],
    }
    for (const item of items ?? []) {
      if (item.section === "calculations" || item.section === "biomolecules") {
        result[item.section].push(item)
      }
    }
    for (const list of Object.values(result)) {
      list.sort((a, b) => a.dueAt.localeCompare(b.dueAt))
    }
    return result
  }, [items])

  const biomoleculeGroups = useMemo(() => {
    const groups = new Map<string, LearningReviewItem[]>()
    for (const item of bySection.biomolecules) {
      const slug = typeof item.context.categorySlug === "string" ? item.context.categorySlug : null
      if (slug === null) continue
      const existing = groups.get(slug) ?? []
      existing.push(item)
      groups.set(slug, existing)
    }
    return [...groups.entries()]
  }, [bySection])

  const loading = items === null

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6">
      <div className="space-y-1">
        <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-muted-foreground">
          {strings.eyebrow}
        </p>
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-foreground">
          <Repeat className="size-6 text-primary" strokeWidth={1.75} />
          {strings.title}
        </h1>
        <p className="text-sm text-muted-foreground">{strings.description}</p>
      </div>

      {summaries !== null && <ReviewSummaryChips summaries={summaries} />}

      {loadError ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-8 text-center">
            <p className="font-medium text-destructive">{strings.loadError}</p>
            <Button variant="outline" size="sm" onClick={() => setReloadKey((key) => key + 1)}>
              <RefreshCw />
              {strings.retry}
            </Button>
          </CardContent>
        </Card>
      ) : loading ? (
        <div className="space-y-3">
          <Skeleton className="h-20 rounded-[4px]" />
          <Skeleton className="h-20 rounded-[4px]" />
        </div>
      ) : (
        <>
          {allowed.includes("calculations") && bySection.calculations.length > 0 && (
            <section className="space-y-3" aria-labelledby="review-calculations">
              <h2
                id="review-calculations"
                className="flex items-center gap-2 text-lg font-semibold tracking-tight text-foreground"
              >
                <FlaskConical className="size-5 text-primary" strokeWidth={1.75} />
                {strings.calculationsTitle}
              </h2>
              {bySection.calculations.map((item) => (
                <CalculationsDueCard
                  key={item.itemKey}
                  item={item}
                  topic={topicById.get(String(item.context.topicId ?? "")) ?? null}
                />
              ))}
            </section>
          )}

          {allowed.includes("biomolecules") && biomoleculeGroups.length > 0 && (
            <section className="space-y-3" aria-labelledby="review-biomolecules">
              <h2
                id="review-biomolecules"
                className="flex items-center gap-2 text-lg font-semibold tracking-tight text-foreground"
              >
                <Layers className="size-5 text-primary" strokeWidth={1.75} />
                {strings.biomoleculesTitle}
              </h2>
              {biomoleculeGroups.map(([categorySlug, group]) => (
                <BiomoleculesDueCard
                  key={categorySlug}
                  categorySlug={categorySlug}
                  categoryName={categoryNameOf(categorySlug)}
                  items={group}
                  moleculeNames={moleculeNames}
                />
              ))}
            </section>
          )}

          {bySection.calculations.length === 0 && biomoleculeGroups.length === 0 && (
            <Card>
              <CardContent className="flex items-center gap-3 py-8 text-center">
                <RefreshCw className="mx-auto size-5 text-muted-foreground" strokeWidth={1.75} />
                <div>
                  <p className="font-medium">{strings.emptyTitle}</p>
                  <p className="mt-1 text-sm text-muted-foreground">{strings.emptyHint}</p>
                </div>
              </CardContent>
            </Card>
          )}
        </>
      )}

      <p className="text-xs text-muted-foreground">{strings.scheduleHint}</p>
    </div>
  )
}
