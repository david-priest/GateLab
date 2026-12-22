// xfId.ts — the stable id an expected-failure test (`it.fails`) carries at the start of its title.
//
// The nightly run matches expected-failure controls by id, not by title, so a case can be reworded,
// or its family can gain or lose cases, without its approval being lost (a rename stopped the
// nightly on 2026-12-19). A title written by hand starts with a literal id, `[XF:TI-1] ...`; a
// title made in a loop starts with `${xfId("RT", format, gate, axis, comp)} ...`, an id made from
// the case's key, never from its position or wording. xfIds.test.ts checks every `it.fails` in the
// repository carries one, and that no two share it.

/** Characters an id part may keep; any other run becomes "-". */
const PART = /[^A-Za-z0-9._-]+/g;

/** A family name: a capital letter, then letters, digits, "-" or "." (no "/"). */
export const XF_FAMILY = /^[A-Z][A-Za-z0-9.-]*$/;

/** `[XF:<id>]` at the start of a title, as the nightly run reads it. */
export const XF_TITLE = /^\[XF:([A-Za-z0-9._/-]+)\] /;

const seen = new Map<string, Set<string>>();

/**
 * The id of one case of a generated family: `[XF:<family>/<part>/<part>...]`. Each part is the
 * case's key (format, gate kind, axis, edit...), with any run of other characters made "-".
 * A family names one call site in the repository; an id given twice in one test file throws, so
 * the file fails to collect rather than two cases sharing an approval.
 */
export function xfId(family: string, ...parts: string[]): string {
  if (!XF_FAMILY.test(family)) throw new Error(`xfId: "${family}" is not a family name`);
  if (parts.length === 0) throw new Error(`xfId: family ${family} needs a case key`);
  const slugs = parts.map((p) => String(p).replace(PART, "-").replace(/^-+|-+$/g, ""));
  if (slugs.some((s) => s === "")) throw new Error(`xfId: an empty part in ${family} ${JSON.stringify(parts)}`);
  const id = `${family}/${slugs.join("/")}`;
  const ids = seen.get(family) ?? new Set<string>();
  if (ids.has(id)) throw new Error(`xfId: [XF:${id}] is given to two cases`);
  ids.add(id);
  seen.set(family, ids);
  return `[XF:${id}]`;
}
