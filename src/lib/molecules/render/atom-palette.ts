// The app atom palette for biomolecule depictions – the hexes heteroatom
// labels take instead of RDKit's legacy CPK defaults.
//
// RDKit draws with the paper-era CPK set (pure red #FF0000 oxygen, pure blue
// #0000FF nitrogen) tuned for a white page: on the app's backgrounds
// (#F2F3EC light, #101613 dark) the saturated primaries glare. The remap borrows
// the Tailwind v3 -600 accent hexes the calculations module already uses for
// its X/Y/Z variables (VARIABLE_COLORS in src/lib/render-question-text.tsx), so
// a glucose ring oxygen and a calculation variable speak one accent language.
// Like the variable accents, the same hexes serve both themes – the atom
// letter itself carries identity, so the -600 shades need no per-theme
// variant. The neutral carbon ink sits just off pure black/white
// (applyTheme in svg-post.ts swaps one for the other, and Mistr's single-ink
// monochrome mode draws the whole structure in it).
//
// Metals and every other element without an accent (Se, halogens, boron, …)
// draw through a separate channel: this RDKit build has no default palette
// entry for most of them, so they would emit plain black and vanish into the
// neutral ink – and halogens would glare in RDKit's saturated hues.
// drawDetailsJson (rdkit-engine.ts) therefore passes an atomColourPalette
// keyed by atomic number that paints everything except C/H/N/O/S/P with a
// sentinel colour the remap table below turns into the shared fallback grey.
//
// Scope is deliberately the four heteroatoms this app's biomolecules actually
// contain: oxygen everywhere, nitrogen in amino acids / bases / nucleotides /
// porphyrins, sulfur in cysteine and methionine, phosphorus in nucleotides.
// No halogenated molecule exists in the seed data, but the fallback palette
// already covers halogens, so one arriving later lands grey automatically.

/** Oxygen – Tailwind red-600; softens RDKit's pure red into the app's red accent. */
export const ATOM_COLOR_OXYGEN = "#DC2626"
/** Nitrogen – Tailwind blue-600; softens RDKit's pure blue into the app's blue accent. */
export const ATOM_COLOR_NITROGEN = "#2563EB"
/**
 * Sulfur – keeps RDKit's classic yellow #CCCC00. An orange retune read as
 * unnatural for sulfur (and risked confusion with phosphorus), while the
 * yellow holds up on both app backgrounds well enough once the glaring
 * oxygen/nitrogen primaries are gone – and the S letter carries identity.
 * Deliberately absent from the remap table so it passes through untouched.
 */
export const ATOM_COLOR_SULFUR = "#CCCC00"
/**
 * Phosphorus – Tailwind orange-600; RDKit's own phosphorus hue (#FF7F00) is
 * already orange, so this is a softening, not a re-hueing. Sulfur stays yellow,
 * so the two warm-family heteroatoms never share a hex.
 */
export const ATOM_COLOR_PHOSPHORUS = "#EA580C"

/**
 * Fallback grey – Tailwind slate-500. One shared "steel" accent for every
 * atom without its own colour: the single-atom metal centres (Fe in heme,
 * Mg in chlorophyll, Co in B12), selenium (grouped with the metals on
 * purpose so selenocystein's Se does not vanish into the neutral ink), and
 * anything else rare (boron, halogens, …). Grey-blue reads metallic/neutral
 * without colliding with the four heteroatom accents, and stays legible on
 * both themes. The same hex serves light and dark, like every other palette
 * entry.
 */
export const ATOM_COLOR_FALLBACK = "#64748B"
/**
 * The sentinel the draw-level palette paints accent-less elements with,
 * before the remap table below turns it into ATOM_COLOR_FALLBACK. RDKit
 * truncates each channel to int(value × 255), so the three values are chosen
 * to land exactly: 0.5 → 7F, 0.25 → 3F, 0.75 → BF. Deliberately a hue
 * nothing else emits.
 */
export const FALLBACK_PALETTE_SENTINEL = "#7F3FBF"
/**
 * Atomic numbers that keep their own colour instead of the fallback grey:
 * C and H carry the neutral ink (RDKit's black, themed by applyNeutralInk)
 * and N/O/P/S carry the four heteroatom accents above.
 */
const ELEMENTS_WITH_OWN_COLOUR = new Set([1, 6, 7, 8, 15, 16])
/**
 * Draw-option palette (atomic-number keys, [r,g,b] floats 0–1) handed to
 * RDKit's `get_svg_with_highlights`. Keys are atomic numbers – element-symbol
 * keys throw a WASM exception. The palette merges with (and for entries
 * present here overrides) RDKit's defaults, so F/Cl/Br/I lose their saturated
 * stock hues and land in the fallback grey like every other accent-less
 * element. Generated over the full periodic table so a new seed molecule can
 * never meet an uncoloured element.
 */
export const FALLBACK_ATOM_COLOUR_PALETTE: Readonly<Record<string, number[]>> = Object.fromEntries(
  Array.from({ length: 118 }, (_, index) => index + 1)
    .filter((atomicNumber) => !ELEMENTS_WITH_OWN_COLOUR.has(atomicNumber))
    .map((atomicNumber) => [String(atomicNumber), [0.5, 0.25, 0.75]]),
)

/**
 * Neutral ink – carbon chains and hydrogens – in the light theme. Not pure
 * black: the theme's darkest surface tone (--color-sidebar #16281F in
 * tokens.css), which softens the depiction against the paper background
 * without losing the skeletal contrast.
 */
export const ATOM_COLOR_NEUTRAL = "#16281F"
/**
 * Neutral ink in the dark theme (applyTheme swaps the light ink for it).
 * Not pure white: near-white with a warm/paper bias (#FCFCF8) so dark-mode
 * structures stop flaring against the muted palette.
 */
export const ATOM_COLOR_NEUTRAL_DARK = "#FCFCF8"

/**
 * RDKit's default heteroatom hexes → the app palette, keys uppercase. The
 * values are the ones the WASM build actually emits (verified molecule by
 * molecule), including its channel truncation: phosphorus 0.5×255 lands on
 * 7F, not 80 – the 80 alias only guards a future RDKit that rounds. Both the
 * fill/stroke attributes and the inline `style="fill:#…"` fragments carry
 * these hexes, so applyTheme matches case-insensitively on both.
 */
export const RDKIT_DEFAULT_ATOM_COLORS: Readonly<Record<string, string>> = {
  "#FF0000": ATOM_COLOR_OXYGEN,
  "#0000FF": ATOM_COLOR_NITROGEN,
  // Sulfur's #CCCC00 intentionally has no entry: it passes through unretuned.
  "#FF7F00": ATOM_COLOR_PHOSPHORUS,
  "#FF8000": ATOM_COLOR_PHOSPHORUS,
  // Our own sentinel: what the draw-level fallback palette emits for every
  // element without its own accent (metals, Se, halogens, boron, …).
  "#7F3FBF": ATOM_COLOR_FALLBACK,
}
