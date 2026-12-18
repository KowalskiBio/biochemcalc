import type {
  HaworthSide,
  HaworthSubstituent,
  ProjectionSpec,
} from "@/lib/molecules/render/projection"

export interface ProjectionHighlight {
  /** Semantic ring/substituent keys to colour red; every other element is grey. */
  keys: ReadonlySet<string>
  /** Ring-form mismatch: there is no reliable shared projection geometry. */
  all?: boolean
}

export type ProjectionChange =
  | {
      kind: "side"
      atom: string
      group: string
      selectedSide: HaworthSide
      correctSide: HaworthSide
    }
  | { kind: "missing"; atom: string; group: string }
  | { kind: "extra"; atom: string; group: string }
  | { kind: "ring" }

export interface ProjectionDiff {
  selected: ProjectionHighlight
  correct: ProjectionHighlight
  changes: ProjectionChange[]
}

/** Stable semantic key shared by drawProjection and the comparison view. */
export function projectionSubstituentKey(substituent: HaworthSubstituent): string {
  const group = substituent.group.replace(/[₀-₉]/g, (sub) => String("₀₁₂₃₄₅₆₇₈₉".indexOf(sub)))
  return `substituent:${substituent.atom}:${group}`
}

/** Compare declarative teaching projections without relying on atom order. */
export function compareProjections(
  selected: ProjectionSpec,
  correct: ProjectionSpec,
): ProjectionDiff {
  const selectedKeys = new Set<string>()
  const correctKeys = new Set<string>()
  const changes: ProjectionChange[] = []

  if (
    selected.ringSize !== correct.ringSize ||
    (selected.anomericCarbon ?? 1) !== (correct.anomericCarbon ?? 1)
  ) {
    return {
      selected: { keys: selectedKeys, all: true },
      correct: { keys: correctKeys, all: true },
      changes: [{ kind: "ring" }],
    }
  }

  const selectedGroups = new Map<string, HaworthSubstituent[]>()
  const correctGroups = new Map<string, HaworthSubstituent[]>()
  for (const substituent of selected.substituents) {
    const key = projectionSubstituentKey(substituent)
    selectedGroups.set(key, [...(selectedGroups.get(key) ?? []), substituent])
  }
  for (const substituent of correct.substituents) {
    const key = projectionSubstituentKey(substituent)
    correctGroups.set(key, [...(correctGroups.get(key) ?? []), substituent])
  }

  for (const key of new Set([...selectedGroups.keys(), ...correctGroups.keys()])) {
    const selectedGroup = selectedGroups.get(key) ?? []
    const correctGroup = correctGroups.get(key) ?? []
    // Duplicate labels make the intended teaching position ambiguous. Mark
    // them different but leave the textual explanation generic.
    if (selectedGroup.length > 1 || correctGroup.length > 1) {
      selectedKeys.add(key)
      correctKeys.add(key)
      continue
    }
    const selectedSubstituent = selectedGroup[0]
    const correctSubstituent = correctGroup[0]
    if (selectedSubstituent !== undefined && correctSubstituent !== undefined) {
      if (selectedSubstituent.side === correctSubstituent.side) continue
      selectedKeys.add(key)
      correctKeys.add(key)
      changes.push({
        kind: "side",
        atom: selectedSubstituent.atom,
        group: selectedSubstituent.group,
        selectedSide: selectedSubstituent.side,
        correctSide: correctSubstituent.side,
      })
      continue
    }
    if (selectedSubstituent !== undefined) {
      selectedKeys.add(key)
      changes.push({
        kind: "extra",
        atom: selectedSubstituent.atom,
        group: selectedSubstituent.group,
      })
    }
    if (correctSubstituent !== undefined) {
      correctKeys.add(key)
      changes.push({
        kind: "missing",
        atom: correctSubstituent.atom,
        group: correctSubstituent.group,
      })
    }
  }

  return {
    selected: { keys: selectedKeys },
    correct: { keys: correctKeys },
    changes,
  }
}
