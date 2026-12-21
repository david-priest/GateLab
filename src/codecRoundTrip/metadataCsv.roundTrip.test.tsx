// @vitest-environment jsdom
// The metadata table's CSV, written by "Export template" (EditableMetaTable.tsx, downloadTemplate)
// and read by "Import CSV/TSV…" (engine/metadata.ts, parseMetadataTable), seeded: every file name,
// column name and value comes back as it was written, whatever quotes, commas, line breaks, tabs
// or spaces it holds, and a spreadsheet's trailing delimiter adds nothing.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditableMetaTable, type MetaRow } from "../ui/EditableMetaTable";
import { parseMetadataTable } from "../engine/metadata";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { ALNUM, forSeeds, gen, type Gen } from "./seeded";

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => vi.unstubAllGlobals());

interface Table {
  rows: MetaRow[];
  columns: string[];
  values: Record<string, Record<string, string>>;
}

/** The CSV "Export template" downloads for `table`. */
async function exported(table: Table): Promise<string> {
  let blob: Blob | null = null;
  const create = vi.fn((b: Blob) => { blob = b; return "blob:synthetic"; });
  const revoke = vi.fn();
  Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(
    <EditableMetaTable
      title="Samples" rowHeader="Sample" fixedHeaders={[]} rows={table.rows}
      columns={table.columns.map((name) => ({ name }))} values={table.values}
      onSetCell={() => {}} onAddColumn={() => {}} onRenameColumn={() => {}} onDeleteColumn={() => {}}
      templateFilename="metadata_template.csv" templateKeyHeader="filename" hint="" emptyMessage="" />,
  ));
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "Export template");
  expect(button, "the Export template button").toBeTruthy();
  act(() => button!.click());
  click.mockRestore();
  act(() => root.unmount());
  host.remove();
  expect(blob).not.toBeNull();
  return await (blob as unknown as Blob).text();
}

const PLAIN = [...ALNUM, " ", "_", "-", "."];

function cell(g: Gen, awkward: readonly string[]): string {
  const core = g.string(PLAIN, 1, 10).trim() || "D1";
  if (!g.bool(0.6)) return core;
  // Text after the awkward character, so a cell never ends in white space (trimming is its own case below).
  return core + g.pick(awkward) + g.string(ALNUM, 1, 6);
}

function table(g: Gen, awkward: readonly string[], awkwardColumns = true): Table {
  const nCols = g.int(1, 4);
  const columns: string[] = [];
  while (columns.length < nCols) {
    const c = g.pick(["group", "donor", "batch", "time point", "CD4_positive"]) + (awkwardColumns && g.bool(0.4) ? g.pick(awkward) + columns.length : String(columns.length));
    if (!columns.includes(c)) columns.push(c);
  }
  const rows: MetaRow[] = [];
  const values: Record<string, Record<string, string>> = {};
  const names = new Set<string>();
  for (let r = 0; r < g.int(1, 5); r++) {
    let name: string;
    do name = `${cell(g, awkward)}.fcs`; while (names.has(name.trim().toLowerCase()));
    names.add(name.trim().toLowerCase());
    const id = `f${r + 1}`;
    rows.push({ id, name, fixed: [] });
    values[id] = Object.fromEntries(columns.map((c) => [c, g.bool(0.15) ? "" : cell(g, awkward)]));
  }
  return { rows, columns, values };
}

async function roundTrip(t: Table, label: string, text?: string): Promise<void> {
  const parsed = parseMetadataTable(text ?? (await exported(t)));
  expect(parsed.columns, `${label}: columns`).toEqual(t.columns);
  expect(Object.keys(parsed.byFileName).sort(), `${label}: file names`).toEqual(t.rows.map((r) => r.name).sort());
  for (const r of t.rows) expect(parsed.byFileName[r.name], `${label}: row ${JSON.stringify(r.name)}`).toEqual(t.values[r.id]);
}

async function forSeedsAsync(cases: number, body: (g: Gen, label: string) => Promise<void>): Promise<void> {
  const pending: { g: Gen; label: string }[] = [];
  forSeeds(cases, (g, label) => { pending.push({ g, label }); });
  for (const { g, label } of pending) await body(g, label);
}

describe("metadata CSV: Export template, then Import CSV/TSV, seeded", () => {
  it("quotes, commas and line feeds inside file names and values come back", async () => {
    await forSeedsAsync(40, async (g, label) => roundTrip(table(g, [",", "\"", "\n", ", ", "\"x\""], false), label));
  });

  it("metadata CSV: a column name holding a comma, a quote or a line feed comes back as one column", async () => {
    // Until 2026-12 downloadTemplate quoted every body cell but joined the header row as it stood;
    // both now go through the codec's joinRecord (engine/codecs/delimitedText.ts).
    await forSeedsAsync(20, async (g, label) => roundTrip(table(g, [",", "\"", "\n", ", "]), label));
  });

  it("metadata CSV: a column name holding a comma comes back as one column (smallest case)", async () => {
    await roundTrip({ rows: [{ id: "f1", name: "D1.fcs", fixed: [] }], columns: ["time, h"], values: { f1: { "time, h": "24" } } }, "minimal");
  });

  it.fails("[XF:MCSV.trailing-delimiter] metadata CSV: a trailing delimiter on every line, as some spreadsheets pad rows, adds an empty column named col<n>", async () => {
    // parseMetadataTable names a blank header cell col<n> rather than dropping a trailing empty one.
    await forSeedsAsync(10, async (g, label) => {
      const t = table(g, [",", "\""], false);
      const padded = (await exported(t)).split("\n").map((line) => (line ? `${line},` : line)).join("\n");
      await roundTrip(t, label, padded);
    });
  });

  it.fails("[XF:MCSV.value-edge-space] metadata CSV: a value or file name with a leading or trailing space comes back without it", async () => {
    // EditableMetaTable.tsx downloadTemplate quotes only on '"', ',' and '\n', and metadata.ts
    // splitLine trims every cell after unquoting, quoted or not.
    await roundTrip({ rows: [{ id: "f1", name: "D1.fcs", fixed: [] }], columns: ["group"], values: { f1: { group: " treated " } } }, "minimal");
  });

  it("metadata CSV: a carriage return inside a value stays in its row", async () => {
    // Until 2026-12 downloadTemplate did not quote a value holding "\r", and splitRecords ended a
    // record at it.
    await roundTrip({ rows: [{ id: "f1", name: "D1.fcs", fixed: [] }, { id: "f2", name: "D2.fcs", fixed: [] }], columns: ["group"], values: { f1: { group: "B1\rB2" }, f2: { group: "control" } } }, "minimal");
  });

  it("metadata CSV: a column name holding a tab leaves the file comma-separated", async () => {
    // parseMetadataTable chooses tab when the header has more tabs than commas; until 2026-12 it
    // counted the tabs inside a quoted column name (now codecs/delimitedText.ts, chooseDelimiter).
    await roundTrip({ rows: [{ id: "f1", name: "D1.fcs", fixed: [] }], columns: ["group\tA\tB"], values: { f1: { "group\tA\tB": "treated" } } }, "minimal");
  });

  it("metadata CSV: column names and values holding commas, quotes, tabs, carriage returns and line feeds come back, seeded", async () => {
    await forSeedsAsync(40, async (g, label) => roundTrip(table(g, [",", "\"", "\t", "\r", "\n", "\r\n", "\t\t", ", "]), label));
  });

  it("metadata CSV: a tab-separated file whose header quotes a column name holding commas reads as tab-separated", () => {
    // Before, the commas inside the quoted name outnumbered the tabs and the file was read as CSV.
    const parsed = parseMetadataTable('filename\t"dose, mg, per kg"\tgroup\nD1.fcs\t5\ttreated\n');
    expect(parsed.columns).toEqual(["dose, mg, per kg", "group"]);
    expect(parsed.byFileName["D1.fcs"]).toEqual({ "dose, mg, per kg": "5", group: "treated" });
  });
});

// Well-formed files read, and templates write, exactly as before the codec: digests of what
// parseMetadataTable makes of seeded hand-written CSV and TSV files, and of the bytes "Export
// template" writes, recorded on the base tree (test/codec-roundtrip at ace8bd1b) by running this
// file there with GATELAB_PRINT_DIGESTS=<a file to write them to>. Left out of the inputs, as
// changed on purpose: a header whose quoted names hold the other delimiter (the delimiter choice),
// and column names or values holding a tab or carriage return, or column names holding a comma,
// quote or line feed (now quoted by the writer).
const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

function handWritten(g: Gen): string {
  const delim = g.pick([",", "\t"]);
  const other = delim === "," ? "\t" : ",";
  const plain = () => g.string([...ALNUM, "_", "-", "."], 1, 8);
  const quoted = (allowOther: boolean) => {
    const parts = [plain(), g.pick([delim, "\"\"", "\n", " ", ...(allowOther ? [other] : [])]), plain()];
    return `"${parts.join("")}"`;
  };
  const cell = (header: boolean) => {
    switch (g.int(0, 6)) {
      case 0: return quoted(!header);
      case 1: return `${plain()}" ${plain()}`; // a quote further into a cell is a character
      case 2: return `  ${plain()} `;
      case 3: return header ? plain() : "";
      default: return plain();
    }
  };
  const nCols = g.int(1, 4);
  const header = ["filename", ...Array.from({ length: nCols }, () => cell(true))];
  const lines = [header.join(delim)];
  for (let r = 0; r < g.int(1, 6); r++) {
    lines.push([`${plain()}.fcs`, ...Array.from({ length: nCols }, () => cell(false))].join(delim));
    if (g.bool(0.1)) lines.push("");
  }
  const pad = g.bool(0.15) ? delim : "";
  const eol = g.pick(["\n", "\r\n", "\r"]);
  return lines.map((l) => (l ? l + pad : l)).join(eol) + (g.bool() ? eol : "");
}

function plainTable(g: Gen): Table {
  const nCols = g.int(1, 3);
  const columns = Array.from({ length: nCols }, (_, i) => `${g.pick(["group", "donor", "batch"])}${i}`);
  const rows: MetaRow[] = [];
  const values: Record<string, Record<string, string>> = {};
  for (let r = 0; r < g.int(1, 4); r++) {
    const id = `f${r + 1}`;
    rows.push({ id, name: `D${r + 1}${g.pick(["", ",x", "\"q\"", " a"])}.fcs`, fixed: [] });
    values[id] = Object.fromEntries(columns.map((c) => [c, g.pick(["", "treated", "control", "B1, B2", "5\" dish", "two\nlines", " spaced "])]));
  }
  return { rows, columns, values };
}

async function metadataDigests(): Promise<Record<string, string[]>> {
  const reads: string[] = [];
  const writes: string[] = [];
  for (let i = 0; i < 60; i++) {
    const text = handWritten(gen(5000 + i));
    let read: string;
    try {
      read = JSON.stringify(parseMetadataTable(text));
    } catch (e) {
      read = `error: ${(e as Error).message}`;
    }
    reads.push(sha(read));
  }
  for (let i = 0; i < 30; i++) writes.push(sha(await exported(plainTable(gen(6000 + i)))));
  return { reads, writes };
}

/** Recorded on the base tree; see above. */
const BASE: Record<string, string[]> = {
  reads: [
    "adddee1639aee78e",
    "713ff250dac66ccc",
    "8611402307ebbc77",
    "c6ca3de1632da8d0",
    "3eccc4b16dcdd630",
    "c6ba751bee42d973",
    "72a3c896c8b7f667",
    "2392e2b1668d4f2b",
    "4489b9bfd800eb65",
    "3974fdc39cef2325",
    "2e4d06092aff9a6b",
    "d0798b491108d6e6",
    "020d6f302fe90204",
    "f6448bccec4f09d9",
    "748de8ae91ddb1f6",
    "630c2435bb060d64",
    "c48b5e49d9ed5318",
    "d35b9858a3217b3f",
    "5d66e8506f3a19f9",
    "49468b77e91a1a24",
    "265d8bdc46fb98a5",
    "303bdcf0c81aa512",
    "3414d0d8595c123e",
    "102a8d46264e984a",
    "f919e43c04e11fb7",
    "b0b8ffcc81036d2a",
    "45bc9cf9f502f5e6",
    "105f07230645f120",
    "c569958d6c161d68",
    "2cdbf8c5bc574b8c",
    "6384a88e04db260e",
    "adec6a555e459317",
    "d8f3699187b3619f",
    "3f7893f2d8584213",
    "733bb4b11a6e32be",
    "ae9c5c95fb64f0ad",
    "a9234b1e608b0a5e",
    "1f97da0edf519f0b",
    "ccde36664095d288",
    "bc1bd18d36bbe490",
    "b9f892ab84667600",
    "6f1b462165f8b151",
    "06a980b793c99abf",
    "c9867c4f7d5862f4",
    "2878aea632cfd16e",
    "06c08024af0aee4b",
    "463b0ddd011caca0",
    "eed74d5b774cf848",
    "bf40f2cff097ad27",
    "0f9a2b24ee0d0884",
    "8c25ecdf8ffe08c6",
    "1b0f62f397cda08c",
    "bf6713decf656687",
    "3641d17f24aae746",
    "fe478cd21f858b09",
    "c98dd60536f71697",
    "1e6ceb6a7a39765a",
    "85a31d38feb126f4",
    "1af3afd3e24c71a1",
    "6c8b0065cd7aa044",
  ],
  writes: [
    "b606b4b9f7381115",
    "bc4a6dffbf2b2374",
    "8c11a7099d970a11",
    "ebacb42108dc5657",
    "c36cc4155c1ccfe2",
    "213c99f2ed6ead11",
    "483756357803cb27",
    "4b20f2caf18343ba",
    "012e7e038353df68",
    "9cdda3ab0dac2375",
    "aa227791c22b84e8",
    "aa4793a33deb1c57",
    "2fab6d25a12a210d",
    "46b5179a68ce9773",
    "c596a8f66b1b9aa1",
    "a28b11338f310b07",
    "cb87d8f98dae8da7",
    "8db465789401980b",
    "7ee587ab854c1b35",
    "9a6824efccbef60b",
    "e85bd6bac633fe36",
    "963d4dbfdc5ae1f0",
    "8172243adf826f8c",
    "bdcb56d3dba93a3c",
    "98e6c84cea55c022",
    "97eabbe9e2e02a44",
    "1addd7963abdf799",
    "9b86ec5fe6b94f14",
    "3333412ed1ce4134",
    "686184e09b1ce4d4",
  ],
};

describe("metadata CSV: well-formed files read, and templates write, as before", () => {
  // The digest writer is registered only when GATELAB_PRINT_DIGESTS is set, and the comparison only
  // when it is not, so neither is ever a declared case that is skipped.
  if (process.env.GATELAB_PRINT_DIGESTS) {
    it("writes the digests to the file GATELAB_PRINT_DIGESTS names", async () => {
      writeFileSync(process.env.GATELAB_PRINT_DIGESTS!, JSON.stringify(await metadataDigests(), null, 2));
    });
  } else {
    it("hand-written CSV and TSV files parse, and plain tables export, to the base tree's digests", async () => {
      const now = await metadataDigests();
      expect(Object.keys(BASE).sort()).toEqual(["reads", "writes"]);
      for (const key of Object.keys(BASE)) expect(now[key], key).toEqual(BASE[key]);
    });
  }
});

