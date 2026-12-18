import { beforeAll, describe, expect, it } from "vitest"
import type { Point } from "@/lib/molecules/orientation"
import { haworthLayoutOf } from "@/lib/molecules/render/haworth-rdkit"
import { ensureRdkit } from "@/lib/molecules/render/rdkit-engine"

const INOSINE = "C1=NC2=C(N1[C@H]3[C@@H]([C@@H]([C@H](O3)CO)O)O)NC(=O)N=C2"
const INOSINE_REVERSED = "OC[C@H]1O[C@@H](N2C=NC3=C2NC(=O)N=C3)[C@H](O)[C@@H]1O"
const NAD =
  "NC(=O)c1ccc[n+]([C@@H]2O[C@H](COP(=O)(O)OP(=O)(O)OC[C@@H]3[C@H]([C@H]([C@@H](O3)N4C=NC5=C(N=CN=C54)N)O)O)[C@@H](O)[C@H]2O)c1"
const CAMP = "C1[C@@H]2[C@H]([C@H]([C@@H](O2)N3C=NC4=C(N=CN=C43)N)O)OP(=O)(O1)O"
const BOND = 24

beforeAll(async () => {
  await ensureRdkit()
})

function pair(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function pointSegmentDistance(point: Point, start: Point, end: Point): number {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  if (lengthSquared === 0) return distance(point, start)
  const t = Math.max(
    0,
    Math.min(1, ((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared),
  )
  return distance(point, { x: start.x + t * dx, y: start.y + t * dy })
}

function orientation(a: Point, b: Point, c: Point): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point): boolean {
  const first = orientation(a, b, c) * orientation(a, b, d)
  const second = orientation(c, d, a) * orientation(c, d, b)
  return first < -0.01 && second < -0.01
}

function geometryProblems(smiles: string): string[] {
  const layout = haworthLayoutOf(smiles)
  if (layout === null) return ["RDKit did not parse the molecule"]
  if (!layout.recognized) return ["the nucleotide sugar was not recognized"]
  const vertices = layout.preprocessor.graph.vertices.filter(
    (vertex) => vertex.value.element !== "H",
  )
  const atoms = vertices.map((vertex) => ({ id: vertex.id, point: vertex.position }))
  const atomById = new Map(atoms.map((atom) => [atom.id, atom]))
  const edges = (layout.preprocessor.graph.edges ?? []).flatMap((edge) => {
    const source = atomById.get(edge.sourceId)
    const target = atomById.get(edge.targetId)
    return source && target ? [{ source, target }] : []
  })
  const bonded = new Set(edges.map((edge) => pair(edge.source.id, edge.target.id)))
  const problems: string[] = []

  for (const edge of edges) {
    const length = distance(edge.source.point, edge.target.point)
    if (length < BOND * 0.65 || length > BOND * 1.5) {
      problems.push(
        `bond ${pair(edge.source.id, edge.target.id)} has length ${length.toFixed(1)} px`,
      )
    }
  }
  for (let first = 0; first < atoms.length; first++) {
    for (let second = first + 1; second < atoms.length; second++) {
      const a = atoms[first]
      const b = atoms[second]
      const separation = distance(a.point, b.point)
      if (!bonded.has(pair(a.id, b.id)) && separation < BOND * 0.55) {
        problems.push(`non-bonded atoms ${pair(a.id, b.id)} are ${separation.toFixed(1)} px apart`)
      }
    }
  }
  for (const atom of atoms) {
    for (const edge of edges) {
      if (edge.source.id === atom.id || edge.target.id === atom.id) continue
      const clearance = pointSegmentDistance(atom.point, edge.source.point, edge.target.point)
      if (clearance < BOND * 0.25) {
        problems.push(
          `atom ${atom.id} is ${clearance.toFixed(1)} px from bond ${pair(edge.source.id, edge.target.id)}`,
        )
      }
    }
  }
  for (let first = 0; first < edges.length; first++) {
    for (let second = first + 1; second < edges.length; second++) {
      const a = edges[first]
      const b = edges[second]
      if (
        a.source.id === b.source.id ||
        a.source.id === b.target.id ||
        a.target.id === b.source.id ||
        a.target.id === b.target.id
      ) {
        continue
      }
      if (segmentsCross(a.source.point, a.target.point, b.source.point, b.target.point)) {
        problems.push(
          `bonds ${pair(a.source.id, a.target.id)} and ${pair(b.source.id, b.target.id)} cross`,
        )
      }
    }
  }
  return problems
}

describe("nucleotide whole-geometry regressions", () => {
  it.each([
    ["inosine", INOSINE],
    ["inosine reversed", INOSINE_REVERSED],
    ["NAD+", NAD],
    ["cAMP", CAMP],
  ])("keeps %s bonds and heavy atoms clear", (_name, smiles) => {
    expect(geometryProblems(smiles)).toEqual([])
  })
})
