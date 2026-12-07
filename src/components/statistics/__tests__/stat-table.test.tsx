// @vitest-environment jsdom
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { StatTable, type StatTableRow, statSearchKey } from "@/components/statistics/stat-table"

const rows: StatTableRow[] = [
  { key: "u1", label: "jana", answered: 2, correct: 1 },
  { key: "u2", label: "petr", answered: 2, correct: 2 },
  { key: "u3", label: "Žofie", answered: 1, correct: 0 },
  { key: "u4", label: "adam", answered: 1, correct: 1 },
]

describe("StatTable", () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("keeps long tables in a bounded scroll area and filters rows by search", async () => {
    await act(async () => {
      root.render(
        <StatTable
          title="Podle studentů"
          description="Studenti řazení od nejslabší úspěšnosti."
          rows={rows}
          labelColumn="Student"
          emptyText="Žádná data"
          searchPlaceholder="Hledat studenta…"
        />,
      )
    })

    expect(container.innerHTML).toContain("max-h-72")
    expect(container.innerHTML).toContain("sticky")
    expect(container.querySelectorAll("tbody tr")).toHaveLength(4)

    const input = container.querySelector<HTMLInputElement>('input[type="search"]')
    expect(input).not.toBeNull()
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set
    await act(async () => {
      setValue?.call(input, "zof")
      input?.dispatchEvent(new Event("input", { bubbles: true }))
    })

    expect(container.querySelectorAll("tbody tr")).toHaveLength(1)
    expect(container.textContent).toContain("Žofie")
    expect(container.textContent).not.toContain("jana")
  })

  it("matches without case or Czech diacritics", () => {
    expect(statSearchKey("Příliš žluťoučký")).toBe(statSearchKey("prilis zlutoucky"))
  })
})
