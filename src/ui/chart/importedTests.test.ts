// Tables of tests read for a chart: the columns found by their usual names, a table of one contrast
// with no groups, a comparison written in one field, R's row names, and what a table lacks.
// Synthetic categories and groups; nothing here is a real experiment.

import { describe, expect, it } from "vitest";
import { importedTestsOf, readTestsTable, type ReadTestsTable } from "./importedTests";

const read = (text: string, file = "tests.csv") => readTestsTable(text, file) as ReadTestsTable;

describe("Reading a table of tests", () => {
  it("reads a category, two groups and the adjusted p, preferring it to the raw p", () => {
    const table = read("cluster_id,group1,group2,p,p.adj\n3,control,treated,0.001,0.004\n7,control,treated,0.2,0.4\n");
    expect(table).toMatchObject({ hasGroups: true, categoryColumn: "cluster_id", pColumn: "p.adj", adjusted: true, skipped: 0 });
    expect(table.rows).toEqual([
      { category: "3", group1: "control", group2: "treated", p: 0.004 },
      { category: "7", group1: "control", group2: "treated", p: 0.4 },
    ]);
  });

  it("reads a tab-separated table of one contrast with no groups, which take the two chosen", () => {
    const table = read("cluster_id\tlogFC\tlogCPM\tp_val\tp_adj\n1\t1.2\t9.1\t0.0001\t0.002\n2\t-0.3\t8.4\t0.4\t0.6\n", "da.tsv");
    expect(table).toMatchObject({ hasGroups: false, pColumn: "p_adj", adjusted: true });
    expect(importedTestsOf(table, ["control", "treated"])).toEqual({
      file: "da.tsv",
      rows: [
        { category: "1", group1: "control", group2: "treated", p: 0.002 },
        { category: "2", group1: "control", group2: "treated", p: 0.6 },
      ],
    });
  });

  it("splits a comparison written in one field, and takes R's row names as the categories", () => {
    const table = read('"","Comparison","p_adj"\n"CD4_positive","control vs treated",0.03\n"CD8_positive","low_high",0.5\n"B","a_b_c",0.1\n');
    expect(table.categoryColumn).toBe("(row names)");
    expect(table.rows).toEqual([
      { category: "CD4_positive", group1: "control", group2: "treated", p: 0.03 },
      { category: "CD8_positive", group1: "low", group2: "high", p: 0.5 },
    ]);
    expect(table.skipped).toBe(1);
  });

  it("draws a raw p as given when the table has no adjusted one, and leaves out rows without a p in [0, 1]", () => {
    const table = read("population;group1;group2;pvalue\nA;x;y;0.02\nA;x;z;NA\nA;y;z;1.4\n;x;y;0.1\n");
    expect(table).toMatchObject({ adjusted: false, pColumn: "pvalue", skipped: 3 });
    expect(table.rows).toEqual([{ category: "A", group1: "x", group2: "y", p: 0.02 }]);
  });

  it("says what a table lacks", () => {
    expect(readTestsTable("cluster_id,p_adj\n", "empty.csv")).toEqual({ error: "empty.csv holds no rows." });
    expect(readTestsTable("marker,p_adj\nCD3,0.1\n", "m.csv")).toMatchObject({ error: expect.stringContaining("no column naming the category") });
    expect(readTestsTable("cluster_id,logFC\n1,0.4\n", "fc.csv")).toMatchObject({ error: expect.stringContaining("no column of p values") });
    expect(readTestsTable("cluster_id,p_adj\n1,2\n", "bad.csv")).toMatchObject({ error: expect.stringContaining("no row with a category and a p") });
  });
});
