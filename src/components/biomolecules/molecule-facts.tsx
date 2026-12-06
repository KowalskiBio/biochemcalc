import { RichText } from "@/components/ui/rich-text"

/** Every newline-delimited teaching fact, preserving rich-text markup. */
export function MoleculeFacts({ facts }: { facts: readonly string[] }) {
  if (facts.length === 0) return null
  return (
    <ul className="list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
      {facts.map((fact) => (
        <li key={fact}>
          <RichText text={fact} />
        </li>
      ))}
    </ul>
  )
}
