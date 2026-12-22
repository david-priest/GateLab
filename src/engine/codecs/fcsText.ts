// fcsText.ts — the FCS TEXT segment's syntax, written once for the writer (fcsExport.ts) and the
// reader (fcs.ts): the keyword spellings that carry a spillover matrix, the delimiter, and the
// encoding of keywords and values with it.
//
// Until 2026-12 each side wrote its own: the reader looked for three spillover spellings and the
// exporter for four, so a source spelling its matrix bare SPILLOVER opened with no matrix and its
// Original export reopened with one (E07); and the writer could choose a delimiter that began a
// value, which the reader then took into the keyword's name (a value "|D1" written with "|").

/**
 * The keywords carrying a file's spillover matrix, in the order a reader takes them: the first
 * present and not blank is the file's matrix. "$SPILLOVER" is FCS 3.1's; "$SPILL", "SPILL" and
 * bare "SPILLOVER" are spellings files carry in its place. Keyword names are compared as the
 * reader stores them, upper-cased.
 */
export const SPILLOVER_KEYWORDS = ["$SPILLOVER", "$SPILL", "SPILL", "SPILLOVER"] as const;
export type SpilloverKeyword = (typeof SPILLOVER_KEYWORDS)[number];

/**
 * Keywords stating compensation still to apply to the stored values, which an export never copies
 * from its source: it states the matrix in force itself, as $SPILLOVER, on an Original export
 * only. "$COMP" (FCS 3.0's compensation matrix, which no GateLab reader applies) is among them, so
 * an export never carries a matrix its reader would not apply alongside one it would.
 */
export const COMPENSATION_KEYWORDS: ReadonlySet<string> = new Set<string>([...SPILLOVER_KEYWORDS, "$COMP"]);

/** The first spillover keyword `keywords` (upper-cased names) holds with a value, and that value. */
export function spilloverKeywordOf(keywords: Readonly<Record<string, string>>): { keyword: SpilloverKeyword; value: string } | null {
  for (const keyword of SPILLOVER_KEYWORDS) {
    const value = keywords[keyword];
    if (value) return { keyword, value };
  }
  return null;
}

/**
 * TEXT delimiters, in order of preference: every one is written by some instrument in the
 * FlowRepository corpus ("\f" by most BD software, "\r" by the FACSDiscover S8), so every reader
 * already meets it. The first that no keyword or value contains is used.
 *
 * FCS lets a value contain the delimiter by doubling it, but flowCore's read.FCS, by default
 * (emptyValue = TRUE), takes a doubled delimiter for an empty value and then refuses the file with
 * "Empty keyword name detected". A BD FACSChorus file's BDCHORUSDATARECORD is JSON containing "|",
 * "/" and "\\", so with a fixed "|" every original export of an S8 file failed flowCore's default
 * read, the call GateLabR's fcs_import.R makes.
 */
export const DELIMITER_CANDIDATES = ["|", "\f", "/", "\\", "\r", "\t", "\n"] as const;
/**
 * Further delimiters, tried only when a TEXT contains every one of DELIMITER_CANDIDATES. FCS 3.1
 * §2.2.15 allows any single ASCII byte from 0x01 to 0x7E. These are the ones no reader treats
 * specially: flowio splits the TEXT with a regular expression built from the delimiter, escaping
 * only "|", "\\" and "*", so a regex metacharacter ("." "^" "$" "+" "?" "(" ")" "[" "]" "{" "}")
 * or "-" would break its split. Letters, digits, "$", ",", "." and "-" also appear in the
 * structural keywords and numbers the writer adds after the delimiter is chosen, so they are
 * never candidates. Doubling the delimiter, which flowCore's default read refuses, is left for a
 * TEXT containing every one of these as well.
 */
export const DELIMITER_FALLBACKS: readonly string[] = [
  ..."~!#%&;:@_`'\"<>=",
  ...Array.from({ length: 31 }, (_, i) => String.fromCharCode(i + 1)).filter((c) => !DELIMITER_CANDIDATES.includes(c as never)),
];

/**
 * The delimiter for a TEXT segment holding `keywords`: the first, preferred candidates before
 * fallbacks, that occurs in no keyword or value; when every one occurs somewhere, the first that
 * no keyword name or value begins with, to be doubled wherever it occurs.
 *
 * A doubled delimiter is a delimiter within a keyword or value (FCS 3.1 §3.2.9), and it can be
 * read back only where no keyword or value begins with the delimiter: one that does is written
 * as the separator followed by the doubled delimiter, three in a row, which a reader takes as an
 * escaped delimiter at the end of what came before and then the separator. A value ending with
 * the delimiter reads back (the doubled pair comes first). With every candidate beginning some
 * keyword or value no delimiter can carry them, and the export is refused, naming them.
 */
export function chooseTextDelimiter(keywords: readonly (readonly [string, string])[]): string {
  const all = [...DELIMITER_CANDIDATES, ...DELIMITER_FALLBACKS];
  const free = new Set<string>(all);
  for (const [k, v] of keywords) {
    for (const c of all) {
      if (free.has(c) && (k.includes(c) || v.includes(c))) free.delete(c);
    }
    if (free.size === 0) break;
  }
  const unused = all.find((c) => free.has(c));
  if (unused !== undefined) return unused;
  // The empty values the writer leaves out (encodeTextSegment) begin with nothing.
  const written = keywords.filter(([, v]) => v !== "");
  const begun = new Set<string>();
  for (const [k, v] of written) {
    begun.add(k[0]);
    begun.add(v[0]);
  }
  const doubled = all.find((c) => !begun.has(c));
  if (doubled !== undefined) return doubled;
  const named = written.filter(([k, v]) => all.includes(k[0]) || all.includes(v[0])).map(([k]) => k);
  throw new Error(
    `The FCS TEXT segment cannot be written: every delimiter FCS allows occurs in its keywords, and each ` +
      `one begins a keyword or a value (${named.slice(0, 8).join(", ")}${named.length > 8 ? `, and ${named.length - 8} more` : ""}), ` +
      "which a doubled delimiter cannot carry. Remove or rename one of these keywords to export.",
  );
}

/** A keyword name or value with each delimiter in it doubled. */
function escapeDelimiter(s: string, delim: string): string {
  return s.split(delim).join(delim + delim);
}

/**
 * The TEXT segment for `keywords`, delimited by `delim` (chooseTextDelimiter). A keyword whose
 * value is empty is left out: FCS 3 forbids an empty value, and written as two delimiters in a row
 * it reads as one escaped delimiter, so the reader joined it to the keyword after it and lost both
 * (a source's empty $SRC took $TIMESTEP with it).
 */
export function encodeTextSegment(keywords: readonly (readonly [string, string])[], delim: string): string {
  let t = delim;
  for (const [k, v] of keywords) {
    if (v === "") continue;
    t += escapeDelimiter(k, delim) + delim + escapeDelimiter(v, delim) + delim;
  }
  return t;
}

/**
 * Split a TEXT segment into a keyword map. FCS escapes a literal delimiter by doubling it. Keys
 * are stored upper-cased ($-prefixed for standard keywords). With `emptyValues`, a doubled
 * delimiter is instead a value left empty (fcs.ts, parsePrimaryText).
 */
export function decodeTextSegment(text: string, emptyValues = false): Record<string, string> {
  const delim = text[0];
  const body = text.slice(1);
  // Split on single delimiter, but a doubled delimiter is a literal delimiter char.
  const tokens: string[] = [];
  let cur = "";
  for (let i = 0; i < body.length; i++) {
    if (body[i] === delim) {
      if (body[i + 1] === delim && !emptyValues) {
        cur += delim;
        i++;
      } else {
        tokens.push(cur);
        cur = "";
      }
    } else {
      cur += body[i];
    }
  }
  if (cur.length) tokens.push(cur);

  const kw: Record<string, string> = {};
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    kw[tokens[i].trim().toUpperCase()] = tokens[i + 1];
  }
  return kw;
}
