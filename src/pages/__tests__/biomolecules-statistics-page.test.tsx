// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const api = vi.hoisted(() => ({
  data: vi.fn(),
  biomoleculeTests: vi.fn(),
  peptidovkaTests: vi.fn(),
  activityStatistics: vi.fn(),
}))

vi.mock("@/lib/biomolecules-api", () => ({ biomoleculesApi: api }))

import { cs } from "@/i18n/cs"
import {
  BiomoleculesStatisticsPage,
  exportableRange,
  parseActivityScopeKey,
} from "@/pages/biomolecules-statistics-page"
import { useBiomoleculeDataStore } from "@/stores/biomolecule-data-store"

const strings = cs.biomoleculeStatistics

const emptyTests = {
  tests: [],
  codes: [],
  serverNow: "2026-12-07T12:00:00+00:00",
}

const practice = {
  serverNow: "2026-12-07T12:00:00+00:00",
  biomolecules: {
    sessions: 4,
    students: 4,
    answered: 40,
    correct: 29,
    byUser: [
      { userId: "u1", username: "vaše.kopil", sessions: 1, answered: 10, correct: 8 },
      { userId: "u2", username: "Žofie", sessions: 1, answered: 10, correct: 7 },
      { userId: "u3", username: "tim", sessions: 1, answered: 10, correct: 9 },
      { userId: "u4", username: "Ani", sessions: 1, answered: 10, correct: 5 },
    ],
    byScope: [
      { key: "category:aminokyseliny", sessions: 3, answered: 30, correct: 22 },
      { key: "topic:nukleove-kyseliny", sessions: 1, answered: 10, correct: 7 },
    ],
    byMode: [{ key: "easy", sessions: 4, answered: 40, correct: 29 }],
  },
  peptidovka: {
    sessions: 2,
    students: 1,
    solved: 11,
    totalSeconds: 125,
    byUser: [
      {
        userId: "u1",
        username: "vaše.kopil",
        sessions: 2,
        solved: 11,
        totalSeconds: 125,
      },
    ],
    byMode: [
      { key: "ucen", sessions: 1, solved: 4, totalSeconds: 45 },
      { key: "mistr", sessions: 1, solved: 7, totalSeconds: 80 },
    ],
  },
}

describe("BiomoleculesStatisticsPage free practice", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    useBiomoleculeDataStore.setState({
      status: "loaded",
      topics: [
        {
          slug: "nukleove-kyseliny",
          name: "Nukleové kyseliny",
          builtIn: true,
        },
      ],
      categories: [
        {
          slug: "aminokyseliny",
          name: "Aminokyseliny",
          builtIn: true,
          moleculeCount: 20,
          topicSlug: "nukleove-kyseliny",
        },
      ],
      molecules: [],
    })
    api.biomoleculeTests.mockResolvedValue(emptyTests)
    api.peptidovkaTests.mockResolvedValue(emptyTests)
    api.activityStatistics.mockResolvedValue(practice)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.clearAllMocks()
  })

  it("shows unverified practice even when there are no teacher-created tests", async () => {
    await act(async () => {
      root.render(<BiomoleculesStatisticsPage />)
    })
    await act(async () => {})

    expect(api.activityStatistics).toHaveBeenCalledWith(90)
    expect(container.textContent).toContain(strings.practiceTitle)
    expect(container.textContent).toContain(strings.practiceBadge)
    expect(container.textContent).toContain("vaše.kopil")
    expect(container.textContent).toContain("Aminokyseliny")
    expect(container.textContent).toContain(strings.testsTitle)
    expect(container.textContent).toContain(strings.noData)
  })

  it("filters the practice student table without diacritics", async () => {
    await act(async () => {
      root.render(<BiomoleculesStatisticsPage />)
    })
    await act(async () => {})

    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    expect(input).not.toBeNull()
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    await act(async () => {
      setValue?.call(input, "zof")
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })

    expect(container.textContent).toContain("Žofie")
    expect(container.textContent).not.toContain("vaše.kopil")
  })

  it("keeps a category and a topic with the same slug in separate scopes", async () => {
    useBiomoleculeDataStore.setState((state) => ({
      topics: [...state.topics, { slug: "aminokyseliny", name: "Aminokyseliny", builtIn: true }],
    }))
    api.activityStatistics.mockResolvedValue({
      ...practice,
      biomolecules: {
        ...practice.biomolecules,
        byScope: [
          { key: "category:aminokyseliny", sessions: 2, answered: 20, correct: 15 },
          { key: "topic:aminokyseliny", sessions: 1, answered: 10, correct: 7 },
          { key: "legacy:aminokyseliny", sessions: 1, answered: 5, correct: 3 },
        ],
      },
    })
    await act(async () => {
      root.render(<BiomoleculesStatisticsPage />)
    })
    await act(async () => {})

    expect(container.textContent).toContain("Aminokyseliny")
    expect(container.textContent).toContain(`Aminokyseliny (${strings.topicScope})`)
    expect(container.textContent).toContain(`Aminokyseliny (${strings.legacyScope})`)
  })

  it("parses typed scope keys and keeps legacy keys readable", () => {
    expect(parseActivityScopeKey("category:aminokyseliny")).toEqual({
      kind: "category",
      slug: "aminokyseliny",
    })
    expect(parseActivityScopeKey("topic:nukleove-kyseliny")).toEqual({
      kind: "topic",
      slug: "nukleove-kyseliny",
    })
    expect(parseActivityScopeKey("all:*")).toEqual({ kind: "all", slug: "*" })
    expect(parseActivityScopeKey("legacy:aminokyseliny")).toEqual({
      kind: "legacy",
      slug: "aminokyseliny",
    })
    expect(parseActivityScopeKey("unknown:odstraneny-slug")).toEqual({
      kind: "unknown",
      slug: "odstraneny-slug",
    })
    expect(parseActivityScopeKey("*")).toEqual({ kind: "all", slug: "*" })
    expect(parseActivityScopeKey("aminokyseliny")).toEqual({
      kind: "legacy",
      slug: "aminokyseliny",
    })
  })

  it("does not export a previously loaded range under a new selection", () => {
    expect(exportableRange("30", "90", false, false)).toBeNull()
    expect(exportableRange("30", null, false, false)).toBeNull()
    expect(exportableRange("90", "90", true, false)).toBeNull()
    expect(exportableRange("90", "90", false, true)).toBeNull()
    expect(exportableRange("90", "90", false, false)).toBe("90")
  })
})
