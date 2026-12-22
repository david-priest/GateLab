// xfIds.test.ts — every expected-failure test in the repository starts its title with a stable id
// that no other carries (xfId.ts). The nightly run matches its approved expected failures by that
// id, so the id must not move when a title is reworded or a generated family grows or shrinks.
//
// The rule, read from the source of every tracked .ts, .tsx, .mjs and .js file:
// - `it.fails` / `test.fails` / `describe.fails` is only ever called directly, never picked into a
//   variable (`known ? it.fails : it`), so no title escapes the scan;
// - its title is either a literal starting `[XF:<ID>] `, ID a family name (xfId.ts) unique in the
//   repository, or a template starting `${xfId("<FAMILY>", ...)} `, FAMILY used at no other site
//   and by no literal id;
// - within a family, xfId throws when a test file gives one id twice.
// A file under a frozen folder (AGENTS.md, "Core engine freeze") cannot gain an id without an engine
// PR; its untagged cases are listed below by file and title, and the list may only shrink.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { XF_FAMILY, XF_TITLE, xfId } from "./xfId";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const FROZEN = ["src/engine/", "src/workers/", "src/host/"];

/**
 * Untagged expected failures in frozen folders, as `file::title`. The next engine PR that touches
 * the file gives the case an id and removes it here.
 */
const FROZEN_UNTAGGED = new Set([
  "src/engine/biexDefault.test.ts::is the axis a FlowJo 10 workspace declares for the channel",
]);

interface Site {
  file: string;
  line: number;
  /** "literal" (an id), "family" (xfId), or a problem. */
  kind: "literal" | "family" | "untagged" | "not-called" | "bad-id";
  id: string;
  title: string;
}

const TESTERS = new Set(["it", "test", "describe"]);

/** The leftmost identifier of `it.skip.fails`, `test.fails`... */
function base(node: ts.Expression): string | null {
  let n: ts.Expression = node;
  while (ts.isPropertyAccessExpression(n)) n = n.expression;
  return ts.isIdentifier(n) ? n.text : null;
}

function classify(source: ts.SourceFile, call: ts.CallExpression): Omit<Site, "file" | "line"> {
  const [arg] = call.arguments;
  const title = arg ? arg.getText(source) : "";
  if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
    const m = XF_TITLE.exec(arg.text);
    const id = m?.[1];
    if (id === undefined) return { kind: "untagged", id: "", title: arg.text };
    return XF_FAMILY.test(id) ? { kind: "literal", id, title: arg.text } : { kind: "bad-id", id, title: arg.text };
  }
  if (arg && ts.isTemplateExpression(arg) && arg.head.text === "") {
    const first = arg.templateSpans[0];
    const e = first?.expression;
    if (first && e && ts.isCallExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === "xfId" && first.literal.text.startsWith(" ")) {
      const [family] = e.arguments;
      if (family && ts.isStringLiteral(family) && XF_FAMILY.test(family.text)) return { kind: "family", id: family.text, title };
      return { kind: "bad-id", id: family ? family.getText(source) : "", title };
    }
  }
  return { kind: "untagged", id: "", title };
}

/** Every `.fails` on it/test/describe in the given sources (path to text). */
export function scanSources(files: Record<string, string>): Site[] {
  const sites: Site[] = [];
  for (const [file, text] of Object.entries(files)) {
    if (!text.includes(".fails")) continue;
    const kind = file.endsWith(".tsx") ? ts.ScriptKind.TSX : file.endsWith(".ts") ? ts.ScriptKind.TS : ts.ScriptKind.JS;
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
    const visit = (node: ts.Node) => {
      if (ts.isPropertyAccessExpression(node) && node.name.text === "fails" && TESTERS.has(base(node.expression) ?? "")) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        const parent = node.parent;
        if (ts.isCallExpression(parent) && parent.expression === node) sites.push({ file, line, ...classify(source, parent) });
        else sites.push({ file, line, kind: "not-called", id: "", title: parent.getText(source) });
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return sites;
}

/** The problems in a set of sites, as lines; empty when the rule holds. */
export function problems(sites: Site[], frozenUntagged: Set<string> = FROZEN_UNTAGGED): string[] {
  const out: string[] = [];
  const at = (s: Site) => `${s.file}:${s.line}`;
  const literal = new Map<string, Site[]>();
  const family = new Map<string, Site[]>();
  const exempted = new Set<string>();
  for (const s of sites) {
    if (s.kind === "literal") literal.set(s.id, [...(literal.get(s.id) ?? []), s]);
    else if (s.kind === "family") family.set(s.id, [...(family.get(s.id) ?? []), s]);
    else if (s.kind === "untagged" && FROZEN.some((f) => s.file.startsWith(f)) && frozenUntagged.has(`${s.file}::${s.title}`)) exempted.add(`${s.file}::${s.title}`);
    else if (s.kind === "untagged") out.push(`${at(s)}: an expected failure without an id; start its title with "[XF:<ID>] " or \${xfId("<FAMILY>", ...key)}: ${s.title}`);
    else if (s.kind === "not-called") out.push(`${at(s)}: .fails used other than as a direct call, so its title cannot be checked: ${s.title}`);
    else out.push(`${at(s)}: "${s.id}" is not an id (a capital letter, then letters, digits, "-" or "."): ${s.title}`);
  }
  for (const [id, list] of literal) if (list.length > 1) out.push(`[XF:${id}] is given to ${list.length} tests: ${list.map(at).join(", ")}`);
  for (const [id, list] of family) if (list.length > 1) out.push(`the family ${id} is made at ${list.length} sites: ${list.map(at).join(", ")}`);
  for (const id of literal.keys()) if (family.has(id)) out.push(`[XF:${id}] is both a literal id and a family`);
  for (const key of frozenUntagged) if (!exempted.has(key)) out.push(`${key}: listed as untagged in a frozen folder but not found so; remove it from FROZEN_UNTAGGED`);
  return out;
}

function trackedSources(): Record<string, string> {
  const files = execFileSync("/usr/bin/git", ["-C", ROOT, "ls-files", "-z", "--", "src", "tools", "scripts"], { encoding: "utf8" })
    .split("\0").filter((f) => /\.(m?js|tsx?)$/.test(f) && !f.endsWith(".d.ts"));
  return Object.fromEntries(files.map((f) => [f, readFileSync(join(ROOT, f), "utf8")]));
}

describe("expected-failure ids", () => {
  it("every it.fails in the repository starts its title with an id no other carries", () => {
    const sites = scanSources(trackedSources());
    expect(sites.length).toBeGreaterThan(5);
    expect(problems(sites), "expected-failure ids (src/expectedFailures/xfId.ts)").toEqual([]);
  });
});

describe("the scan", () => {
  const one = (body: string, file = "src/x.test.ts") => problems(scanSources({ [file]: `import { it } from "vitest";\n${body}` }), new Set());

  it("passes literal ids and xfId families", () => {
    expect(one(`
      it.fails("[XF:TI-1] TI-1: a cofactor change", () => {});
      it.fails("[XF:H-D4] H-D4 (hosted): counts", () => {});
      for (const k of ["a b", "c"]) it.fails(\`\${xfId("RT", k, "x")} \${k}: changes silently\`, () => {});
      it("an ordinary test needs no id", () => {});
    `)).toEqual([]);
  });

  it("fails an expected failure without an id (a planted violation)", () => {
    expect(one(`it.fails("TI-9: a new fault, untagged", () => {});`)).toEqual([
      `src/x.test.ts:2: an expected failure without an id; start its title with "[XF:<ID>] " or \${xfId("<FAMILY>", ...key)}: TI-9: a new fault, untagged`,
    ]);
    expect(one(`for (const k of ["a"]) it.fails(\`\${k} (known)\`, () => {});`)).toHaveLength(1);
    expect(one(`describe.fails("[XF:] empty", () => {}); test.fails("[XF:x] lower", () => {});`)).toHaveLength(2);
  });

  it("fails an id given twice, in one file or two", () => {
    expect(problems(scanSources({
      "src/a.test.ts": `it.fails("[XF:TI-1] one", () => {});`,
      "src/b.test.ts": `it.fails("[XF:TI-1] reworded", () => {});`,
    }), new Set())).toEqual(["[XF:TI-1] is given to 2 tests: src/a.test.ts:1, src/b.test.ts:1"]);
    expect(problems(scanSources({
      "src/a.test.ts": "for (const k of ['a']) it.fails(`${xfId(\"RT\", k)} x`, () => {});",
      "src/b.test.ts": "for (const k of ['b']) it.fails(`${xfId(\"RT\", k)} y`, () => {});",
    }), new Set())).toEqual(["the family RT is made at 2 sites: src/a.test.ts:1, src/b.test.ts:1"]);
  });

  it("fails .fails picked into a variable, whose title the scan cannot read", () => {
    expect(one(`const t = Math.random() > 1 ? it.fails : it; t("[XF:A-1] x", () => {});`)).toEqual([
      "src/x.test.ts:2: .fails used other than as a direct call, so its title cannot be checked: Math.random() > 1 ? it.fails : it",
    ]);
  });

  it("exempts only a listed untagged case in a frozen folder, and only while it is there", () => {
    const frozen = { "src/engine/a.test.ts": `it.fails("old title", () => {});` };
    expect(problems(scanSources(frozen), new Set(["src/engine/a.test.ts::old title"]))).toEqual([]);
    expect(problems(scanSources({ "src/ui/a.test.ts": `it.fails("old title", () => {});` }), new Set(["src/ui/a.test.ts::old title"]))).toHaveLength(2);
    expect(problems([], new Set(["src/engine/a.test.ts::old title"]))).toEqual([
      "src/engine/a.test.ts::old title: listed as untagged in a frozen folder but not found so; remove it from FROZEN_UNTAGGED",
    ]);
  });

  it("makes a family id from the case key, and throws when one file gives it twice", () => {
    expect(xfId("XFTEST", "linear x biex", "polygon below floor", "raw", "drag down")).toBe("[XF:XFTEST/linear-x-biex/polygon-below-floor/raw/drag-down]");
    expect(() => xfId("XFTEST", "linear x biex", "polygon below floor", "raw", "drag down")).toThrow(/given to two cases/);
    expect(() => xfId("xf", "a")).toThrow(/not a family name/);
    expect(() => xfId("XFTEST")).toThrow(/needs a case key/);
  });
});
