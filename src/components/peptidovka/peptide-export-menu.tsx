import { ChevronDown, Download } from "lucide-react"
import { useState } from "react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useToast } from "@/hooks/use-toast"
import { cs } from "@/i18n/cs"
import { exportStructureAsPng, exportStructureAsSvg } from "@/lib/molecules/render/export-structure"
import type { PeptideBackboneLayout } from "@/lib/peptides/backbone"
import { useThemeStore } from "@/stores/ui-store"

type ExportFormat = "svg" | "png"

export interface PeptideExportMenuProps {
  smiles: string
  orientationDeg: number
  monochrome?: boolean
  /** N→C one-letter chain, used for the filename and the SVG title. */
  chain?: string
  fileName?: string
  /**
   * Backbone bending shared with the on-screen `StructureView`, so the
   * exported SVG/PNG matches the question exactly. See
   * `StructureViewProps.peptideBackbone`.
   */
  peptideBackbone?: PeptideBackboneLayout
  className?: string
}

/**
 * Export the currently displayed peptide as a transparent SVG or a
 * high-resolution PNG. The export uses the same orientation, colour mode and
 * theme as the on-screen structure, so what the user sees is what they get.
 */
export function PeptideExportMenu({
  smiles,
  orientationDeg,
  monochrome = false,
  chain,
  fileName,
  peptideBackbone,
  className,
}: PeptideExportMenuProps) {
  const [exporting, setExporting] = useState<ExportFormat | null>(null)
  const { toast } = useToast()
  const theme = useThemeStore()
  const strings = cs.peptidovka.export
  const structureTitle = cs.peptidovka.structureLabel

  const runExport = async (format: ExportFormat) => {
    if (exporting !== null) return
    setExporting(format)
    const baseName = fileName ?? (chain === undefined ? "peptid" : `peptid-${chain}`)
    const options = {
      smiles,
      orientationDeg,
      monochrome,
      theme,
      peptideBackbone,
      fileName: baseName,
      title: chain === undefined ? structureTitle : `${structureTitle} (${chain})`,
    }
    try {
      if (format === "svg") await exportStructureAsSvg(options)
      else await exportStructureAsPng(options)
    } catch {
      toast({ title: strings.error, variant: "destructive" })
    } finally {
      setExporting(null)
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={className}
          disabled={exporting !== null}
          aria-label={strings.action}
        >
          <Download className="size-3.5" strokeWidth={1.75} />
          {exporting === null ? strings.action : strings.exporting}
          <ChevronDown className="size-3.5" strokeWidth={1.75} />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void runExport("svg")}>{strings.svg}</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void runExport("png")}>{strings.png}</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
