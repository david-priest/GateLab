import { readFileSync } from "node:fs";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";
import { hasUiTranslation } from "./i18n";

describe("Refine gates Japanese localization coverage", () => {
  const literalKeys = (node: ts.Expression): readonly string[] => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return [node.text];
    if (ts.isParenthesizedExpression(node)) return literalKeys(node.expression);
    if (ts.isConditionalExpression(node)) return [...literalKeys(node.whenTrue), ...literalKeys(node.whenFalse)];
    return [];
  };

  it("has a Japanese entry for every literal t() key of the dialog", () => {
    const text = readFileSync(new URL("RefineGatesModal.tsx", import.meta.url), "utf8");
    const source = ts.createSourceFile("RefineGatesModal.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const keys: string[] = [];
    const inspect = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t" && node.arguments[0]) {
        keys.push(...literalKeys(node.arguments[0]));
      }
      ts.forEachChild(node, inspect);
    };
    inspect(source);
    expect(keys.length).toBeGreaterThan(25);
    expect(keys.filter((key) => !hasUiTranslation("ja", key))).toEqual([]);
  });
  it("has a Japanese entry for every literal t() key of the shared Apply to choice and the import's new tree", () => {
    const text = readFileSync(new URL("ApplyToTreeChoice.tsx", import.meta.url), "utf8");
    const source = ts.createSourceFile("ApplyToTreeChoice.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const keys: string[] = [
      "{name} refined",
      "A new tree takes the scheme under its own All events.",
      "A new tree holds no gates to reuse.",
      "Import into a new tree under this name, its own All events with the QC chain beneath, and make it the current tree; the tree in view stays as it is",
      "The tree in view is a file's own tree, so the refined gates could not be put in a new tree. Nothing was changed.",
    ];
    const inspect = (node: ts.Node) => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "t" && node.arguments[0]) {
        keys.push(...literalKeys(node.arguments[0]));
      }
      ts.forEachChild(node, inspect);
    };
    inspect(source);
    expect(keys.length).toBeGreaterThan(10);
    expect(keys.filter((key) => !hasUiTranslation("ja", key))).toEqual([]);
  });

  it("has a Japanese entry for the menu entries and the barcode import's offer that open it", () => {
    for (const key of [
      "Refine barcode gates",
      "Refine barcode gates…",
      "Refine {count} gates…",
      "Move barcode gates onto the events of their samples in the data in view: the highlighted gates, or every barcode gate when none of them is highlighted",
      "Move these barcode gates onto the events of their samples in the data in view",
      "Move this barcode gate, and any others you tick, onto the events of their samples in the data in view",
      "Open Refine gates with the barcode gates this import created ticked. Nothing moves until you apply.",
      "Refine the barcode gates after import",
      "Opens Refine gates once the gates are created, with the barcode gates this import creates ticked: each is moved onto the events of the samples that use it. Nothing moves until you apply.",
      "The import's result line offers the same afterwards.",
    ]) expect(hasUiTranslation("ja", key), key).toBe(true);
  });
});
