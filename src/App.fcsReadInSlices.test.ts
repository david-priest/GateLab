// An FCS file of about 2 GiB or more cannot be read whole: Chrome refuses File.arrayBuffer() for
// it with a message about permissions (readFileBytes.ts). Every place App.tsx reads a file whole
// is listed here with what it reads; an FCS file is read through readFileBytes, in slices. A new
// whole-file read fails this until it is added to the list or moved to readFileBytes.

import { readFileSync } from "node:fs";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

/** Functions in App.tsx that read a file whole, and why that is safe: none of them reads an FCS file. */
const WHOLE_FILE_READS: Record<string, string> = {
  prepareGatingImport: "a FACSChorus .cef or FlowJo workbench file: gates, no events",
  openGatingTemplate: "a gating template: gates, no events",
  exportChorusFile: "a FACSChorus .cef: gates, no events",
  openWorkspaceFromFile: "a FACSChorus .cef or FlowJo workbench file: gates, no events",
};

function enclosingName(node: ts.Node): string {
  for (let p = node.parent; p; p = p.parent) {
    if ((ts.isFunctionDeclaration(p) || ts.isMethodDeclaration(p)) && p.name && ts.isIdentifier(p.name)) return p.name.text;
    if ((ts.isArrowFunction(p) || ts.isFunctionExpression(p)) && ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name)) {
      return p.parent.name.text;
    }
  }
  return "(top level)";
}

describe("App reads an FCS file in slices", () => {
  it("reads a file whole only where it is not an FCS file", () => {
    const text = readFileSync(new URL("./App.tsx", import.meta.url), "utf8");
    const source = ts.createSourceFile("App.tsx", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const whole: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "arrayBuffer" && node.arguments.length === 0 &&
        !/response|blob/i.test(node.expression.expression.getText(source))
      ) {
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
        whole.push(`${enclosingName(node)}: ${node.expression.expression.getText(source)}.arrayBuffer() (line ${line})`);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    expect(whole.filter((read) => !(read.split(":")[0] in WHOLE_FILE_READS))).toEqual([]);
  });
});
