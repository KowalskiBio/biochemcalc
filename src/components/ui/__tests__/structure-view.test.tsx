// @vitest-environment jsdom

import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { StructureView } from "@/components/ui/structure-view"

describe("StructureView canvas dimensions", () => {
  it("keeps the original square canvas by default", () => {
    const html = renderToStaticMarkup(<StructureView smiles="CC" size={150} />)

    expect(html).toContain('style="width:150px;height:150px"')
    expect(html).toContain('<svg width="150" height="150" aria-hidden="true"')
  })

  it("supports an opt-in rectangular canvas", () => {
    const html = renderToStaticMarkup(<StructureView smiles="CC" size={472} height={276} />)

    expect(html).toContain('style="width:472px;height:276px"')
    expect(html).toContain('<svg width="472" height="276" aria-hidden="true"')
  })
})
