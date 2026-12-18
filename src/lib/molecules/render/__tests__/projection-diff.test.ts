import { describe, expect, it } from "vitest"
import type { ProjectionSpec } from "@/lib/molecules/render/projection"
import {
  compareProjections,
  projectionSubstituentKey,
} from "@/lib/molecules/render/projection-diff"

const GLUCOSE: ProjectionSpec = {
  type: "haworth",
  ringSize: 6,
  substituents: [
    { atom: "C1", group: "OH", side: "up" },
    { atom: "C2", group: "OH", side: "down" },
    { atom: "C3", group: "OH", side: "up" },
    { atom: "C4", group: "OH", side: "down" },
    { atom: "C5", group: "CH₂OH", side: "up" },
  ],
}

describe("compareProjections", () => {
  it("isolates one substituent-side difference and keeps the ring shared", () => {
    const galactose: ProjectionSpec = {
      ...GLUCOSE,
      substituents: GLUCOSE.substituents.map((substituent) =>
        substituent.atom === "C4" ? { ...substituent, side: "up" as const } : substituent,
      ),
    }
    const diff = compareProjections(GLUCOSE, galactose)
    expect(diff.changes).toEqual([
      { kind: "side", atom: "C4", group: "OH", selectedSide: "down", correctSide: "up" },
    ])
    const key = projectionSubstituentKey({ atom: "C4", group: "OH", side: "down" })
    expect(diff.selected.keys).toEqual(new Set([key]))
    expect(diff.correct.keys).toEqual(new Set([key]))
    expect(diff.selected.keys.has("ring")).toBe(false)
  })

  it("distinguishes missing and extra substituents", () => {
    const deoxy: ProjectionSpec = {
      ...GLUCOSE,
      substituents: GLUCOSE.substituents.filter((substituent) => substituent.atom !== "C2"),
    }
    const missing = compareProjections(deoxy, GLUCOSE)
    expect(missing.changes).toEqual([{ kind: "missing", atom: "C2", group: "OH" }])
    expect(missing.selected.keys.size).toBe(0)
    expect(missing.correct.keys.size).toBe(1)

    const extra = compareProjections(GLUCOSE, deoxy)
    expect(extra.changes).toEqual([{ kind: "extra", atom: "C2", group: "OH" }])
    expect(extra.selected.keys.size).toBe(1)
  })

  it("marks the whole projection when ring geometry differs", () => {
    const diff = compareProjections(GLUCOSE, { ...GLUCOSE, ringSize: 5 })
    expect(diff.changes).toEqual([{ kind: "ring" }])
    expect(diff.selected.all).toBe(true)
    expect(diff.correct.all).toBe(true)
  })

  it("returns no changes for identical projections", () => {
    const diff = compareProjections(GLUCOSE, { ...GLUCOSE, showHydrogens: true })
    expect(diff.changes).toEqual([])
    expect(diff.selected.keys.size).toBe(0)
    expect(diff.correct.keys.size).toBe(0)
  })
})
