import { describe, expect, it } from "vitest"
import {
  appendResponseHistory,
  type BiomoleculeResponseEntry,
  clearResponseHistory,
  loadResponseHistory,
  missedQuestions,
} from "@/lib/learning/biomolecule-response-history"
import type { QuizQuestion } from "@/lib/molecules/quiz"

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

const question = (uid: string) => ({ uid, type: "nameToLetter", targetId: "ala" }) as QuizQuestion

function entry(id: string, correct: number): BiomoleculeResponseEntry {
  return {
    id,
    completedAt: "2026-01-01T00:00:00.000Z",
    categorySlug: "aminokyseliny",
    scope: "aminokyseliny",
    categoryName: "Aminokyseliny",
    mode: "easy",
    correct,
    total: 2,
    answers: [
      { question: question(`${id}-1`), selectedKey: "A", correct: true },
      { question: question(`${id}-2`), selectedKey: "G", correct: correct === 2 },
    ],
  }
}

describe("biomolecule response history", () => {
  it("loads an empty list for a new user", () => {
    expect(loadResponseHistory("u1", memoryStorage())).toEqual([])
  })

  it("prepends entries, deduplicates ids, and caps the list", () => {
    const storage = memoryStorage()
    let list: BiomoleculeResponseEntry[] = []
    for (let i = 0; i < 25; i++) {
      list = appendResponseHistory("u1", entry(`e${i}`, 1), storage)
    }
    expect(list).toHaveLength(20)
    expect(list[0]?.id).toBe("e24")
    expect(loadResponseHistory("u1", storage)).toHaveLength(20)

    list = appendResponseHistory("u1", entry("e24", 2), storage)
    expect(list).toHaveLength(20)
    expect(list[0]?.correct).toBe(2)
  })

  it("ignores corrupt storage and clears per user", () => {
    const storage = memoryStorage()
    storage.setItem("biocal:biomolecules:responses:v1:u1", "{nope")
    expect(loadResponseHistory("u1", storage)).toEqual([])
    appendResponseHistory("u1", entry("e1", 1), storage)
    appendResponseHistory("u2", entry("e2", 1), storage)
    clearResponseHistory("u1", storage)
    expect(loadResponseHistory("u1", storage)).toEqual([])
    expect(loadResponseHistory("u2", storage)).toHaveLength(1)
  })

  it("extracts only the questions the student missed", () => {
    const missed = missedQuestions(entry("e1", 1))
    expect(missed.map((question) => question.uid)).toEqual(["e1-2"])
  })
})
