// importedTests.ts — a table of comparisons tested outside GateLab (a differential abundance test
// in R, for example), read so a chart can draw them as brackets in place of its own tests. A row
// names a category (a population, or a cluster by its number or name), two groups and an adjusted
// p. A table of one contrast often names no groups (diffcyt's top table has a cluster_id and a
// p_adj); its two groups are then chosen when it is imported.

import type { ImportedTestRow, ImportedTests } from "../../engine/proportionsSettings";
import { IMPORTED_TESTS_MAX_ROWS } from "../../engine/proportionsSettings";

/** A table read: its rows, whether it names the groups, and the columns it was read from. */
export interface ReadTestsTable {
  file: string;
  /** Rows with a category and a p; their groups are empty when the table names none. */
  rows: ImportedTestRow[];
  hasGroups: boolean;
  categoryColumn: string;
  pColumn: string;
  /** Whether the p column is an adjusted one; otherwise the p values are drawn as given. */
  adjusted: boolean;
  /** Rows left out: no category, no groups where the table names them, or a p that is not in [0, 1]. */
  skipped: number;
}

// Column names compared without case, spaces, dots, dashes or underscores: "p.adj", "p_adj" and "P adj" are one name.
const key = (name: string) => name.toLowerCase().replace(/[\s._-]+/g, "");
const CATEGORY_COLUMNS = ["category", "clusterid", "cluster", "population", "clustername", "label", "name", "id"];
const GROUP1_COLUMNS = ["group1", "groupa", "g1", "condition1", "level1"];
const GROUP2_COLUMNS = ["group2", "groupb", "g2", "condition2", "level2"];
const COMPARISON_COLUMNS = ["comparison", "contrast"];
const ADJUSTED_P_COLUMNS = ["padj", "padjusted", "adjp", "adjpval", "fdr", "qvalue", "qval", "q", "pvaladj", "padjust"];
const RAW_P_COLUMNS = ["p", "pval", "pvalue"];

/** A delimited line's fields: commas, tabs or semicolons, double quotes around a field holding one. */
function fields(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') field += '"', i++;
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) out.push(field), (field = "");
    else field += ch;
  }
  out.push(field);
  return out.map((value) => value.trim());
}

/** A comparison written in one field, "A vs B", "A - B" or "A_B"; null when it cannot be split into two. */
function splitComparison(value: string): [string, string] | null {
  for (const separator of [/\s+vs\.?\s+/i, /_vs_/i, /\s+-\s+/]) {
    const parts = value.split(separator);
    if (parts.length === 2 && parts[0] && parts[1]) return [parts[0].trim(), parts[1].trim()];
  }
  const parts = value.split("_");
  return parts.length === 2 && parts[0] && parts[1] ? [parts[0], parts[1]] : null;
}

/** Read a table of tests from its text; an error says what it lacks. */
export function readTestsTable(text: string, file: string): ReadTestsTable | { error: string } {
  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/).filter((line) => line.trim() !== "");
  if (lines.length < 2) return { error: `${file} holds no rows.` };
  const head = lines[0];
  const delimiter = [..."\t,;"].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  const header = fields(head, delimiter);
  const find = (names: readonly string[]) => {
    for (const name of names) {
      const at = header.findIndex((column) => key(column) === name);
      if (at >= 0) return at;
    }
    return -1;
  };
  // A table written by R with row names has an empty first header: the row names are the categories.
  const category = find(CATEGORY_COLUMNS) >= 0 ? find(CATEGORY_COLUMNS) : header[0] === "" ? 0 : -1;
  if (category < 0) return { error: `${file} has no column naming the category (category, cluster_id, cluster or population).` };
  const adjustedAt = find(ADJUSTED_P_COLUMNS);
  const pAt = adjustedAt >= 0 ? adjustedAt : find(RAW_P_COLUMNS);
  if (pAt < 0) return { error: `${file} has no column of p values (p_adj, p.adj, padj, FDR, q or p).` };
  const group1 = find(GROUP1_COLUMNS);
  const group2 = find(GROUP2_COLUMNS);
  const comparison = find(COMPARISON_COLUMNS);
  const hasGroups = (group1 >= 0 && group2 >= 0) || comparison >= 0;
  const rows: ImportedTestRow[] = [];
  let skipped = 0;
  for (const line of lines.slice(1)) {
    const row = fields(line, delimiter);
    const name = row[category] ?? "";
    const p = Number(row[pAt]);
    let groups: [string, string] | null = ["", ""];
    if (group1 >= 0 && group2 >= 0) groups = row[group1] && row[group2] ? [row[group1], row[group2]] : null;
    else if (comparison >= 0) groups = splitComparison(row[comparison] ?? "");
    if (!name || !groups || row[pAt] === "" || !Number.isFinite(p) || p < 0 || p > 1 || rows.length >= IMPORTED_TESTS_MAX_ROWS) {
      skipped++;
      continue;
    }
    rows.push({ category: name, group1: groups[0], group2: groups[1], p });
  }
  if (!rows.length) return { error: `${file} has no row with a category${hasGroups ? ", two groups" : ""} and a p between 0 and 1.` };
  return { file, rows, hasGroups, categoryColumn: header[category] || "(row names)", pColumn: header[pAt], adjusted: adjustedAt >= 0, skipped };
}

/** The tests a chart keeps from a table read: its rows, with the two groups given where the table names none. */
export function importedTestsOf(table: ReadTestsTable, groups?: readonly [string, string]): ImportedTests {
  return {
    file: table.file,
    rows: table.hasGroups || !groups ? table.rows : table.rows.map((row) => ({ ...row, group1: groups[0], group2: groups[1] })),
  };
}
