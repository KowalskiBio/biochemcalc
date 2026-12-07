import { describe, expect, it } from "vitest"
import {
  answersForRun,
  clearTestRun,
  loadTestRun,
  type StoredTestRun,
  saveTestRun,
} from "@/lib/learning/test-draft"
import type { TestSessionView } from "@/lib/types"

function memoryStorage(overrides: Partial<Storage> = {}): Storage {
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
    ...overrides,
  }
}

const session = (id: string): TestSessionView => ({
  sessionId: id,
  startedAt: "2026-01-01T12:00:00Z",
  questions: [],
})

const run = (id: string): StoredTestRun => ({
  session: session(id),
  input: { topicId: "t1", kind: "prubezny", timeLimitSeconds: 1200 },
  answers: { a: { answers: ["1,5"] } },
  clockOffsetMs: 1234,
  submittedAnswers: { a: { answers: ["1,5"] } },
  gradedAttemptIds: ["a"],
  failedAttemptIds: ["a"],
  failures: [{ attemptId: "a", message: "Síť nedostupná" }],
})

describe("test draft storage", () => {
  it("round-trips a run and clears it", () => {
    const storage = memoryStorage()
    saveTestRun("u1", run("s1"), storage)
    expect(loadTestRun("u1", storage)).toEqual(run("s1"))
    clearTestRun("u1", storage)
    expect(loadTestRun("u1", storage)).toBeNull()
  })

  it("isolates drafts per account", () => {
    const storage = memoryStorage()
    saveTestRun("u1", run("s1"), storage)
    saveTestRun("u2", run("s2"), storage)
    expect(loadTestRun("u1", storage)?.session.sessionId).toBe("s1")
    expect(loadTestRun("u2", storage)?.session.sessionId).toBe("s2")
  })

  it("rejects corrupt JSON and structurally invalid runs", () => {
    const storage = memoryStorage()
    storage.setItem("biocal:calculations:test-run:v1:u1", "{not json")
    expect(loadTestRun("u1", storage)).toBeNull()
    storage.setItem("biocal:calculations:test-run:v1:u1", JSON.stringify({ session: {} }))
    expect(loadTestRun("u1", storage)).toBeNull()
    storage.setItem(
      "biocal:calculations:test-run:v1:u1",
      JSON.stringify({ session: { sessionId: "s", questions: [] }, answers: null }),
    )
    expect(loadTestRun("u1", storage)).toBeNull()
  })

  it("swallows quota/private-mode write and remove failures", () => {
    const storage = memoryStorage({
      setItem: () => {
        throw new DOMException("quota", "QuotaExceededError")
      },
      removeItem: () => {
        throw new DOMException("denied", "SecurityError")
      },
    })
    expect(() => saveTestRun("u1", run("s1"), storage)).not.toThrow()
    expect(() => clearTestRun("u1", storage)).not.toThrow()
  })

  it("returns no answers for a different session", () => {
    const stored = run("s1")
    expect(answersForRun(stored, "s1")).toEqual(stored.answers)
    expect(answersForRun(stored, "s2")).toEqual({})
    expect(answersForRun(null, "s1")).toEqual({})
  })

  it("does nothing without a user id", () => {
    const storage = memoryStorage()
    saveTestRun(undefined, run("s1"), storage)
    expect(storage.length).toBe(0)
    expect(loadTestRun(undefined, storage)).toBeNull()
    expect(loadTestRun(null, storage)).toBeNull()
  })
})
