// appText.test.ts — the app's user-facing text, read from the source of every non-test .ts and
// .tsx file under src/ (TypeScript AST, as labPreload.test.ts reads dynamic imports):
//
// - "no-japanese": every t("literal") (also translate("literal"), translateUi(lang, "literal") and
//   tr(ctx)("literal")) has an entry in the Japanese dictionary (i18n.tsx, hasUiTranslation);
// - "outside-t": no JSX text, and no literal title, aria-label, placeholder or label attribute,
//   outside t(): such text gets neither Japanese nor the host's wording;
// - "names-files": no text names files, FCS or $Pn as the samples host (GateLabR) would show it.
//   Text through t() or hostWords() is taken as hostWording.ts rewrites it; text outside them
//   as written. A sentence that names files is allowed only where it is about real files, by the
//   rule the nightly host-parity check applies to the served page (NAMES_FILES and
//   ABOUT_REAL_FILES in tools/host-parity/check.mjs). The two patterns are read from
//   hostParityRules.json beside this file, a copy, because this test also runs in the public
//   release tree, which has src/ and not tools/host-parity; tools/host-parity/patterns.test.mjs
//   fails in the development tree when the copy and the check differ.
//   This let in the three "file" strings that failed the nightly on 2026-12-17 (053878fb).
//
// Today's sites are in appText.baseline.json, by rule, file and text, each with its count. The
// baseline may only shrink: a site not in it fails, and so does an entry no longer found, so that
// a fixed site cannot come back. After fixing or moving text, rewrite it with
//   GATELAB_APP_TEXT_WRITE=1 npx vitest run src/ui/appText.test.ts
// and check in the diff that it only removes entries.
//
// What is not seen: text built at run time (t(variable), template literals with substitutions,
// strings returned from a helper and shown later), and JSX text without two Latin letters in a
// row (symbols, numbers, single-letter axis names).

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { samplesSentence } from "./hostWording";
import { hasUiTranslation } from "./i18n";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const BASELINE = join(ROOT, "src/ui/appText.baseline.json");

export type Rule = "no-japanese" | "outside-t" | "names-files";
export interface Site { rule: Rule; file: string; line: number; text: string }
export interface Entry { rule: Rule; file: string; text: string; count: number }

/** The host-parity check's two patterns, from the copy that ships with src/. */
function parityPatterns(): { names: RegExp; aboutReal: RegExp } {
  const rules = JSON.parse(readFileSync(join(ROOT, "src/ui/hostParityRules.json"), "utf8")) as { namesFiles?: unknown; aboutRealFiles?: { source?: unknown; flags?: unknown } };
  const [namesSource, aboutSource, aboutFlags] = [rules.namesFiles, rules.aboutRealFiles?.source, rules.aboutRealFiles?.flags];
  if (typeof namesSource !== "string" || typeof aboutSource !== "string" || typeof aboutFlags !== "string") throw new Error("src/ui/hostParityRules.json no longer holds namesFiles and aboutRealFiles as this test reads them");
  return { names: new RegExp(namesSource, "i"), aboutReal: new RegExp(aboutSource, aboutFlags) };
}
const PARITY = parityPatterns();

const ATTRIBUTES = new Set(["title", "aria-label", "placeholder", "label"]);
const WORDY = /[A-Za-z]{2}/;
const namesFiles = (shown: string) => PARITY.names.test(shown) && !PARITY.aboutReal.test(shown);
const literalText = (e: ts.Node | undefined): string | null =>
  e && (ts.isStringLiteral(e) || ts.isNoSubstitutionTemplateLiteral(e)) ? e.text : null;

/** The literal a translation call is given, or null for any other call. */
function translated(call: ts.CallExpression): string | null {
  const callee = call.expression;
  if (ts.isIdentifier(callee) && (callee.text === "t" || callee.text === "translate")) return literalText(call.arguments[0]);
  if (ts.isPropertyAccessExpression(callee) && callee.name.text === "t") return literalText(call.arguments[0]);
  if (ts.isIdentifier(callee) && callee.text === "translateUi") return literalText(call.arguments[1]);
  if (ts.isCallExpression(callee) && ts.isIdentifier(callee.expression) && callee.expression.text === "tr") return literalText(call.arguments[0]);
  return null;
}

/** The sites in the given sources (path from the repository root to text). */
export function scanSources(files: Record<string, string>): Site[] {
  const sites: Site[] = [];
  for (const [file, text] of Object.entries(files)) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
    const add = (rule: Rule, node: ts.Node, value: string) =>
      sites.push({ rule, file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, text: value.replace(/\s+/g, " ").trim() });
    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        const literal = translated(node);
        if (literal !== null && WORDY.test(literal)) {
          if (!hasUiTranslation("ja", literal)) add("no-japanese", node, literal);
          if (namesFiles(samplesSentence(literal)?.en ?? literal)) add("names-files", node, literal);
        }
        const worded = ts.isIdentifier(node.expression) && node.expression.text === "hostWords" ? literalText(node.arguments[0]) : null;
        if (worded !== null && namesFiles(samplesSentence(worded)?.en ?? worded)) add("names-files", node, worded);
      } else if (ts.isJsxText(node)) {
        const shown = node.text.replace(/\s+/g, " ").trim();
        if (WORDY.test(shown)) {
          add("outside-t", node, shown);
          if (namesFiles(shown)) add("names-files", node, shown);
        }
      } else if (ts.isJsxAttribute(node) && ATTRIBUTES.has(node.name.getText(source))) {
        const init = node.initializer;
        const value = init && ts.isStringLiteral(init) ? init.text
          : init && ts.isJsxExpression(init) && init.expression
            ? literalText(init.expression) ?? (ts.isTemplateExpression(init.expression) ? init.expression.getText(source).slice(1, -1) : null)
            : null;
        if (value !== null && WORDY.test(value)) {
          add("outside-t", node, value);
          if (namesFiles(value)) add("names-files", node, value);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return sites;
}

const keyOf = (s: { rule: string; file: string; text: string }) => `${s.rule}\u0000${s.file}\u0000${s.text}`;

export function entriesFor(sites: Site[]): Entry[] {
  const counts = new Map<string, Entry>();
  for (const s of sites) {
    const e = counts.get(keyOf(s)) ?? { rule: s.rule, file: s.file, text: s.text, count: 0 };
    e.count++;
    counts.set(keyOf(s), e);
  }
  return [...counts.values()].sort((a, b) => a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || a.text.localeCompare(b.text));
}

/** Sites beyond the baseline, and baseline entries found fewer times than recorded. */
export function compare(sites: Site[], baseline: Entry[]): { added: Site[]; gone: (Entry & { found: number })[] } {
  const allowed = new Map(baseline.map((e) => [keyOf(e), e.count]));
  const found = new Map<string, number>();
  const added: Site[] = [];
  for (const s of sites) {
    const n = (found.get(keyOf(s)) ?? 0) + 1;
    found.set(keyOf(s), n);
    if (n > (allowed.get(keyOf(s)) ?? 0)) added.push(s);
  }
  const gone = baseline.filter((e) => (found.get(keyOf(e)) ?? 0) < e.count).map((e) => ({ ...e, found: found.get(keyOf(e)) ?? 0 }));
  return { added, gone };
}

function appSources(): Record<string, string> {
  const files = execFileSync("/usr/bin/git", ["-C", ROOT, "ls-files", "-z", "--", "src"], { encoding: "utf8" })
    .split("\0").filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && !f.endsWith(".d.ts"));
  return Object.fromEntries(files.map((f) => [f, readFileSync(join(ROOT, f), "utf8")]));
}

const readBaseline = (): Entry[] => JSON.parse(readFileSync(BASELINE, "utf8")).entries;

describe("the app's text", () => {
  it("has no site the baseline does not list, and the baseline lists no site that is gone", () => {
    const sites = scanSources(appSources());
    if (process.env.GATELAB_APP_TEXT_WRITE === "1") {
      const entries = entriesFor(sites);
      writeFileSync(BASELINE, JSON.stringify({
        note: "Text sites allowed by src/ui/appText.test.ts, by rule, file and text. This list may only shrink; rewrite it with GATELAB_APP_TEXT_WRITE=1 npx vitest run src/ui/appText.test.ts after fixing a site.",
        entries,
      }, null, 1) + "\n");
    }
    const { added, gone } = compare(sites, readBaseline());
    const counts = (rule: Rule) => sites.filter((s) => s.rule === rule).length;
    console.log(`app text: ${counts("no-japanese")} t() literals without Japanese, ${counts("outside-t")} texts outside t(), ${counts("names-files")} naming files in the samples host`);
    expect(added.map((s) => `${s.rule} ${s.file}:${s.line}: ${s.text}`),
      "Give the text to t() with a Japanese entry in i18n.tsx, and word it for a host whose samples are not files (src/ui/hostWording.ts)").toEqual([]);
    expect(gone.map((e) => `${e.rule} ${e.file}: ${e.text} (found ${e.found} of ${e.count})`),
      "Fixed: drop it from the baseline with GATELAB_APP_TEXT_WRITE=1 npx vitest run src/ui/appText.test.ts").toEqual([]);
  }, 120_000);
});

describe("the scan", () => {
  const scanOne = (body: string, file = "src/ui/X.tsx") => scanSources({ [file]: body }).map((s) => [s.rule, s.text]);

  it("finds a t() literal without Japanese, and leaves one that has it (a planted violation)", () => {
    expect(scanOne(`const a = t("A sentence planted with no Japanese entry"); const b = t("Workspace");`)).toEqual([
      ["no-japanese", "A sentence planted with no Japanese entry"],
    ]);
    expect(scanOne(`translateUi("ja", "Planted, no entry"); tr(ctx)("Planted too"); t(variable); t(\`with \${x}\`);`)).toEqual([
      ["no-japanese", "Planted, no entry"], ["no-japanese", "Planted too"],
    ]);
  });

  it("finds text outside t(): JSX text and literal attributes (a planted violation)", () => {
    expect(scanOne(`
      const v = <div title="Planted title" aria-label={"Planted label"} placeholder={\`Planted \${n}\`} data-x="not shown">
        Planted text {t("Workspace")} × 2 <span label={t("Workspace")}>x</span>
      </div>;`)).toEqual([
      ["outside-t", "Planted title"], ["outside-t", "Planted label"], ["outside-t", "Planted ${n}"], ["outside-t", "Planted text"],
    ]);
  });

  it("finds a sentence the samples host still shows naming files, as the nightly does (a planted violation)", () => {
    // Names samples too, so hostWording leaves "file" in it: the class of 053878fb.
    expect(scanOne(`t("Move these gates onto the events of their samples on the viewed file");`)).toContainEqual(
      ["names-files", "Move these gates onto the events of their samples on the viewed file"]);
    // Reworded by hostWording ("12 files pooled" becomes samples), or about real files: allowed.
    expect(scanOne(`t("Lock scales between files"); t("Export FlowJo workspace for the files");`).filter(([r]) => r === "names-files")).toEqual([]);
    // Outside t(), nothing rewords it.
    expect(scanOne(`const v = <p>Planted: drop a file here</p>;`)).toEqual([
      ["outside-t", "Planted: drop a file here"], ["names-files", "Planted: drop a file here"],
    ]);
    expect(scanOne(`hostWords("Planted for the viewed file and its samples");`)).toEqual([
      ["names-files", "Planted for the viewed file and its samples"],
    ]);
  });

  it("fails a site beyond its baseline count, and an entry no longer found", () => {
    const sites = scanSources({ "src/ui/X.tsx": `t("Planted A"); t("Planted A");` }).filter((s) => s.rule === "no-japanese");
    const entry: Entry = { rule: "no-japanese", file: "src/ui/X.tsx", text: "Planted A", count: 1 };
    expect(compare(sites, [entry]).added).toHaveLength(1);
    expect(compare(sites, [{ ...entry, count: 2 }])).toEqual({ added: [], gone: [] });
    expect(compare([], [entry]).gone).toEqual([{ ...entry, found: 0 }]);
  });
});
