import { ArrowUpDown, Pencil, Plus, Search, Trash2, X } from "lucide-react"
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useState } from "react"
import { Link, Navigate, useNavigate, useParams, useSearchParams } from "react-router-dom"

import { ReorderDialog } from "@/components/biomolecules/reorder-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ConfirmDialog } from "@/components/ui/confirm-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ProjectionView } from "@/components/ui/projection-view"
import { RichText } from "@/components/ui/rich-text"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { StructureView } from "@/components/ui/structure-view"
import { Textarea } from "@/components/ui/textarea"
import { useTeacherView } from "@/hooks/use-teacher-view"
import { useToast } from "@/hooks/use-toast"
import { cs } from "@/i18n/cs"
import { ApiError } from "@/lib/api"
import type {
  Biomolecule,
  BiomoleculeCategoryInfo,
  BiomoleculeTopicInfo,
  BiomoleculeTraits,
  CategoryField,
} from "@/lib/biomolecules-api"
import { moleculeAliases, moleculeFacts, TRAIT, traitOf } from "@/lib/molecules"
import {
  generatableQuizTypes,
  getCategoryQuizConfig,
  type QuizQuestionType,
} from "@/lib/molecules/quiz"
import { type ProjectionSpec, parseProjection } from "@/lib/molecules/render/projection"
import { stripRichMarkup } from "@/lib/rich-text"
import { cn } from "@/lib/utils"
import {
  builtInCategoryText,
  builtInTopicText,
  useBiomoleculeDataLoaded,
  useBiomoleculeDataStore,
  useCategoryDescriptions,
  useCategoryMolecules,
  useCategoryNames,
  useMoleculeCategories,
  useMoleculeCategory,
  useMoleculeTopics,
  useTopicText,
} from "@/stores/biomolecule-data-store"

const quizStrings = cs.biomolekuly.quiz
const manage = cs.biomolekuly.manage

function moleculeCountLabel(count: number): string {
  return cs.biomolekuly.categoryCount.replace("{count}", String(count))
}

const FOCUS_RING_CLASS =
  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"

/** Radix Select can't use an empty string as a value – sentinel for "no topic". */
const NO_TOPIC_VALUE = "none"

/** Which display/management variant a category uses (protected slugs). */
type CategoryKind = "aminoAcids" | "nitrogenBases" | "custom"

function categoryKind(categoryId: string): CategoryKind {
  // The special (Sec, Pyl) category shares its kind with amino acids: same
  // traits vocabulary, same one-letter code-line, same polarity-hidden UI.
  if (categoryId === "aminokyseliny" || categoryId === "specialni-aminokyseliny") {
    return "aminoAcids"
  }
  if (categoryId === "dusikate-baze") return "nitrogenBases"
  return "custom"
}

/** One hub section: a topic (or `null` = the ungrouped "Ostatní" row) + its categories. */
interface HubSection {
  topic: BiomoleculeTopicInfo | null
  categories: BiomoleculeCategoryInfo[]
}

/** The category a student last opened, so returning to the library lands there. */
const LAST_CATEGORY_KEY = "biomolecules:lastCategory"

function readLastCategory(): string | null {
  try {
    return sessionStorage.getItem(LAST_CATEGORY_KEY)
  } catch {
    return null
  }
}

function rememberCategory(slug: string) {
  try {
    sessionStorage.setItem(LAST_CATEGORY_KEY, slug)
  } catch {
    // Private mode without storage: the library just opens the first category.
  }
}

/** Case- and diacritics-insensitive form for the library search. */
function searchKey(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
}

function moleculeSearchText(molecule: Biomolecule): string {
  return searchKey(
    [
      stripRichMarkup(molecule.name),
      ...moleculeAliases(molecule).map(stripRichMarkup),
      traitOf(molecule, TRAIT.abbreviation) ?? "",
      traitOf(molecule, TRAIT.oneLetter) ?? "",
    ].join("\n"),
  )
}

/**
 * The molecule library as two panes: topics and their categories pinned on
 * the left, the open category (or search results across every category) on
 * the right. `/biomolekuly` opens the last-viewed category, else the first;
 * `/biomolekuly/:categoryId` opens that one – switching categories never
 * leaves the page. On narrow screens the list collapses into a picker.
 * Teachers manage topics from the list (edit/delete icons, new category)
 * and from the header (order, new topic).
 */
export function BiomoleculesPage() {
  const { categoryId } = useParams<{ categoryId?: string }>()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const { toast } = useToast()
  const isTeacher = useTeacherView()
  const categories = useMoleculeCategories()
  const topics = useMoleculeTopics()
  const loaded = useBiomoleculeDataLoaded()
  const allMolecules = useBiomoleculeDataStore((s) => s.molecules)
  const nameOf = useCategoryNames()
  const { nameOf: topicNameOf } = useTopicText()
  const deleteTopic = useBiomoleculeDataStore((s) => s.deleteTopic)
  const reorderTopics = useBiomoleculeDataStore((s) => s.reorderTopics)
  const reorderCategories = useBiomoleculeDataStore((s) => s.reorderCategories)
  const [reordering, setReordering] = useState<"topics" | "categories" | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [topicFormOpen, setTopicFormOpen] = useState(false)
  const [editingTopic, setEditingTopic] = useState<BiomoleculeTopicInfo | null>(null)
  const [deletingTopic, setDeletingTopic] = useState<BiomoleculeTopicInfo | null>(null)
  const [topicDeleting, setTopicDeleting] = useState(false)

  const query = searchParams.get("hledat") ?? ""
  const setQuery = (next: string) => {
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current)
        if (next) params.set("hledat", next)
        else params.delete("hledat")
        return params
      },
      { replace: true },
    )
  }

  // The hub-level practice link applies only while some category can actually
  // generate questions. Students only: TeacherRoutes has no
  // /biomolekuly/procvicovani route, so teachers keep the per-category link.
  const anyQuizTypes = useMemo(
    () =>
      categories.some((category) => {
        const config = getCategoryQuizConfig(
          category.slug,
          allMolecules.filter((molecule) => molecule.categorySlug === category.slug),
        )
        return (
          config !== undefined &&
          generatableQuizTypes(config.molecules, config.characteristics).length > 0
        )
      }),
    [categories, allMolecules],
  )

  // Group categories under their topic, keeping the server's topic order. A
  // category pointing at a topic that isn't in the payload lands in "Ostatní".
  const sections = useMemo(() => {
    const byTopic = new Map<string, BiomoleculeCategoryInfo[]>()
    const ungrouped: BiomoleculeCategoryInfo[] = []
    for (const category of categories) {
      const bucket = category.topicSlug ? byTopic.get(category.topicSlug) : undefined
      if (bucket) {
        bucket.push(category)
      } else if (category.topicSlug && topics.some((topic) => topic.slug === category.topicSlug)) {
        byTopic.set(category.topicSlug, [category])
      } else {
        ungrouped.push(category)
      }
    }
    const grouped: HubSection[] = topics.map((topic) => ({
      topic,
      categories: byTopic.get(topic.slug) ?? [],
    }))
    if (ungrouped.length > 0) grouped.push({ topic: null, categories: ungrouped })
    return grouped
  }, [categories, topics])

  // Students skip empty topics; teachers see them so they can manage.
  const visibleSections = sections.filter(
    (section) => section.categories.length > 0 || (isTeacher && section.topic !== null),
  )
  // Categories in list order – the default pick is the first one shown.
  const orderedCategories = visibleSections.flatMap((section) => section.categories)

  // Sections for the category reorder dialog: the hub grouping minus empty
  // topics. Moves stay inside a topic; the dialog concatenates on save, so
  // ungrouped categories ("Ostatní") end up last, matching the list.
  const categoryReorderSections = useMemo(
    () =>
      sections
        .filter((section) => section.categories.length > 0)
        .map((section) => ({
          title: section.topic ? topicNameOf(section.topic.slug) : cs.biomolekuly.noTopic,
          items: section.categories.map((category) => ({
            id: category.slug,
            label: nameOf(category.slug),
          })),
        })),
    [sections, topicNameOf, nameOf],
  )

  const activeCategory = categoryId
    ? categories.find((category) => category.slug === categoryId)
    : undefined

  useEffect(() => {
    if (activeCategory) rememberCategory(activeCategory.slug)
  }, [activeCategory])

  const searchKeyText = searchKey(query.trim())
  const searchGroups = useMemo(() => {
    if (!searchKeyText) return null
    return orderedCategories
      .map((category) => ({
        category,
        molecules: allMolecules
          .filter((molecule) => molecule.categorySlug === category.slug)
          .filter((molecule) => moleculeSearchText(molecule).includes(searchKeyText))
          .sort((a, b) => a.position - b.position),
      }))
      .filter((group) => group.molecules.length > 0)
  }, [searchKeyText, orderedCategories, allMolecules])

  const handleDeleteTopic = async () => {
    if (!deletingTopic || topicDeleting) return
    try {
      setTopicDeleting(true)
      await deleteTopic(deletingTopic.slug)
      setDeletingTopic(null)
      toast({ title: manage.deleteSuccess })
    } catch (err) {
      const message = err instanceof ApiError ? err.message : String(err)
      toast({ title: manage.deleteError, description: message, variant: "destructive" })
    } finally {
      setTopicDeleting(false)
    }
  }

  // `/biomolekuly` (or a slug that no longer exists, once the data is in)
  // opens the remembered category, else the first one in the list. A
  // search keeps its query across the redirect.
  if (loaded && !activeCategory && orderedCategories.length > 0) {
    const remembered = readLastCategory()
    const target =
      orderedCategories.find((category) => category.slug === remembered) ?? orderedCategories[0]
    return (
      <Navigate
        to={{ pathname: `/biomolekuly/${target.slug}`, search: searchParams.toString() }}
        replace
      />
    )
  }

  const openCategory = (slug: string) => {
    navigate(`/biomolekuly/${slug}`)
  }

  const listProps = {
    sections: visibleSections,
    activeSlug: searchGroups ? null : (activeCategory?.slug ?? null),
    onPick: openCategory,
    onEditTopic: (topic: BiomoleculeTopicInfo) => {
      setEditingTopic(topic)
      setTopicFormOpen(true)
    },
    onDeleteTopic: setDeletingTopic,
    onAddCategory: () => setCreateOpen(true),
  }

  return (
    <div className="space-y-5">
      {/* Page header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">
            {cs.biomolekuly.title}
          </h1>
          <p className="text-sm text-muted-foreground mt-1">{cs.biomolekuly.pageDescription}</p>
        </div>
        <div className="flex w-full flex-wrap items-center justify-end gap-2 sm:w-auto">
          <div className="relative w-full sm:w-72">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              strokeWidth={1.75}
            />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery("")
              }}
              placeholder={cs.biomolekuly.searchPlaceholder}
              aria-label={cs.biomolekuly.searchPlaceholder}
              className="pl-9"
            />
          </div>
          {isTeacher && (
            <>
              {topics.length > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setReordering("topics")}
                >
                  <ArrowUpDown className="size-4 mr-1.5" strokeWidth={1.75} />
                  {manage.reorderTopics}
                </Button>
              )}
              {categories.length > 1 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setReordering("categories")}
                >
                  <ArrowUpDown className="size-4 mr-1.5" strokeWidth={1.75} />
                  {manage.reorderCategories}
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setEditingTopic(null)
                  setTopicFormOpen(true)
                }}
              >
                <Plus className="size-4 mr-1.5" strokeWidth={1.75} />
                {cs.biomolekuly.newTopic}
              </Button>
            </>
          )}
          {!isTeacher && anyQuizTypes && (
            <Button asChild size="sm" className="shrink-0">
              <Link to="/biomolekuly/procvicovani">{quizStrings.practice}</Link>
            </Button>
          )}
        </div>
      </div>

      <div className="grid items-start gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* Wide screens: the pinned list. Narrow: a picker above the content. */}
        <div className="hidden lg:block lg:sticky lg:top-4">
          {!loaded && categories.length === 0 ? (
            <Skeleton className="h-96 rounded-[4px]" />
          ) : (
            <CategoryList {...listProps} />
          )}
        </div>
        <div className="lg:hidden">
          <CategoryPicker {...listProps} />
        </div>

        <div className="min-w-0">
          {searchGroups ? (
            <SearchResults
              query={query.trim()}
              groups={searchGroups}
              onClear={() => setQuery("")}
            />
          ) : activeCategory ? (
            <CategoryPanel categoryId={activeCategory.slug} />
          ) : loaded ? (
            <div className="rounded-[4px] border border-dashed px-6 py-12 text-center">
              <p className="font-medium">{cs.biomolekuly.emptyLibrary}</p>
              {isTeacher && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-4"
                  onClick={() => setCreateOpen(true)}
                >
                  <Plus className="size-4 mr-1.5" strokeWidth={1.75} />
                  {manage.addCategory}
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-4">
              <Skeleton className="h-8 w-48 rounded-[4px]" />
              <Skeleton className="h-64 rounded-[4px]" />
            </div>
          )}
        </div>
      </div>

      <CreateCategoryDialog open={createOpen} onOpenChange={setCreateOpen} />
      <TopicFormDialog open={topicFormOpen} onOpenChange={setTopicFormOpen} topic={editingTopic} />
      <ReorderDialog
        open={reordering === "topics"}
        onOpenChange={(open) => !open && setReordering(null)}
        title={manage.reorderTopics}
        items={topics.map((topic) => ({ id: topic.slug, label: topicNameOf(topic.slug) }))}
        onSave={reorderTopics}
      />
      <ReorderDialog
        open={reordering === "categories"}
        onOpenChange={(open) => !open && setReordering(null)}
        title={manage.reorderCategories}
        sections={categoryReorderSections}
        onSave={reorderCategories}
      />
      <ConfirmDialog
        open={deletingTopic !== null}
        onOpenChange={(open) => {
          if (!open) setDeletingTopic(null)
        }}
        title={cs.biomolekuly.deleteTopic}
        description={cs.biomolekuly.deleteTopicConfirm}
        confirmLabel={manage.deleteAction}
        cancelLabel={manage.cancelAction}
        onConfirm={() => void handleDeleteTopic()}
      />
    </div>
  )
}

interface CategoryListProps {
  sections: HubSection[]
  activeSlug: string | null
  onPick: (slug: string) => void
  onEditTopic: (topic: BiomoleculeTopicInfo) => void
  onDeleteTopic: (topic: BiomoleculeTopicInfo) => void
  onAddCategory: () => void
}

/**
 * The library's left pane: every topic as a small heading over its
 * categories, each with its molecule count. It keeps its own scroll, so a
 * long list never pushes the molecules away. Teachers get edit/delete icons
 * on topic headings and a new-category row at the end.
 */
function CategoryList({
  sections,
  activeSlug,
  onPick,
  onEditTopic,
  onDeleteTopic,
  onAddCategory,
}: CategoryListProps) {
  const isTeacher = useTeacherView()
  const nameOf = useCategoryNames()
  const { nameOf: topicNameOf, descriptionOf: topicDescriptionOf } = useTopicText()

  return (
    <nav
      aria-label={cs.biomolekuly.categoriesLabel}
      className="max-h-[calc(100vh-2rem)] overflow-y-auto rounded-[4px] border bg-card py-2"
    >
      {sections.map((section) => (
        <div key={section.topic?.slug ?? "no-topic"} className="py-1">
          <div className="group flex items-center gap-1 px-3 pb-1 pt-1.5">
            <p
              className="min-w-0 flex-1 truncate font-mono text-[10px] uppercase tracking-[0.18em] text-muted-foreground"
              title={
                section.topic ? topicDescriptionOf(section.topic.slug) || undefined : undefined
              }
            >
              {section.topic ? topicNameOf(section.topic.slug) : cs.biomolekuly.noTopic}
            </p>
            {isTeacher && section.topic && (
              <span className="flex shrink-0 items-center opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover:opacity-100">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={cs.biomolekuly.editTopic}
                  className="size-6 text-muted-foreground hover:text-foreground"
                  onClick={() => section.topic && onEditTopic(section.topic)}
                >
                  <Pencil className="size-3" strokeWidth={1.75} />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={cs.biomolekuly.deleteTopic}
                  className="size-6 text-muted-foreground hover:text-destructive"
                  onClick={() => section.topic && onDeleteTopic(section.topic)}
                >
                  <Trash2 className="size-3" strokeWidth={1.75} />
                </Button>
              </span>
            )}
          </div>
          {section.categories.length === 0 && (
            <p className="px-3 py-1 text-xs text-muted-foreground">{cs.biomolekuly.topicEmpty}</p>
          )}
          {section.categories.map((category) => {
            const active = category.slug === activeSlug
            return (
              <button
                key={category.slug}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onPick(category.slug)}
                className={cn(
                  "flex w-full items-center gap-2 border-l-2 px-3 py-1.5 text-left text-[13px]",
                  "transition-colors duration-150",
                  FOCUS_RING_CLASS,
                  active
                    ? "border-primary bg-primary/10 font-medium text-primary"
                    : "border-transparent hover:bg-primary/5",
                )}
              >
                <span className="min-w-0 flex-1 truncate" title={nameOf(category.slug)}>
                  {nameOf(category.slug)}
                </span>
                <span className="font-mono tabular text-[11px] text-muted-foreground">
                  {category.moleculeCount}
                </span>
              </button>
            )
          })}
        </div>
      ))}
      {isTeacher && (
        <div className="border-t px-2 pt-2 mt-1">
          <button
            type="button"
            onClick={onAddCategory}
            className={cn(
              "flex w-full items-center gap-2 rounded-[4px] px-2 py-1.5 text-left text-[13px] text-muted-foreground",
              "transition-colors duration-150 hover:bg-primary/5 hover:text-foreground",
              FOCUS_RING_CLASS,
            )}
          >
            <Plus className="size-3.5" strokeWidth={1.75} />
            {manage.addCategory}
          </button>
        </div>
      )}
    </nav>
  )
}

/** Narrow screens: the same list as a grouped picker above the content. */
function CategoryPicker({ sections, activeSlug, onPick, onAddCategory }: CategoryListProps) {
  const isTeacher = useTeacherView()
  const nameOf = useCategoryNames()
  const { nameOf: topicNameOf } = useTopicText()
  const withCategories = sections.filter((section) => section.categories.length > 0)
  if (withCategories.length === 0 && !isTeacher) return null
  return (
    <div className="flex gap-2">
      <Select value={activeSlug ?? ""} onValueChange={onPick}>
        <SelectTrigger aria-label={cs.biomolekuly.categoriesLabel} className="flex-1">
          <SelectValue placeholder={cs.biomolekuly.pickCategory} />
        </SelectTrigger>
        <SelectContent>
          {withCategories.map((section) => (
            <SelectGroup key={section.topic?.slug ?? "no-topic"}>
              <SelectLabel>
                {section.topic ? topicNameOf(section.topic.slug) : cs.biomolekuly.noTopic}
              </SelectLabel>
              {section.categories.map((category) => (
                <SelectItem key={category.slug} value={category.slug}>
                  {nameOf(category.slug)} · {category.moleculeCount}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
      {isTeacher && (
        <Button type="button" variant="outline" onClick={onAddCategory}>
          <Plus className="size-4" strokeWidth={1.75} />
          <span className="sr-only">{manage.addCategory}</span>
        </Button>
      )}
    </div>
  )
}

/**
 * Search results across the whole library, one block per category (in list
 * order) so each molecule keeps its category's card layout and detail
 * dialog.
 */
function SearchResults({
  query,
  groups,
  onClear,
}: {
  query: string
  groups: { category: BiomoleculeCategoryInfo; molecules: Biomolecule[] }[]
  onClear: () => void
}) {
  const nameOf = useCategoryNames()
  const total = groups.reduce((sum, group) => sum + group.molecules.length, 0)
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">
            {cs.biomolekuly.searchResultsTitle.replace("{query}", query)}
          </h2>
          <p className="text-sm text-muted-foreground">
            {total === 0
              ? cs.biomolekuly.searchNoResults
              : cs.biomolekuly.searchResultsCount
                  .replace("{count}", String(total))
                  .replace("{categories}", String(groups.length))}
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onClear}>
          <X className="size-4 mr-1.5" strokeWidth={1.75} />
          {cs.biomolekuly.searchClear}
        </Button>
      </div>
      {groups.map(({ category, molecules }) => {
        const kind = categoryKind(category.slug)
        return (
          <section key={category.slug} className="space-y-3">
            <h3 className="flex items-baseline gap-2 font-mono text-[11px] uppercase tracking-[0.18em] text-muted-foreground">
              <Link
                to={`/biomolekuly/${category.slug}`}
                className={cn("rounded-[2px] hover:text-foreground", FOCUS_RING_CLASS)}
              >
                {nameOf(category.slug)}
              </Link>
              <span className="tabular">{molecules.length}</span>
            </h3>
            <MoleculeBrowser
              categoryId={category.slug}
              kind={kind}
              molecules={molecules}
              bits={bitsFor(kind)}
            />
          </section>
        )
      })}
    </div>
  )
}

/** Teacher's topic create/edit dialog. `topic === null` = create mode. */
function TopicFormDialog({
  open,
  onOpenChange,
  topic,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  topic: BiomoleculeTopicInfo | null
}) {
  const { toast } = useToast()
  const createTopic = useBiomoleculeDataStore((s) => s.createTopic)
  const updateTopicMeta = useBiomoleculeDataStore((s) => s.updateTopicMeta)
  const { nameOf, descriptionOf } = useTopicText()
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    // Prefill from the displayed text, so a built-in's cs fallback is the draft.
    setName(topic ? nameOf(topic.slug) : "")
    setDescription(topic ? descriptionOf(topic.slug) : "")
  }, [open, topic, nameOf, descriptionOf])

  const handleSubmit = async () => {
    const trimmed = name.trim()
    if (!trimmed || saving) return
    const trimmedDescription = description.trim()
    try {
      setSaving(true)
      if (topic) {
        // Only write what changed; typing the built-in cs text back clears
        // the DB override, like the category header's inline edit.
        if (trimmed !== nameOf(topic.slug)) {
          await updateTopicMeta(
            topic.slug,
            "name",
            trimmed === builtInTopicText(topic.slug, "name") ? undefined : trimmed,
          )
        }
        if (trimmedDescription !== descriptionOf(topic.slug)) {
          await updateTopicMeta(
            topic.slug,
            "description",
            !trimmedDescription ||
              trimmedDescription === builtInTopicText(topic.slug, "description")
              ? undefined
              : trimmedDescription,
          )
        }
        toast({ title: manage.saveSuccess })
      } else {
        await createTopic(trimmed, trimmedDescription || undefined)
        toast({ title: cs.biomolekuly.createTopicSuccess })
      }
      onOpenChange(false)
    } catch (err) {
      const message = err instanceof ApiError ? err.message : String(err)
      toast({
        title: topic ? manage.saveError : manage.createError,
        description: message,
        variant: "destructive",
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{topic ? cs.biomolekuly.editTopic : cs.biomolekuly.newTopic}</DialogTitle>
          <DialogDescription>
            {topic ? cs.biomolekuly.editTopicDescription : cs.biomolekuly.newTopicDescription}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="topic-name">{cs.biomolekuly.topicNameLabel}</Label>
            <Input
              id="topic-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={cs.biomolekuly.topicNamePlaceholder}
              maxLength={80}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSubmit()
              }}
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="topic-description">{cs.biomolekuly.topicDescriptionLabel}</Label>
            <Input
              id="topic-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={cs.biomolekuly.topicDescriptionPlaceholder}
              maxLength={300}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {manage.cancelAction}
            </Button>
            <Button onClick={() => void handleSubmit()} disabled={!name.trim() || saving}>
              {topic ? cs.common.save : cs.biomolekuly.createTopic}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Teacher's new-category dialog. The server derives the slug from the name. */
function CreateCategoryDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const { toast } = useToast()
  const navigate = useNavigate()
  const createCategory = useBiomoleculeDataStore((s) => s.createCategory)
  const topics = useMoleculeTopics()
  const { nameOf: topicNameOf } = useTopicText()
  const [name, setName] = useState("")
  const [description, setDescription] = useState("")
  const [topicSlug, setTopicSlug] = useState(NO_TOPIC_VALUE)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (open) {
      setName("")
      setDescription("")
      setTopicSlug(NO_TOPIC_VALUE)
    }
  }, [open])

  const handleSubmit = async () => {
    const trimmed = name.trim()
    if (!trimmed || saving) return
    try {
      setSaving(true)
      const data = await createCategory(
        trimmed,
        description.trim() || null,
        topicSlug === NO_TOPIC_VALUE ? undefined : topicSlug,
      )
      setCreateOpenSafe(false)
      toast({ title: manage.createCategorySuccess })
      const created = data.categories.find((category) => category.name === trimmed)
      if (created) navigate(`/biomolekuly/${created.slug}`)
    } catch (err) {
      const message = err instanceof ApiError ? err.message : String(err)
      toast({ title: manage.createError, description: message, variant: "destructive" })
    } finally {
      setSaving(false)
    }
  }

  const setCreateOpenSafe = onOpenChange

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{manage.addCategoryTitle}</DialogTitle>
          <DialogDescription>{manage.addCategoryDescription}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="new-category-name">{manage.categoryNameLabel}</Label>
            <Input
              id="new-category-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={manage.categoryNamePlaceholder}
              maxLength={80}
              onKeyDown={(e) => {
                if (e.key === "Enter") void handleSubmit()
              }}
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="new-category-description">{manage.categoryDescriptionLabel}</Label>
            <Input
              id="new-category-description"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={manage.categoryDescriptionPlaceholder}
              maxLength={300}
            />
          </div>
          {topics.length > 0 && (
            <div className="space-y-2">
              <Label>{cs.biomolekuly.topicLabel}</Label>
              <Select value={topicSlug} onValueChange={setTopicSlug}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_TOPIC_VALUE}>{cs.biomolekuly.noTopic}</SelectItem>
                  {topics.map((topic) => (
                    <SelectItem key={topic.slug} value={topic.slug}>
                      {topicNameOf(topic.slug)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {manage.cancelAction}
            </Button>
            <Button onClick={() => void handleSubmit()} disabled={!name.trim() || saving}>
              {manage.createCategory}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** One label/value row in the molecule detail dialog. */
interface DetailRow {
  label: string
  value: ReactNode
  valueClassName?: string
}

/**
 * Per-kind display bits fed into the shared grid/card/dialog below. Every
 * bit sees plain `Biomolecule`s and reads traits, so a teacher-made category
 * works through the generic record.
 */
interface CategoryBits {
  /** Mono micro-line under the card name ("A · Ala", "T"). */
  cardCodeLine: (molecule: Biomolecule) => string
  /** Chips pinned to the bottom of the card; omit for a leaner card. */
  cardBadges?: (molecule: Biomolecule) => ReactNode
  /** Subtitle under the molecule name in the detail dialog. */
  dialogDescription: (molecule: Biomolecule) => ReactNode
  /** Meta rows in the detail dialog, above the facts list. */
  detailRows: (molecule: Biomolecule, molecules?: Biomolecule[]) => DetailRow[]
}

const labels = cs.biomolekuly

function codeLine(molecule: Biomolecule, withOneLetter: boolean): string {
  const oneLetter = traitOf(molecule, TRAIT.oneLetter)
  const abbreviation = traitOf(molecule, TRAIT.abbreviation)
  if (withOneLetter && oneLetter) {
    return abbreviation ? `${oneLetter} · ${abbreviation}` : oneLetter
  }
  return abbreviation ?? oneLetter ?? ""
}

function monoRow(label: string, value: string): DetailRow {
  return { label, value: <span className="font-mono tabular">{value}</span> }
}

function labelRow(label: string, value: ReactNode): DetailRow {
  return { label, value }
}

/** Comma-separated teacher names, each rendered through <RichText/>. */
function richNamesValue(names: string[]): ReactNode {
  return names.map((name, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: names are positional display fragments
    <Fragment key={index}>
      {index > 0 ? ", " : null}
      <RichText text={name} />
    </Fragment>
  ))
}

function essentialRow(molecule: Biomolecule): DetailRow {
  const essential = traitOf(molecule, TRAIT.essential) === "true"
  return {
    label: labels.detail.essentialLabel,
    value: essential ? labels.detail.yes : labels.detail.no,
    valueClassName: essential ? "text-accent" : undefined,
  }
}

function traitLabel(map: Record<string, string>, value: string | undefined): string | undefined {
  return value ? map[value] : undefined
}

/**
 * Reads a sugar trait (`anomer`/`ringForm`/`deoxy`) straight off the record,
 * with `traitOf`'s guard against blank values. These keys aren't part of the
 * shared TRAIT vocabulary yet (that lands with lane B), so the constant
 * lookup can't be used.
 */
function rawTrait(molecule: Biomolecule, key: string): string | undefined {
  const value = molecule.traits[key]
  return value && value.trim().length > 0 ? value : undefined
}

const aminoAcidBits: CategoryBits = {
  cardCodeLine: (molecule) => codeLine(molecule, true),
  cardBadges: (molecule) => (
    <>
      {traitOf(molecule, TRAIT.sideChain) && (
        <Badge variant="secondary">
          {traitLabel(labels.sideChainLabels, traitOf(molecule, TRAIT.sideChain))}
        </Badge>
      )}
      {traitOf(molecule, TRAIT.essential) === "true" && (
        <Badge variant="outline" className="border-accent/50 text-accent">
          {labels.essentialBadge}
        </Badge>
      )}
    </>
  ),
  dialogDescription: (molecule) => (
    <>
      <span className="font-mono tabular">
        <RichText text={codeLine(molecule, true)} />
      </span>
      {traitOf(molecule, TRAIT.sideChain) && (
        <>
          {" – "}
          {traitLabel(labels.sideChainLabels, traitOf(molecule, TRAIT.sideChain))}
        </>
      )}
    </>
  ),
  detailRows: (molecule) =>
    [
      traitOf(molecule, TRAIT.sideChain) &&
        labelRow(
          labels.detail.sideChainLabel,
          traitLabel(labels.sideChainLabels, traitOf(molecule, TRAIT.sideChain)) ?? "",
        ),
      traitOf(molecule, TRAIT.charge) &&
        labelRow(
          labels.detail.chargeLabel,
          traitLabel(labels.chargeLabels, traitOf(molecule, TRAIT.charge)) ?? "",
        ),
      essentialRow(molecule),
    ].filter((row): row is DetailRow => Boolean(row)),
}

const nitrogenBaseBits: CategoryBits = {
  cardCodeLine: (molecule) => traitOf(molecule, TRAIT.abbreviation) ?? "",
  dialogDescription: (molecule) =>
    traitLabel(labels.ringSystemLabels, traitOf(molecule, TRAIT.ringSystem)) ?? "",
  detailRows: (molecule, molecules) => {
    const pairsWith = traitOf(molecule, TRAIT.pairsWith)
    const rows: DetailRow[] = []
    const abbreviation = traitOf(molecule, TRAIT.abbreviation)
    if (abbreviation) rows.push(monoRow(labels.detail.abbreviationLabel, abbreviation))
    const ringSystem = traitLabel(labels.ringSystemLabels, traitOf(molecule, TRAIT.ringSystem))
    if (ringSystem) rows.push(labelRow(labels.detail.ringSystemLabel, ringSystem))
    if (pairsWith) {
      const names = pairsWith
        .split(",")
        .map((slug) => molecules?.find((m) => m.slug === slug)?.name ?? slug)
      rows.push(labelRow(labels.detail.pairingLabel, richNamesValue(names)))
    }
    const inDna = traitOf(molecule, TRAIT.inDna) === "true"
    const inRna = traitOf(molecule, TRAIT.inRna) === "true"
    if (inDna || inRna) {
      rows.push({
        label: labels.detail.occurrenceLabel,
        value: (
          <span className="flex gap-1.5">
            {inDna && (
              <Badge variant="secondary" className="font-mono">
                DNA
              </Badge>
            )}
            {inRna && (
              <Badge variant="secondary" className="font-mono">
                RNA
              </Badge>
            )}
          </span>
        ),
      })
    }
    return rows
  },
}

/** Custom categories show whatever traits the teacher filled in. */
const customBits: CategoryBits = {
  cardCodeLine: (molecule) => codeLine(molecule, false),
  cardBadges: (molecule) => (
    <>
      {traitOf(molecule, TRAIT.polarity) && (
        <Badge variant="secondary">
          {traitLabel(labels.polarityLabels, traitOf(molecule, TRAIT.polarity))}
        </Badge>
      )}
      {traitOf(molecule, TRAIT.essential) === "true" && (
        <Badge variant="outline" className="border-accent/50 text-accent">
          {labels.essentialBadge}
        </Badge>
      )}
    </>
  ),
  dialogDescription: (molecule) =>
    [
      traitLabel(labels.polarityLabels, traitOf(molecule, TRAIT.polarity)),
      traitLabel(labels.chargeLabels, traitOf(molecule, TRAIT.charge)),
      traitLabel(labels.sideChainLabels, traitOf(molecule, TRAIT.sideChain)),
      traitLabel(labels.ringSystemLabels, traitOf(molecule, TRAIT.ringSystem)),
      traitLabel(labels.anomerLabels, rawTrait(molecule, "anomer")),
      traitLabel(labels.ringFormLabels, rawTrait(molecule, "ringForm")),
    ]
      .filter(Boolean)
      .join(" · "),
  detailRows: (molecule, molecules) => {
    const rows: DetailRow[] = []
    const oneLetter = traitOf(molecule, TRAIT.oneLetter)
    const abbreviation = traitOf(molecule, TRAIT.abbreviation)
    if (oneLetter) rows.push(monoRow(manage.oneLetterLabel, oneLetter))
    if (abbreviation) rows.push(monoRow(labels.detail.abbreviationLabel, abbreviation))
    const charge = traitLabel(labels.chargeLabels, traitOf(molecule, TRAIT.charge))
    if (charge) rows.push(labelRow(labels.detail.chargeLabel, charge))
    const polarity = traitLabel(labels.polarityLabels, traitOf(molecule, TRAIT.polarity))
    if (polarity) rows.push(labelRow(labels.detail.polarityLabel, polarity))
    const sideChain = traitLabel(labels.sideChainLabels, traitOf(molecule, TRAIT.sideChain))
    if (sideChain) rows.push(labelRow(labels.detail.sideChainLabel, sideChain))
    const ringSystem = traitLabel(labels.ringSystemLabels, traitOf(molecule, TRAIT.ringSystem))
    if (ringSystem) rows.push(labelRow(labels.detail.ringSystemLabel, ringSystem))
    // Sugar traits ride the same row plumbing (labels + value maps in
    // `cs.biomolekuly`); each row only appears when the molecule carries
    // the trait, so teacher-made categories are unaffected.
    const anomer = traitLabel(labels.anomerLabels, rawTrait(molecule, "anomer"))
    if (anomer) rows.push(labelRow(labels.detail.anomerLabel, anomer))
    const ringForm = traitLabel(labels.ringFormLabels, rawTrait(molecule, "ringForm"))
    if (ringForm) rows.push(labelRow(labels.detail.ringFormLabel, ringForm))
    const deoxy = traitLabel(labels.deoxyLabels, rawTrait(molecule, "deoxy"))
    if (deoxy) rows.push(labelRow(labels.detail.deoxyLabel, deoxy))
    if (
      traitOf(molecule, TRAIT.essential) === "true" ||
      traitOf(molecule, TRAIT.sulfur) === "true"
    ) {
      rows.push(essentialRow(molecule))
    }
    const pairsWith = traitOf(molecule, TRAIT.pairsWith)
    if (pairsWith) {
      const names = pairsWith
        .split(",")
        .map((slug) => molecules?.find((m) => m.slug === slug)?.name ?? slug)
      rows.push(labelRow(labels.detail.pairingLabel, richNamesValue(names)))
    }
    return rows
  },
}

function bitsFor(kind: CategoryKind): CategoryBits {
  if (kind === "aminoAcids") return aminoAcidBits
  if (kind === "nitrogenBases") return nitrogenBaseBits
  return customBits
}

/**
 * Shared browse view for one category: card grid plus detail dialog. The
 * per-kind display strings and row/chip content come from `bits`; teachers
 * additionally get edit/delete actions inside the dialog.
 */
function MoleculeBrowser({
  categoryId,
  kind,
  molecules,
  bits,
}: {
  categoryId: string
  kind: CategoryKind
  molecules: Biomolecule[]
  bits: CategoryBits
}) {
  const { toast } = useToast()
  const isTeacher = useTeacherView()
  const deleteMolecule = useBiomoleculeDataStore((s) => s.deleteMolecule)
  const [selected, setSelected] = useState<Biomolecule | null>(null)
  const [isDetailOpen, setIsDetailOpen] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const openDetail = (molecule: Biomolecule) => {
    setSelected(molecule)
    setIsDetailOpen(true)
  }

  const handleDelete = async () => {
    if (!selected || deleting) return
    try {
      setDeleting(true)
      await deleteMolecule(selected.id)
      setDeleteOpen(false)
      setIsDetailOpen(false)
      toast({ title: manage.deleteSuccess })
    } catch (err) {
      const message = err instanceof ApiError ? err.message : String(err)
      toast({ title: manage.deleteError, description: message, variant: "destructive" })
    } finally {
      setDeleting(false)
    }
  }

  // Raw projection strings parse once per dataset change; a card or the
  // detail dialog then draws the molecule's Haworth projection whenever it
  // carries one.
  const projections = useMemo(() => {
    const map = new Map<string, ProjectionSpec>()
    for (const molecule of molecules) {
      const spec = parseProjection(molecule.projection)
      if (spec !== null) map.set(molecule.id, spec)
    }
    return map
  }, [molecules])

  const facts = selected ? moleculeFacts(selected) : []
  const selectedHaworthOk = selected?.haworth ?? true
  const selectedFischerOk = selected?.fischer ?? true

  return (
    <>
      {/* Molecule grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4 xl:grid-cols-5">
        {molecules.map((molecule) => {
          const haworthOk = molecule.haworth ?? true
          return (
            <button
              key={molecule.id}
              type="button"
              onClick={() => openDetail(molecule)}
              className={cn(
                "flex h-full cursor-pointer flex-col items-center gap-3 rounded-[4px] border bg-card p-4 text-center",
                "transition-colors duration-150 hover:border-primary/50",
                FOCUS_RING_CLASS,
              )}
            >
              <div aria-hidden="true" className="flex items-center justify-center">
                <StructureView
                  smiles={molecule.smiles}
                  projection={haworthOk ? projections.get(molecule.id) : undefined}
                  haworth={haworthOk}
                  fischer={molecule.fischer ?? true}
                  size={140}
                  title={stripRichMarkup(molecule.name)}
                />
              </div>
              <div className="flex flex-col gap-1">
                <div className="text-sm font-semibold tracking-tight">
                  <RichText text={molecule.name} />
                </div>
                <div className="font-mono tabular text-xs text-muted-foreground">
                  <RichText text={bits.cardCodeLine(molecule)} />
                </div>
              </div>
              {bits.cardBadges && (
                <div className="mt-auto flex flex-wrap items-center justify-center gap-1.5">
                  {bits.cardBadges(molecule)}
                </div>
              )}
            </button>
          )
        })}
      </div>

      {/* Detail dialog */}
      <Dialog open={isDetailOpen} onOpenChange={setIsDetailOpen}>
        <DialogContent className="w-full max-w-md max-h-[85vh] overflow-y-auto sm:w-auto sm:max-w-[min(48rem,100vw_-_2rem)]">
          {selected && (
            <>
              <DialogHeader>
                <DialogTitle>
                  <RichText text={selected.name} />
                </DialogTitle>
                <DialogDescription>{bits.dialogDescription(selected)}</DialogDescription>
              </DialogHeader>

              <div className="flex min-w-0 justify-center">
                {/* Single-molecule context: `grow` keeps big molecules
                    (acetyl-CoA, peptides) at 1:1 bonds. The dialog shrink-fits
                    its content on sm+ screens, so its own width would feed
                    back on the grown depiction – maxWidth caps it at the
                    dialog's inner width at its widest (768 px − 2×24 px
                    padding = 720 px). On screens narrower than the grown
                    draw, the svg scales down with its wrapper instead of
                    bursting the dialog. */}
                <StructureView
                  smiles={selected.smiles}
                  projection={selectedHaworthOk ? projections.get(selected.id) : undefined}
                  haworth={selectedHaworthOk}
                  fischer={selectedFischerOk}
                  size={260}
                  grow
                  maxWidth={720}
                  title={stripRichMarkup(selected.name)}
                  className="max-w-full !h-auto [&>svg]:h-auto [&>svg]:max-w-full"
                />
              </div>

              {/* Keep the text blocks at their reading width (max-w-md,
                  centred) even when the depiction above opens the dialog wide
                  for a long molecule. */}
              <div className="mx-auto w-full max-w-md space-y-4">
                {/* Meta rows */}
                <dl className="divide-y divide-border rounded-[4px] border">
                  {bits.detailRows(selected, molecules).map((row) => (
                    <div key={row.label} className="flex items-center justify-between px-3 py-2">
                      <dt className="text-sm text-muted-foreground">{row.label}</dt>
                      <dd className={cn("text-sm font-medium", row.valueClassName)}>{row.value}</dd>
                    </div>
                  ))}
                </dl>

                {/* Facts */}
                {facts.length > 0 && (
                  <div>
                    <h3 className="text-sm font-semibold">{labels.detail.factsLabel}</h3>
                    <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                      {facts.map((fact) => (
                        <li key={fact}>
                          <RichText text={fact} />
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {isTeacher && (
                  <div className="flex justify-end gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setDeleteOpen(true)
                      }}
                    >
                      <Trash2 className="size-4 mr-1.5" strokeWidth={1.75} />
                      {manage.deleteMolecule}
                    </Button>
                    <Button
                      size="sm"
                      onClick={() => {
                        setFormOpen(true)
                      }}
                    >
                      <Pencil className="size-4 mr-1.5" strokeWidth={1.75} />
                      {manage.editMolecule}
                    </Button>
                  </div>
                )}
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Edit dialog */}
      <MoleculeFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        categoryId={categoryId}
        kind={kind}
        molecule={selected}
      />

      {/* Delete confirmation */}
      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={manage.deleteMoleculeTitle}
        description={manage.deleteMoleculeDescription.replace(
          "{name}",
          stripRichMarkup(selected?.name ?? ""),
        )}
        confirmLabel={manage.deleteAction}
        cancelLabel={manage.cancelAction}
        onConfirm={() => void handleDelete()}
      />
    </>
  )
}

/** Cap on alternative-name rows per molecule – extras the quiz also accepts. */
const MAX_ALIASES = 8

/** Shared class for the toggle buttons of flag traits. */
const flagButtonClass = (active: boolean) =>
  cn(
    "min-h-[36px] cursor-pointer rounded-[4px] border px-3 text-sm font-medium",
    "transition-colors duration-150",
    FOCUS_RING_CLASS,
    active
      ? "border-primary bg-primary/10 text-primary"
      : "bg-card text-muted-foreground hover:border-primary/50 hover:text-foreground",
  )

/** Add/edit molecule dialog: name + SMILES mandatory, traits optional per kind. */
function MoleculeFormDialog({
  open,
  onOpenChange,
  categoryId,
  kind,
  molecule,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  categoryId: string
  kind: CategoryKind
  /** null = create mode */
  molecule: Biomolecule | null
}) {
  const { toast } = useToast()
  const createMolecule = useBiomoleculeDataStore((s) => s.createMolecule)
  const updateMolecule = useBiomoleculeDataStore((s) => s.updateMolecule)
  const categories = useMoleculeCategories()
  const nameOfCategory = useCategoryNames()
  const [targetCategory, setTargetCategory] = useState(categoryId)
  const [name, setName] = useState("")
  const [smiles, setSmiles] = useState("")
  const [smilesValid, setSmilesValid] = useState(true)
  const [abbreviation, setAbbreviation] = useState("")
  const [aliases, setAliases] = useState<string[]>([])
  const [oneLetter, setOneLetter] = useState("")
  const [charge, setCharge] = useState("")
  const [polarity, setPolarity] = useState("")
  const [sideChain, setSideChain] = useState("")
  const [ringSystem, setRingSystem] = useState("")
  const [pairsWith, setPairsWith] = useState("")
  const [essential, setEssential] = useState(false)
  const [sulfur, setSulfur] = useState(false)
  const [inDna, setInDna] = useState(false)
  const [inRna, setInRna] = useState(false)
  const [haworth, setHaworth] = useState(false)
  const [fischer, setFischer] = useState(false)
  const [facts, setFacts] = useState("")
  const [saving, setSaving] = useState(false)

  // The saved record's projection, parsed once per molecule: when present it
  // – not the SMILES field – is the structure the preview must show.
  const savedProjection = useMemo(
    () => parseProjection(molecule?.projection),
    [molecule?.projection],
  )

  useEffect(() => {
    if (!open) return
    setTargetCategory(categoryId)
    setName(molecule?.name ?? "")
    setSmiles(molecule?.smiles ?? "")
    setSmilesValid(true)
    setAbbreviation(molecule ? (traitOf(molecule, TRAIT.abbreviation) ?? "") : "")
    setAliases(molecule ? moleculeAliases(molecule) : [])
    setOneLetter(molecule ? (traitOf(molecule, TRAIT.oneLetter) ?? "") : "")
    setCharge(molecule ? (traitOf(molecule, TRAIT.charge) ?? "") : "")
    setPolarity(molecule ? (traitOf(molecule, TRAIT.polarity) ?? "") : "")
    setSideChain(molecule ? (traitOf(molecule, TRAIT.sideChain) ?? "") : "")
    setRingSystem(molecule ? (traitOf(molecule, TRAIT.ringSystem) ?? "") : "")
    setPairsWith(molecule ? (traitOf(molecule, TRAIT.pairsWith) ?? "") : "")
    setEssential(molecule ? traitOf(molecule, TRAIT.essential) === "true" : false)
    setSulfur(molecule ? traitOf(molecule, TRAIT.sulfur) === "true" : false)
    setInDna(molecule ? traitOf(molecule, TRAIT.inDna) === "true" : false)
    setInRna(molecule ? traitOf(molecule, TRAIT.inRna) === "true" : false)
    // New molecules start skeletal; older records without flags keep their
    // existing rendering defaults when opened for editing.
    setHaworth(molecule ? (molecule.haworth ?? true) : false)
    setFischer(molecule ? (molecule.fischer ?? true) : false)
    setFacts(molecule ? moleculeFacts(molecule).join("\n") : "")
  }, [open, molecule, categoryId])

  const canSave = name.trim().length > 0 && smiles.trim().length > 0 && smilesValid && !saving

  const handleSubmit = async () => {
    if (!canSave) return
    const traits: BiomoleculeTraits = {}
    const put = (key: string, value: string) => {
      if (value.trim()) traits[key] = value.trim()
    }
    put(TRAIT.abbreviation, abbreviation)
    put(
      TRAIT.aliases,
      aliases
        .map((a) => a.trim())
        .filter((a) => a.length > 0)
        .join("\n"),
    )
    if (kind === "aminoAcids") {
      put(TRAIT.oneLetter, oneLetter)
      put(TRAIT.sideChain, sideChain)
      put(TRAIT.charge, charge)
      put(TRAIT.polarity, polarity)
      if (sulfur) traits[TRAIT.sulfur] = "true"
      if (essential) traits[TRAIT.essential] = "true"
    }
    if (kind === "nitrogenBases") {
      put(TRAIT.ringSystem, ringSystem)
      put(TRAIT.pairsWith, pairsWith)
      if (inDna) traits[TRAIT.inDna] = "true"
      if (inRna) traits[TRAIT.inRna] = "true"
    }
    put(TRAIT.facts, facts)

    try {
      setSaving(true)
      if (molecule) {
        // Forward the stored projection so an ordinary name/SMILES/traits
        // edit can't silently wipe a molecule's Haworth depiction.
        const moving = targetCategory !== categoryId
        await updateMolecule(
          molecule.id,
          name.trim(),
          smiles.trim(),
          traits,
          molecule.projection,
          haworth,
          moving ? targetCategory : undefined,
          fischer,
        )
        toast({
          title: moving
            ? manage.moveSuccess.replace("{name}", nameOfCategory(targetCategory))
            : manage.saveSuccess,
        })
      } else {
        await createMolecule(categoryId, name.trim(), smiles.trim(), traits, haworth, fischer)
        toast({ title: manage.saveSuccess })
      }
      onOpenChange(false)
    } catch (err) {
      const message = err instanceof ApiError ? err.message : String(err)
      toast({
        title: molecule ? manage.saveError : manage.createError,
        description: message,
        variant: "destructive",
      })
    } finally {
      setSaving(false)
    }
  }

  const enumOptions = (map: Record<string, string>) =>
    Object.entries(map).map(([value, optionLabel]) => (
      <SelectItem key={value} value={value}>
        {optionLabel}
      </SelectItem>
    ))

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{molecule ? manage.editMoleculeTitle : manage.addMoleculeTitle}</DialogTitle>
          <DialogDescription>{manage.requiredHint}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="molecule-name">{manage.moleculeNameLabel}</Label>
              <Input
                id="molecule-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={manage.moleculeNamePlaceholder}
                maxLength={80}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="molecule-abbreviation">{manage.abbreviationLabel}</Label>
              <Input
                id="molecule-abbreviation"
                value={abbreviation}
                onChange={(e) => setAbbreviation(e.target.value)}
                placeholder={manage.abbreviationPlaceholder}
                maxLength={12}
                className="font-mono"
              />
            </div>
          </div>

          {molecule && categories.length > 1 && (
            <div className="space-y-2">
              <Label htmlFor="molecule-category">{manage.categoryLabel}</Label>
              <Select value={targetCategory} onValueChange={setTargetCategory}>
                <SelectTrigger id="molecule-category">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((category) => (
                    <SelectItem key={category.slug} value={category.slug}>
                      {nameOfCategory(category.slug)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {targetCategory !== categoryId && (
                <p className="text-xs text-muted-foreground">{manage.moveHint}</p>
              )}
            </div>
          )}

          {/* Alternative names: optional extra accepted quiz answers, kept
              visually subordinate to the primary name above (quiet ghost
              controls, no framing). Capped at MAX_ALIASES rows; empty rows
              are dropped on save. */}
          <div className="space-y-2">
            <Label>{manage.aliasesLabel}</Label>
            <p className="text-xs text-muted-foreground">{manage.aliasesHint}</p>
            {aliases.map((alias, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional – aliases are user text that may repeat, and the fully controlled inputs only ever append/remove
              <div key={index} className="flex items-center gap-2">
                <Input
                  value={alias}
                  onChange={(e) =>
                    setAliases((prev) => prev.map((a, i) => (i === index ? e.target.value : a)))
                  }
                  placeholder={manage.aliasPlaceholder}
                  maxLength={80}
                  aria-label={`${manage.aliasesLabel} ${index + 1}`}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={manage.removeAliasLabel}
                  className="shrink-0 text-muted-foreground hover:text-destructive"
                  onClick={() => setAliases((prev) => prev.filter((_, i) => i !== index))}
                >
                  <X className="size-3.5" strokeWidth={1.75} />
                </Button>
              </div>
            ))}
            {aliases.length < MAX_ALIASES && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="text-muted-foreground hover:text-foreground"
                onClick={() => setAliases((prev) => [...prev, ""])}
              >
                <Plus className="size-3.5" strokeWidth={1.75} />
                {manage.addAliasLabel}
              </Button>
            )}
          </div>

          <div className="space-y-2">
            <Label htmlFor="molecule-smiles">{manage.smilesLabel}</Label>
            <Input
              id="molecule-smiles"
              value={smiles}
              onChange={(e) => setSmiles(e.target.value)}
              placeholder={manage.smilesPlaceholder}
              maxLength={300}
              className={cn("font-mono", !smilesValid && "border-destructive")}
            />
            {/* A saved projection outranks the typed SMILES in the preview –
                the spec itself is read-only here, so a hint says so. */}
            {savedProjection && haworth ? (
              <div className="flex justify-center rounded-[4px] border p-3">
                <ProjectionView
                  spec={savedProjection}
                  ariaLabel={stripRichMarkup(name.trim()) || smiles.trim()}
                />
              </div>
            ) : smiles.trim() ? (
              // Keep the preview mounted for ANY non-empty SMILES – only a
              // mounted StructureView can report validity again after a typo.
              <div className="flex justify-center rounded-[4px] border p-3">
                <StructureView
                  smiles={smiles.trim()}
                  haworth={haworth}
                  fischer={fischer}
                  size={180}
                  title={smiles.trim()}
                  onValidityChange={setSmilesValid}
                />
              </div>
            ) : null}
            {/* With a projection on screen the visible preview no longer
                reports SMILES validity, so a hidden StructureView keeps the
                save-guard (`canSave`) alive for the typed SMILES. */}
            {savedProjection && smiles.trim() !== "" && (
              <div className="hidden" aria-hidden="true">
                <StructureView
                  smiles={smiles.trim()}
                  haworth={haworth}
                  size={180}
                  title={smiles.trim()}
                  onValidityChange={setSmilesValid}
                />
              </div>
            )}
            {savedProjection && haworth && (
              <p className="text-xs text-muted-foreground">{manage.projectionReadonlyHint}</p>
            )}
            {savedProjection && !haworth && (
              <p className="text-xs text-muted-foreground">
                {manage.haworthDisabledProjectionHint}
              </p>
            )}
            {smiles.trim() && !smilesValid && (
              <p className="text-sm text-destructive">{manage.smilesInvalid}</p>
            )}
            {smiles.trim() === "" && <span className="hidden" />}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={haworth}
                onClick={() => setHaworth((v) => !v)}
                className={flagButtonClass(haworth)}
              >
                {manage.haworthLabel}
              </button>
              <button
                type="button"
                aria-pressed={fischer}
                onClick={() => setFischer((v) => !v)}
                className={flagButtonClass(fischer)}
              >
                {manage.fischerLabel}
              </button>
            </div>
            <p className="text-xs text-muted-foreground">{manage.haworthHint}</p>
            <p className="text-xs text-muted-foreground">{manage.fischerHint}</p>
          </div>

          {kind === "aminoAcids" && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="molecule-one-letter">{manage.oneLetterLabel}</Label>
                <Input
                  id="molecule-one-letter"
                  value={oneLetter}
                  onChange={(e) => setOneLetter(e.target.value)}
                  maxLength={1}
                  className="font-mono"
                />
              </div>
              <div className="space-y-2">
                <Label>{manage.sideChainLabel}</Label>
                <Select
                  value={sideChain || "unset"}
                  onValueChange={(v) => setSideChain(v === "unset" ? "" : v)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unset">{manage.unsetOption}</SelectItem>
                    {enumOptions(labels.sideChainLabels)}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {kind === "nitrogenBases" && (
            <>
              <div className="space-y-2">
                <Label>{manage.ringSystemLabel}</Label>
                <Select
                  value={ringSystem || "unset"}
                  onValueChange={(v) => setRingSystem(v === "unset" ? "" : v)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unset">{manage.unsetOption}</SelectItem>
                    {enumOptions(labels.ringSystemLabels)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="molecule-pairs">{manage.pairsWithLabel}</Label>
                <Input
                  id="molecule-pairs"
                  value={pairsWith}
                  onChange={(e) => setPairsWith(e.target.value)}
                  placeholder={manage.pairsWithPlaceholder}
                  className="font-mono"
                />
                <p className="text-xs text-muted-foreground">{manage.pairsWithHint}</p>
              </div>
            </>
          )}

          {kind === "aminoAcids" && (
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="space-y-2">
                <Label>{manage.chargeLabel}</Label>
                <Select
                  value={charge || "unset"}
                  onValueChange={(v) => setCharge(v === "unset" ? "" : v)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unset">{manage.unsetOption}</SelectItem>
                    {enumOptions(labels.chargeLabels)}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label>{manage.polarityLabel}</Label>
                <Select
                  value={polarity || "unset"}
                  onValueChange={(v) => setPolarity(v === "unset" ? "" : v)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unset">{manage.unsetOption}</SelectItem>
                    {enumOptions(labels.polarityLabels)}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {(kind === "aminoAcids" || kind === "nitrogenBases") && (
            <div className="flex flex-wrap gap-2">
              {kind === "aminoAcids" && (
                <button
                  type="button"
                  aria-pressed={essential}
                  onClick={() => setEssential((v) => !v)}
                  className={flagButtonClass(essential)}
                >
                  {manage.essentialLabel}
                </button>
              )}
              {kind === "aminoAcids" && (
                <button
                  type="button"
                  aria-pressed={sulfur}
                  onClick={() => setSulfur((v) => !v)}
                  className={flagButtonClass(sulfur)}
                >
                  {manage.sulfurLabel}
                </button>
              )}
              {kind === "nitrogenBases" && (
                <>
                  <button
                    type="button"
                    aria-pressed={inDna}
                    onClick={() => setInDna((v) => !v)}
                    className={flagButtonClass(inDna)}
                  >
                    {manage.dnaLabel}
                  </button>
                  <button
                    type="button"
                    aria-pressed={inRna}
                    onClick={() => setInRna((v) => !v)}
                    className={flagButtonClass(inRna)}
                  >
                    {manage.rnaLabel}
                  </button>
                </>
              )}
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="molecule-facts">{manage.factsLabel}</Label>
            <Textarea
              id="molecule-facts"
              value={facts}
              onChange={(e) => setFacts(e.target.value)}
              placeholder={manage.factsPlaceholder}
              rows={3}
              maxLength={1000}
            />
            <p className="text-xs text-muted-foreground">{manage.scriptHint}</p>
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => onOpenChange(false)}>
              {manage.cancelAction}
            </Button>
            <Button onClick={() => void handleSubmit()} disabled={!canSave}>
              {manage.saveMolecule}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** One category's browse view: header, shared molecule browser, quiz link. */
const INLINE_TEXT_STYLES: Record<
  CategoryField,
  { display: string; input: string; maxLength: number }
> = {
  name: {
    display: "text-2xl font-semibold tracking-tight text-foreground",
    input: "text-2xl font-semibold h-auto py-0",
    maxLength: 80,
  },
  description: {
    display: "text-sm text-muted-foreground mt-1",
    input: "text-sm h-auto py-0 mt-1",
    maxLength: 300,
  },
}

/**
 * A category's name or description. Teachers edit it inline exactly like a
 * topic title (`topic-detail-page.tsx`): click the text, Enter or blur saves,
 * Escape cancels. The new text is stored server-side and shows for everyone.
 */
function InlineCategoryText({
  categoryId,
  field,
  value,
}: {
  categoryId: string
  field: CategoryField
  value: string
}) {
  const { toast } = useToast()
  const isTeacher = useTeacherView()
  const update = useBiomoleculeDataStore((s) => s.updateCategoryMeta)
  const [isEditing, setIsEditing] = useState(false)
  const [draft, setDraft] = useState("")
  const [saving, setSaving] = useState(false)
  const styles = INLINE_TEXT_STYLES[field]
  const Tag = field === "name" ? "h2" : "p"

  const handleSave = useCallback(async () => {
    const trimmed = draft.trim()
    // A name can't be blank (descriptions can); an unchanged value needs no write.
    if (!trimmed || trimmed === value) {
      setIsEditing(false)
      return
    }
    try {
      setSaving(true)
      // Typing the built-in text back just stores it – there is no override
      // layer anymore, the category row holds the text directly.
      await update(
        categoryId,
        field,
        field === "description" && trimmed === builtInCategoryText(categoryId, field)
          ? null
          : trimmed,
      )
      toast({ title: cs.topics.renameSuccess })
    } catch (err) {
      const message = err instanceof ApiError ? err.message : String(err)
      toast({ title: cs.topics.renameError, description: message, variant: "destructive" })
    } finally {
      setSaving(false)
      setIsEditing(false)
    }
  }, [categoryId, field, value, draft, update, toast])

  if (!isTeacher) {
    return <Tag className={styles.display}>{value}</Tag>
  }

  return isEditing ? (
    <Input
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={handleSave}
      onKeyDown={(e) => {
        if (e.key === "Enter") handleSave()
        if (e.key === "Escape") setIsEditing(false)
      }}
      disabled={saving}
      maxLength={styles.maxLength}
      autoFocus
      className={styles.input}
    />
  ) : (
    <Tag className={styles.display}>
      <button
        type="button"
        className="cursor-pointer hover:ring-2 hover:ring-primary/30 rounded px-1 -mx-1 text-left"
        onClick={() => {
          setDraft(value)
          setIsEditing(true)
        }}
      >
        {value}
        <Pencil className="size-3 inline ml-2 text-muted-foreground opacity-0 hover:opacity-100" />
      </button>
    </Tag>
  )
}

/**
 * The right pane for one category: its header (inline-editable name and
 * description for teachers, practice link, teacher actions) over the
 * molecule grid. The library page decides which category is open.
 */
function CategoryPanel({ categoryId }: { categoryId: string }) {
  const navigate = useNavigate()
  const { toast } = useToast()
  const isTeacher = useTeacherView()
  const category = useMoleculeCategory(categoryId)
  const molecules = useCategoryMolecules(categoryId)
  const nameOf = useCategoryNames()
  const descriptionOf = useCategoryDescriptions()
  const topics = useMoleculeTopics()
  const { nameOf: topicNameOf } = useTopicText()
  const deleteCategory = useBiomoleculeDataStore((s) => s.deleteCategory)
  const updateCategoryMeta = useBiomoleculeDataStore((s) => s.updateCategoryMeta)
  const reorderMolecules = useBiomoleculeDataStore((s) => s.reorderMolecules)
  const [addOpen, setAddOpen] = useState(false)
  const [reorderOpen, setReorderOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [topicSaving, setTopicSaving] = useState(false)

  const kind = categoryKind(categoryId)
  const bits = bitsFor(kind)
  const quizTypes: QuizQuestionType[] = (() => {
    const config = getCategoryQuizConfig(categoryId, molecules)
    // Offer the quiz only when the category can actually generate questions.
    return config ? generatableQuizTypes(config.molecules, config.characteristics) : []
  })()

  const handleDeleteCategory = async () => {
    if (deleting) return
    try {
      setDeleting(true)
      await deleteCategory(categoryId)
      setDeleteOpen(false)
      toast({ title: manage.deleteSuccess })
      navigate("/biomolekuly")
    } catch (err) {
      const message = err instanceof ApiError ? err.message : String(err)
      toast({ title: manage.deleteError, description: message, variant: "destructive" })
    } finally {
      setDeleting(false)
    }
  }

  // Teacher's inline topic reassignment; the dataset refresh repaints the
  // select and the topic line from the server's fresh category row.
  const handleTopicChange = async (value: string) => {
    if (!category || topicSaving) return
    const next = value === NO_TOPIC_VALUE ? null : value
    if (next === (category.topicSlug ?? null)) return
    try {
      setTopicSaving(true)
      await updateCategoryMeta(category.slug, "topic", next)
      toast({ title: manage.saveSuccess })
    } catch (err) {
      const message = err instanceof ApiError ? err.message : String(err)
      toast({ title: manage.saveError, description: message, variant: "destructive" })
    } finally {
      setTopicSaving(false)
    }
  }

  if (!category) {
    return (
      <div className="space-y-6">
        <Skeleton className="h-8 w-48 rounded-[4px]" />
        <Skeleton className="h-24 rounded-[4px]" />
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Category header */}
      <div>
        {category.topicSlug && (
          <p className="mb-1 text-xs text-muted-foreground">{topicNameOf(category.topicSlug)}</p>
        )}
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-2">
          <InlineCategoryText
            categoryId={category.slug}
            field="name"
            value={nameOf(category.slug)}
          />
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-1 whitespace-nowrap font-mono tabular text-sm text-muted-foreground">
              {moleculeCountLabel(category.moleculeCount)}
            </span>
            {isTeacher && (
              <>
                <Button variant="outline" size="sm" onClick={() => setDeleteOpen(true)}>
                  <Trash2 className="size-4 mr-1.5" strokeWidth={1.75} />
                  {manage.deleteCategory}
                </Button>
                {molecules.length > 1 && (
                  <Button variant="outline" size="sm" onClick={() => setReorderOpen(true)}>
                    <ArrowUpDown className="size-4 mr-1.5" strokeWidth={1.75} />
                    {manage.reorderMolecules}
                  </Button>
                )}
                <Button variant="outline" size="sm" onClick={() => setAddOpen(true)}>
                  <Plus className="size-4 mr-1.5" strokeWidth={1.75} />
                  {manage.addMolecule}
                </Button>
              </>
            )}
            {quizTypes.length > 0 && (
              <Button asChild size="sm">
                <Link to={`/biomolekuly/${category.slug}/procvicovani`}>
                  {quizStrings.practice}
                </Link>
              </Button>
            )}
          </div>
        </div>
        <InlineCategoryText
          categoryId={category.slug}
          field="description"
          value={descriptionOf(category.slug)}
        />
        {isTeacher && topics.length > 0 && (
          <div className="mt-2 max-w-xs">
            <Select
              value={category.topicSlug ?? NO_TOPIC_VALUE}
              onValueChange={(value) => void handleTopicChange(value)}
              disabled={topicSaving}
            >
              <SelectTrigger className="h-8">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_TOPIC_VALUE}>{cs.biomolekuly.noTopic}</SelectItem>
                {topics.map((topic) => (
                  <SelectItem key={topic.slug} value={topic.slug}>
                    {topicNameOf(topic.slug)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>

      <MoleculeBrowser categoryId={category.slug} kind={kind} molecules={molecules} bits={bits} />

      <MoleculeFormDialog
        open={addOpen}
        onOpenChange={setAddOpen}
        categoryId={category.slug}
        kind={kind}
        molecule={null}
      />

      <ReorderDialog
        open={reorderOpen}
        onOpenChange={setReorderOpen}
        title={manage.reorderMolecules}
        items={molecules.map((molecule) => ({
          id: molecule.id,
          label: stripRichMarkup(molecule.name),
        }))}
        sortAlphabeticalLabel={manage.sortAlphabetically}
        onSave={(ids) => reorderMolecules(category.slug, ids)}
      />

      <ConfirmDialog
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        title={manage.deleteCategoryTitle}
        description={manage.deleteCategoryDescription.replace("{name}", nameOf(category.slug))}
        confirmLabel={manage.deleteAction}
        cancelLabel={manage.cancelAction}
        onConfirm={() => void handleDeleteCategory()}
      />
    </div>
  )
}
