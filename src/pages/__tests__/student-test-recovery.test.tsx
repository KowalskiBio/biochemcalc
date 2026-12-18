// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { loadTestRun, saveTestRun } from "@/lib/learning/test-draft"
import type { PracticeQuestion, TestSessionView } from "@/lib/types"
import { StudentTestPage } from "@/pages/student-test-page"

const api = vi.hoisted(() => ({
  submitAnswer: vi.fn(),
  finishTest: vi.fn(),
}))

vi.mock("@/lib/student-api", () => ({
  studentApi: {
    submitAnswer: api.submitAnswer,
    finishTest: api.finishTest,
  },
}))

vi.mock("@/stores/auth-store", () => ({
  useAuthStore: (selector: (state: unknown) => unknown) =>
    selector({ user: { id: "u1", username: "jana" }, status: "authenticated" }),
}))

function memoryStorage(): Storage {
  const data = new Map<string, string>()
  return {
    get length() {
      return data.size
    },
    clear: () => data.clear(),
    getItem: (key) => data.get(key) ?? null,
    key: (index) => [...data.keys()][index] ?? null,
    removeItem: (key) => data.delete(key),
    setItem: (key, value) => data.set(key, value),
  }
}

const question = {
  attemptId: "a1",
  questionText: "Vyberte hodnotu.",
  pointValue: 2,
  mode: "closed",
  resultUnit: "",
  variables: [],
  assignedValues: {},
  assignedStrings: {},
  constants: {},
  answerSlots: [{ numericOptions: [1, 2] }],
  forceScientific: false,
} as PracticeQuestion

const session: TestSessionView = {
  sessionId: "s1",
  startedAt: "2026-01-01T12:00:00Z",
  questions: [question],
}
const input = { topicId: "t1", kind: "prubezny" } as const

function buttonWithText(container: ParentNode, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text && !candidate.disabled,
  )
  if (!button) throw new Error(`Button not found: ${text}`)
  return button
}

function optionButton(container: ParentNode, label: string): HTMLButtonElement {
  const button = [...container.querySelectorAll("button")].find((candidate) =>
    candidate.textContent?.trim().startsWith(`${label})`),
  )
  if (!button) throw new Error(`Option not found: ${label}`)
  return button
}

async function click(button: HTMLButtonElement) {
  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

describe("StudentTestPage recovery", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: memoryStorage(),
    })
    api.submitAnswer.mockReset()
    api.finishTest.mockReset()
    api.finishTest.mockResolvedValue({
      totalQuestions: 1,
      answeredCount: 1,
      correctCount: 0,
      points: 0,
      elapsedSeconds: 1,
    })
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root.render(
        <MemoryRouter
          initialEntries={[{ pathname: "/test/prubezny/active", state: { session, input } }]}
        >
          <Routes>
            <Route path="/test/:kind/active" element={<StudentTestPage />} />
            <Route path="/test/:kind/results" element={<p>Hotovo</p>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    await flush()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("locks an already-graded answer to the first submission and keeps it after reload", async () => {
    api.submitAnswer.mockRejectedValueOnce(new Error("Síť nedostupná"))

    await click(optionButton(container, "a"))
    await click(buttonWithText(container, "Odevzdat test"))
    await click(buttonWithText(document.body, "Odevzdat"))
    await flush()
    expect(api.submitAnswer).toHaveBeenCalledTimes(1)
    expect(api.submitAnswer.mock.calls[0]?.[0]).toMatchObject({
      attemptId: "a1",
      selectedOption: 1,
    })

    // The first request reached the server but its answer was lost. The
    // student edits before retrying, and the retry discovers the old grade.
    await click(optionButton(container, "b"))
    api.submitAnswer.mockRejectedValueOnce(new Error("Odpověď už byla vyhodnocena"))
    await click(buttonWithText(container, "Odevzdat test"))
    await flush()

    expect(api.submitAnswer).toHaveBeenCalledTimes(2)
    expect(api.submitAnswer.mock.calls[1]?.[0]).toMatchObject({
      attemptId: "a1",
      selectedOption: 2,
    })
    expect(api.finishTest).toHaveBeenCalledWith({ sessionId: "s1" })

    const stored = loadTestRun("u1")
    expect(stored?.submittedAnswers?.a1).toEqual({ selectedOption: 1 })
    expect(stored?.answers.a1).toEqual({ selectedOption: 1 })
    expect(stored?.gradedAttemptIds).toEqual(["a1"])
    expect(stored?.review?.[0]?.answer).toEqual({ selectedOption: 1 })

    // A reload before the final results arrive restores the lock and the
    // original answer, not the edit.
    if (stored) saveTestRun("u1", { ...stored, results: undefined })
    await act(async () => root.unmount())
    root = createRoot(container)
    await act(async () => {
      root.render(
        <MemoryRouter
          initialEntries={[{ pathname: "/test/prubezny/active", state: { session, input } }]}
        >
          <Routes>
            <Route path="/test/:kind/active" element={<StudentTestPage />} />
            <Route path="/test/:kind/results" element={<p>Hotovo</p>} />
          </Routes>
        </MemoryRouter>,
      )
    })
    await flush()

    const restored = loadTestRun("u1")
    expect(restored?.answers.a1).toEqual({ selectedOption: 1 })
    expect(optionButton(container, "a").disabled).toBe(true)
    expect(optionButton(container, "b").disabled).toBe(true)
  })
})
