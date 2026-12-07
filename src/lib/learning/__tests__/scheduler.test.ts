import { describe, expect, it } from "vitest"

import {
  createReviewState,
  DAY_MS,
  getDueItems,
  getDueItemsSorted,
  intervalDaysForStreak,
  isDue,
  isMastered,
  MASTERED_INTERVAL_DAYS,
  MASTERED_SUCCESS_STREAK,
  REVIEW_INTERVAL_DAYS,
  type ReviewContext,
  type ReviewItem,
  type ReviewState,
  recordReviewAnswer,
  type Section,
  sortDueItems,
  summarizeReviewItems,
  summarizeReviewStates,
  updateReviewState,
  WRONG_ANSWER_DELAY_MINUTES,
  WRONG_ANSWER_DELAY_MS,
} from "@/lib/learning"

const NOW_ISO = "2026-01-08T12:00:00.000Z"
const NOW_MS = Date.parse(NOW_ISO)
const EPOCH_ISO = "1970-01-01T00:00:00.000Z"

function makeState(overrides: Partial<ReviewState> = {}): ReviewState {
  return {
    dueAt: NOW_ISO,
    intervalDays: 0,
    successStreak: 0,
    lastCorrect: null,
    lastAnsweredAt: null,
    ...overrides,
  }
}

function makeItem(
  section: Section,
  itemKey: string,
  state: ReviewState,
  context: ReviewContext = {},
): ReviewItem {
  return { section, itemKey, context, state }
}

describe("createReviewState", () => {
  it("creates a never-answered item that is due immediately", () => {
    expect(createReviewState(NOW_ISO)).toEqual({
      dueAt: NOW_ISO,
      intervalDays: 0,
      successStreak: 0,
      lastCorrect: null,
      lastAnsweredAt: null,
    })
  })

  it("accepts Date and epoch-millisecond inputs", () => {
    expect(createReviewState(new Date(NOW_MS)).dueAt).toBe(NOW_ISO)
    expect(createReviewState(NOW_MS).dueAt).toBe(NOW_ISO)
  })

  it("falls back to the epoch for an invalid now instead of throwing", () => {
    expect(createReviewState("not a date").dueAt).toBe(EPOCH_ISO)
    expect(createReviewState(new Date("invalid")).dueAt).toBe(EPOCH_ISO)
    expect(createReviewState(Number.NaN).dueAt).toBe(EPOCH_ISO)
    expect(createReviewState(Number.POSITIVE_INFINITY).dueAt).toBe(EPOCH_ISO)
  })
})

describe("intervalDaysForStreak", () => {
  it("returns zero before any success", () => {
    expect(intervalDaysForStreak(0)).toBe(0)
    expect(intervalDaysForStreak(-3)).toBe(0)
    expect(intervalDaysForStreak(Number.NaN)).toBe(0)
  })

  it("walks through every box and then caps at 35 days", () => {
    const expected = [1, 3, 7, 16, 35, 35, 35]
    expected.forEach((days, index) => {
      expect(intervalDaysForStreak(index + 1)).toBe(days)
    })
    expect(REVIEW_INTERVAL_DAYS).toEqual([1, 3, 7, 16, 35])
  })

  it("normalizes fractional and infinite streak counts", () => {
    expect(intervalDaysForStreak(1.9)).toBe(1)
    expect(intervalDaysForStreak(Number.POSITIVE_INFINITY)).toBe(0)
  })
})

describe("updateReviewState", () => {
  it("brings a wrong answer back after ten minutes and resets progress", () => {
    const state = updateReviewState(
      makeState({ intervalDays: 7, successStreak: 3, lastCorrect: true }),
      false,
      NOW_ISO,
    )

    expect(state).toEqual({
      dueAt: new Date(NOW_MS + 10 * 60 * 1000).toISOString(),
      intervalDays: 0,
      successStreak: 0,
      lastCorrect: false,
      lastAnsweredAt: NOW_ISO,
    })
    expect(WRONG_ANSWER_DELAY_MINUTES).toBe(10)
    expect(WRONG_ANSWER_DELAY_MS).toBe(10 * 60 * 1000)
  })

  it("moves a first correct answer to the one-day box", () => {
    const state = updateReviewState(createReviewState(NOW_ISO), true, NOW_ISO)

    expect(state).toEqual({
      dueAt: new Date(NOW_MS + DAY_MS).toISOString(),
      intervalDays: 1,
      successStreak: 1,
      lastCorrect: true,
      lastAnsweredAt: NOW_ISO,
    })
  })

  it("progresses through 1, 3, 7, 16 and 35 days on consecutive correct answers", () => {
    let state = createReviewState(NOW_ISO)

    const expected = [1, 3, 7, 16, 35, 35, 35]
    expected.forEach((days, index) => {
      state = updateReviewState(state, true, NOW_ISO)
      expect(state.successStreak).toBe(index + 1)
      expect(state.intervalDays).toBe(days)
      expect(Date.parse(state.dueAt) - NOW_MS).toBe(days * DAY_MS)
      expect(state.lastCorrect).toBe(true)
    })
  })

  it("resets the box after a wrong answer following a long streak", () => {
    let state = createReviewState(NOW_ISO)
    for (let i = 0; i < 6; i += 1) {
      state = updateReviewState(state, true, NOW_ISO)
    }
    expect(state.intervalDays).toBe(35)

    state = updateReviewState(state, false, NOW_ISO)
    expect(state.intervalDays).toBe(0)
    expect(state.successStreak).toBe(0)
    expect(state.lastCorrect).toBe(false)
  })

  it("does not mutate the previous state", () => {
    const previous = makeState({ intervalDays: 3, successStreak: 2, lastCorrect: true })
    const snapshot = { ...previous }

    updateReviewState(previous, true, NOW_ISO)

    expect(previous).toEqual(snapshot)
  })

  it("accepts Date and epoch-millisecond now values", () => {
    const fromDate = updateReviewState(createReviewState(NOW_ISO), true, new Date(NOW_MS))
    const fromNumber = updateReviewState(createReviewState(NOW_ISO), true, NOW_MS)

    expect(fromDate.dueAt).toBe(new Date(NOW_MS + DAY_MS).toISOString())
    expect(fromNumber).toEqual(fromDate)
  })

  it("recovers from a corrupted success streak", () => {
    const state = updateReviewState(makeState({ successStreak: Number.NaN }), true, NOW_ISO)

    expect(state.successStreak).toBe(1)
    expect(state.intervalDays).toBe(1)
  })

  it("schedules from the epoch when now is invalid, without throwing", () => {
    const state = updateReviewState(createReviewState(NOW_ISO), true, "not a date")

    expect(state.lastAnsweredAt).toBe(EPOCH_ISO)
    expect(state.dueAt).toBe(new Date(DAY_MS).toISOString())
  })
})

describe("recordReviewAnswer", () => {
  it("creates state on the first answer", () => {
    const state = recordReviewAnswer(undefined, true, NOW_ISO)

    expect(state).toEqual({
      dueAt: new Date(NOW_MS + DAY_MS).toISOString(),
      intervalDays: 1,
      successStreak: 1,
      lastCorrect: true,
      lastAnsweredAt: NOW_ISO,
    })
  })

  it("updates an existing state", () => {
    const existing = createReviewState(NOW_ISO)
    const state = recordReviewAnswer(existing, false, NOW_ISO)

    expect(state.successStreak).toBe(0)
    expect(state.lastCorrect).toBe(false)
    expect(Date.parse(state.dueAt) - NOW_MS).toBe(WRONG_ANSWER_DELAY_MS)
  })
})

describe("isDue", () => {
  const state = makeState({ dueAt: NOW_ISO })

  it("is due when the due time is now or in the past", () => {
    expect(isDue(state, NOW_ISO)).toBe(true)
    expect(isDue(state, NOW_MS + 1)).toBe(true)
    expect(isDue(state, "2026-01-07T12:00:00.000Z")).toBe(false)
  })

  it("is not due one millisecond before the due time", () => {
    expect(isDue(state, NOW_MS - 1)).toBe(false)
  })

  it("treats an unreadable dueAt as due", () => {
    expect(isDue(makeState({ dueAt: "not a date" }), NOW_ISO)).toBe(true)
    expect(isDue(makeState({ dueAt: "" }), NOW_ISO)).toBe(true)
  })

  it("treats an unreadable now as due rather than hiding the item", () => {
    expect(isDue(state, "not a date")).toBe(true)
    expect(isDue(state, new Date("invalid"))).toBe(true)
    expect(isDue(state, Number.NaN)).toBe(true)
  })
})

describe("isMastered", () => {
  it("is false below the top box", () => {
    expect(isMastered(makeState({ intervalDays: 16, successStreak: 4 }))).toBe(false)
    expect(isMastered(makeState())).toBe(false)
  })

  it("is true in the top box", () => {
    expect(isMastered(makeState({ intervalDays: MASTERED_INTERVAL_DAYS }))).toBe(true)
  })

  it("is true after a full run of correct answers", () => {
    expect(isMastered(makeState({ successStreak: MASTERED_SUCCESS_STREAK }))).toBe(true)
  })
})

describe("getDueItems", () => {
  const due = makeItem("calculations", "due", makeState({ dueAt: "2026-01-08T11:00:00.000Z" }))
  const future = makeItem(
    "calculations",
    "future",
    makeState({ dueAt: "2026-01-09T12:00:00.000Z" }),
  )
  const invalid = makeItem("biomolecules", "invalid", makeState({ dueAt: "broken" }))

  it("keeps only due items and preserves input order", () => {
    expect(getDueItems([future, invalid, due], NOW_ISO)).toEqual([invalid, due])
  })

  it("returns a new array and leaves the input untouched", () => {
    const items = [future, due]
    const result = getDueItems(items, NOW_ISO)

    expect(result).not.toBe(items)
    expect(items).toEqual([future, due])
  })

  it("carries opaque context through untouched", () => {
    const context = { templateId: "t-1", prompt: "How many moles?" }
    const item = makeItem("calculations", "ctx", makeState({ dueAt: NOW_ISO }), context)

    const [result] = getDueItems([item], NOW_ISO)
    expect(result.context).toBe(context)
  })
})

describe("sortDueItems", () => {
  it("sorts earliest due first", () => {
    const later = makeItem(
      "calculations",
      "later",
      makeState({ dueAt: "2026-01-08T13:00:00.000Z" }),
    )
    const earlier = makeItem(
      "calculations",
      "earlier",
      makeState({ dueAt: "2026-01-08T11:00:00.000Z" }),
    )

    expect(sortDueItems([later, earlier]).map((item) => item.itemKey)).toEqual(["earlier", "later"])
  })

  it("breaks due-time ties by section, then item key, using code points", () => {
    const calcB = makeItem("calculations", "b", makeState())
    const calcA = makeItem("calculations", "a", makeState())
    const bioZ = makeItem("biomolecules", "z", makeState())

    expect(sortDueItems([calcB, bioZ, calcA]).map((item) => item.itemKey)).toEqual(["z", "a", "b"])
  })

  it("puts unreadable due dates first", () => {
    const valid = makeItem("calculations", "valid", makeState({ dueAt: NOW_ISO }))
    const invalid = makeItem("calculations", "invalid", makeState({ dueAt: "broken" }))

    expect(sortDueItems([valid, invalid]).map((item) => item.itemKey)).toEqual(["invalid", "valid"])
  })

  it("does not mutate the input array", () => {
    const first = makeItem("calculations", "first", makeState({ dueAt: NOW_ISO }))
    const second = makeItem(
      "calculations",
      "second",
      makeState({ dueAt: "2026-01-07T12:00:00.000Z" }),
    )
    const items = [first, second]

    const result = sortDueItems(items)

    expect(result).not.toBe(items)
    expect(items).toEqual([first, second])
    expect(result.map((item) => item.itemKey)).toEqual(["second", "first"])
  })

  it("is deterministic for the same input", () => {
    const items = [
      makeItem("calculations", "b", makeState({ dueAt: "2026-01-08T13:00:00.000Z" })),
      makeItem("biomolecules", "a", makeState({ dueAt: NOW_ISO })),
      makeItem("calculations", "a", makeState({ dueAt: NOW_ISO })),
    ]

    const firstRun = sortDueItems(items).map((item) => `${item.section}:${item.itemKey}`)
    const secondRun = sortDueItems(items).map((item) => `${item.section}:${item.itemKey}`)
    expect(firstRun).toEqual(secondRun)
  })
})

describe("getDueItemsSorted", () => {
  it("filters out future items and returns the queue in order", () => {
    const items = [
      makeItem("calculations", "future", makeState({ dueAt: "2026-01-10T12:00:00.000Z" })),
      makeItem("calculations", "later", makeState({ dueAt: NOW_ISO })),
      makeItem("biomolecules", "bio", makeState({ dueAt: "2026-01-08T11:00:00.000Z" })),
      makeItem("calculations", "calc", makeState({ dueAt: "2026-01-08T11:00:00.000Z" })),
    ]

    expect(getDueItemsSorted(items, NOW_ISO).map((item) => item.itemKey)).toEqual([
      "bio",
      "calc",
      "later",
    ])
  })
})

describe("summarizeReviewStates", () => {
  it("returns zero counts for an empty list", () => {
    expect(summarizeReviewStates([], NOW_ISO)).toEqual({ due: 0, total: 0, mastered: 0 })
  })

  it("counts due, total and mastered states", () => {
    const states = [
      makeState({ dueAt: "2026-01-08T11:00:00.000Z" }),
      makeState({ dueAt: "2026-01-09T12:00:00.000Z", intervalDays: 1 }),
      makeState({
        dueAt: "2026-02-12T12:00:00.000Z",
        intervalDays: MASTERED_INTERVAL_DAYS,
        successStreak: MASTERED_SUCCESS_STREAK,
        lastCorrect: true,
        lastAnsweredAt: NOW_ISO,
      }),
    ]

    expect(summarizeReviewStates(states, NOW_ISO)).toEqual({ due: 1, total: 3, mastered: 1 })
  })

  it("counts an unreadable due date as due", () => {
    const states = [makeState({ dueAt: "broken" }), makeState({ dueAt: NOW_ISO })]

    expect(summarizeReviewStates(states, NOW_ISO).due).toBe(2)
  })

  it("treats every item as due when now is unreadable", () => {
    const states = [
      makeState({ dueAt: "2026-01-09T12:00:00.000Z" }),
      makeState({ dueAt: "2026-01-10T12:00:00.000Z" }),
    ]

    expect(summarizeReviewStates(states, "broken")).toEqual({ due: 2, total: 2, mastered: 0 })
  })
})

describe("summarizeReviewItems", () => {
  it("summarizes items and ignores their opaque context", () => {
    const items = [
      makeItem("calculations", "a", makeState({ dueAt: NOW_ISO }), { templateId: "t-1" }),
      makeItem(
        "biomolecules",
        "b",
        makeState({
          dueAt: "2026-02-12T12:00:00.000Z",
          intervalDays: 35,
          successStreak: 5,
          lastCorrect: true,
          lastAnsweredAt: NOW_ISO,
        }),
        { questionId: "q-1" },
      ),
      makeItem("calculations", "c", makeState({ dueAt: "2026-01-09T12:00:00.000Z" })),
    ]

    expect(summarizeReviewItems(items, NOW_ISO)).toEqual({ due: 1, total: 3, mastered: 1 })
  })

  it("returns zero counts for an empty list", () => {
    expect(summarizeReviewItems([], NOW_ISO)).toEqual({ due: 0, total: 0, mastered: 0 })
  })
})
