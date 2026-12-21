// Every writer of a file format has its reader and a round trip, or a stated reason it has none
// (registry.ts). Writers are found with the TypeScript checker: every exported function of src/
// (tests left out) named write…, export… or serialize… that returns something. A new one that is
// in neither list fails here, so it arrives with its round-trip case or with the reason it has none.
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { NOT_ROUND_TRIPPED, ROUND_TRIPS } from "./registry";

const ROOT = resolve(__dirname, "..", "..");
const rel = (file: string) => relative(ROOT, file).split(sep).join("/");
const WRITER_NAME = /^(write|export|serialize)[A-Z]/;

function isTest(file: string): boolean {
  return /\.test\.(ts|tsx)$/.test(file) || file.includes("/__fixtures__/") || /(^|\/)test[A-Z][^/]*$/.test(file) || file.endsWith(".d.ts");
}

/** The program over the repository's tsconfig, tests left out. */
function srcProgram(): ts.Program {
  const parsed = ts.getParsedCommandLineOfConfigFile(join(ROOT, "tsconfig.json"), {}, {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic: (d) => { throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n")); },
  });
  if (!parsed) throw new Error("tsconfig.json was not read");
  return ts.createProgram({ rootNames: parsed.fileNames.filter((f) => rel(f).startsWith("src/") && !isTest(rel(f))), options: parsed.options });
}

/** "src/x.ts#name" for every export of src/ (tests left out), and the ones that are writers by the rule above. */
function exportsOfSrc(): { all: Set<string>; writers: string[] } {
  const program = srcProgram();
  const checker = program.getTypeChecker();
  const all = new Set<string>();
  const writers: string[] = [];
  for (const sf of program.getSourceFiles()) {
    const file = rel(sf.fileName);
    if (sf.isDeclarationFile || !file.startsWith("src/") || isTest(file)) continue;
    const mod = checker.getSymbolAtLocation(sf);
    if (!mod) continue;
    for (const sym of checker.getExportsOfModule(mod)) {
      const id = `${file}#${sym.getName()}`;
      all.add(id);
      if (!WRITER_NAME.test(sym.getName())) continue;
      const decl = sym.valueDeclaration;
      const fn = decl && (ts.isFunctionDeclaration(decl) ||
        (ts.isVariableDeclaration(decl) && !!decl.initializer && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))));
      if (!fn) continue;
      const sig = checker.getTypeOfSymbolAtLocation(sym, decl).getCallSignatures()[0];
      if (!sig) continue;
      const ret = checker.getAwaitedType(sig.getReturnType()) ?? sig.getReturnType();
      if (ret.flags & (ts.TypeFlags.Void | ts.TypeFlags.Undefined)) continue;
      writers.push(id);
    }
  }
  return { all, writers: writers.sort() };
}

/** "src/x.ts#name" for every named import of a test file, its specifiers resolved from the file. */
function importsOf(testFile: string): Set<string> {
  const path = join(ROOT, testFile);
  const sf = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.ES2022, true);
  const out = new Set<string>();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st) || !ts.isStringLiteral(st.moduleSpecifier) || !st.moduleSpecifier.text.startsWith(".")) continue;
    const base = resolve(dirname(path), st.moduleSpecifier.text);
    const target = [".ts", ".tsx", "/index.ts"].map((ext) => base + ext).find(existsSync);
    const named = st.importClause?.namedBindings;
    if (!target || !named || !ts.isNamedImports(named)) continue;
    for (const el of named.elements) out.add(`${rel(target)}#${(el.propertyName ?? el.name).text}`);
  }
  return out;
}

describe("codec round-trip registry", () => {
  const found = exportsOfSrc();

  it("every writer in src/ has a registered round trip or a stated reason it has none", () => {
    const listed = new Set([...ROUND_TRIPS.map((c) => c.writer), ...NOT_ROUND_TRIPPED.map((n) => n.writer)]);
    expect(
      found.writers.filter((w) => !listed.has(w)),
      "Add the writer's round-trip case to src/codecRoundTrip/registry.ts (ROUND_TRIPS), or the reason it has none (NOT_ROUND_TRIPPED)",
    ).toEqual([]);
  }, 120_000);

  it("every registered writer and reader is an export of src/, and every listed writer still is", () => {
    const named = [...ROUND_TRIPS.flatMap((c) => [c.writer, c.reader]), ...NOT_ROUND_TRIPPED.map((n) => n.writer)];
    expect(named.filter((id) => !found.all.has(id)), "no longer exported: update src/codecRoundTrip/registry.ts").toEqual([]);
  });

  it("every round trip's test imports both its writer and its reader", () => {
    const missing: string[] = [];
    for (const c of ROUND_TRIPS) {
      if (!existsSync(join(ROOT, c.test))) {
        missing.push(`${c.test}: no such file`);
        continue;
      }
      const imports = importsOf(c.test);
      for (const id of [c.writer, c.reader]) if (!imports.has(id)) missing.push(`${c.test} does not import ${id}`);
    }
    expect(missing).toEqual([]);
  });

  it("a writer is in one list only, and the reasons say something", () => {
    const registered = new Set(ROUND_TRIPS.map((c) => c.writer));
    expect(NOT_ROUND_TRIPPED.filter((n) => registered.has(n.writer)).map((n) => n.writer)).toEqual([]);
    expect(NOT_ROUND_TRIPPED.filter((n) => n.why.trim().length < 10).map((n) => n.writer)).toEqual([]);
  });
});
