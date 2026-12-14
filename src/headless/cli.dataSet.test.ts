// @vitest-environment jsdom
// `--data-set 1 --save-workspace` gates the second well of a two-data-set FCS file, and the saved
// workspace declares that well as the app does ("plate (data set 2 of 2, A02).fcs"): a portable one
// bundles the well as an FCS file of its own, a linked one takes it out of the plate again. Either
// reopens A02, not the first well. Synthetic plate: A01 holds 2 events, A02 holds 3.
import { describe, expect, it, beforeAll } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main } from "./cli";
import { readWorkspaceEnvelope } from "../engine/workspace";
import { importGatingOnto, openFcs } from "./headless";
import { saveWorkspace } from "./saveWorkspace";

/** One FCS data set: HEADER, TEXT from `keywords`, then `data` (as src/engine/fcs.test.ts builds them). */
function rawDataSet(keywords: [string, string][], data: Uint8Array): Uint8Array {
  const textStart = 64;
  let begin = 0;
  let text: Uint8Array = new Uint8Array(0);
  for (let i = 0; i < 4; i++) {
    const kv: [string, string][] = [...keywords, ["$BEGINDATA", String(begin)], ["$ENDDATA", String(begin + data.length - 1)]];
    text = new TextEncoder().encode("/" + kv.map(([k, v]) => `${k}/${v.replaceAll("/", "//")}`).join("/") + "/");
    begin = textStart + text.length;
  }
  const out = new Uint8Array(begin + data.length);
  const put = (s: string, at: number) => { for (let i = 0; i < s.length; i++) out[at + i] = s.charCodeAt(i); };
  put("FCS3.1".padEnd(10, " "), 0);
  put(String(textStart).padStart(8), 10);
  put(String(textStart + text.length - 1).padStart(8), 18);
  put(String(begin).padStart(8), 26);
  put(String(begin + data.length - 1).padStart(8), 34);
  put("       0       0", 42);
  out.set(text, textStart);
  out.set(data, begin);
  return out;
}

function f32Rows(rows: number[][]): Uint8Array {
  const out = new Uint8Array(rows.length * rows[0].length * 4);
  const dv = new DataView(out.buffer);
  let off = 0;
  for (const row of rows) for (const v of row) { dv.setFloat32(off, v, true); off += 4; }
  return out;
}

function keywords(n: number, well: string, next: number, btim?: string): [string, string][] {
  return [
    ["$BYTEORD", "1,2,3,4"], ["$DATATYPE", "F"], ["$MODE", "L"], ["$NEXTDATA", String(next).padStart(8, "0")],
    ["$PAR", "2"], ["$TOT", String(n)],
    ["$P1N", "X"], ["$P1B", "32"], ["$P1E", "0,0"], ["$P1R", "262144"],
    ["$P2N", "Y"], ["$P2B", "32"], ["$P2E", "0,0"], ["$P2R", "262144"],
    ["$WELLID", well], ["$CYT", "D1 cytometer"],
    ...(btim ? [["$BTIM", btim] as [string, string]] : []),
  ];
}

/** A plate whose wells record their begin times: A01 (2 events) at `t01`, A02 (3 events) at `t02`. */
function timedPlate(t01: string, t02: string): Uint8Array {
  const first = (next: number) => rawDataSet(keywords(2, "A01", next, t01), f32Rows([[1, 2], [3, 4]]));
  const one = first(first(0).length);
  const two = rawDataSet(keywords(3, "A02", 0, t02), f32Rows([[10, 20], [30, 40], [50, 60]]));
  const out = new Uint8Array(one.length + two.length);
  out.set(one, 0);
  out.set(two, one.length);
  return out;
}

/** Two data sets chained by $NEXTDATA: A01 with 2 events, A02 with 3. */
function plate(): Uint8Array {
  const first = (next: number) => rawDataSet(keywords(2, "A01", next), f32Rows([[1, 2], [3, 4]]));
  const one = first(first(0).length);
  const two = rawDataSet(keywords(3, "A02", 0), f32Rows([[10, 20], [30, 40], [50, 60]]));
  const out = new Uint8Array(one.length + two.length);
  out.set(one, 0);
  out.set(two, one.length);
  return out;
}

/** Another run's plate of the same name and wells: its A02 holds 4 events, the first inside 0-100. */
function otherPlate(): Uint8Array {
  const first = (next: number) => rawDataSet(keywords(2, "A01", next), f32Rows([[1, 2], [3, 4]]));
  const one = first(first(0).length);
  const two = rawDataSet(keywords(4, "A02", 0), f32Rows([[10, 20], [300, 400], [500, 600], [700, 800]]));
  const out = new Uint8Array(one.length + two.length);
  out.set(one, 0);
  out.set(two, one.length);
  return out;
}

/** A rectangle holding every event of either well. */
const TREE = `<?xml version="1.0"?>
<gating:Gating-ML xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating"
  xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes">
  <gating:RectangleGate gating:id="cells" gating:name="Cells">
    <gating:dimension gating:compensation-ref="uncompensated" gating:min="0" gating:max="100"><data-type:fcs-dimension data-type:name="X"/></gating:dimension>
    <gating:dimension gating:compensation-ref="uncompensated" gating:min="0" gating:max="100"><data-type:fcs-dimension data-type:name="Y"/></gating:dimension>
  </gating:RectangleGate>
</gating:Gating-ML>`;

let dir = "";

/** counts.json, not counts.csv: a data set's name holds a comma, which the CSV quotes. */
function countsOf(out: string): { file: string; total: string; cells: string }[] {
  const rows = JSON.parse(readFileSync(join(out, "counts.json"), "utf8")) as { file: string; totalEvents: number; events: number }[];
  return rows.map((r) => ({ file: r.file, total: String(r.totalEvents), cells: String(r.events) }));
}

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "gatelab-headless-data-set-"));
  writeFileSync(join(dir, "plate.fcs"), plate());
  mkdirSync(join(dir, "run2"));
  writeFileSync(join(dir, "run2", "plate.fcs"), otherPlate());
  writeFileSync(join(dir, "tree.xml"), TREE);
});

describe("a workspace saved from --data-set 1 reopens that well", () => {
  it("the run itself gates A02 (3 events)", async () => {
    const out = join(dir, "run");
    const status = await main(["--gating", join(dir, "tree.xml"), "--data-set", "1", "--out", out, join(dir, "plate.fcs")], { log: () => {}, warn: () => {} });
    expect(status).toBe(0);
    expect(countsOf(out).map((r) => [r.total, r.cells])).toEqual([["3", "3"]]);
  });

  it("portable: reopening the saved workspace counts A02's 3 events, not A01's 2", async () => {
    const ws = join(dir, "portable.gatelab");
    const save = await main(["--gating", join(dir, "tree.xml"), "--data-set", "1", "--save-workspace", ws, "--portable", "--out", join(dir, "save-p"), join(dir, "plate.fcs")], { log: () => {}, warn: () => {} });
    expect(save).toBe(0);
    const envelope = readWorkspaceEnvelope(new Uint8Array(readFileSync(ws)));
    const declared = (envelope.raw as { samples: { fileName: string; dataPath: string }[] }).samples;
    expect(declared.map((d) => d.fileName)).toEqual(["plate (data set 2 of 2, A02).fcs"]);
    // The well alone is bundled, as the app carries one data set of a plate.
    expect(envelope.fcsByPath?.[declared[0].dataPath]?.length).toBeLessThan(plate().length);
    const logs: string[] = [];
    const out = join(dir, "reopen-p");
    const status = await main(["--gating", ws, "--out", out], { log: (l) => logs.push(l), warn: (l) => logs.push(l) });
    expect(status, logs.join("\n")).toBe(0);
    expect(countsOf(out).map((r) => [r.total, r.cells])).toEqual([["3", "3"]]);
  });

  it("linked: reopening the saved workspace with the plate counts A02's 3 events", async () => {
    const ws = join(dir, "linked.gatelab");
    const save = await main(["--gating", join(dir, "tree.xml"), "--data-set", "1", "--save-workspace", ws, "--out", join(dir, "save-l"), join(dir, "plate.fcs")], { log: () => {}, warn: () => {} });
    expect(save).toBe(0);
    const logs: string[] = [];
    const out = join(dir, "reopen-l");
    const status = await main(["--gating", ws, "--out", out, join(dir, "plate.fcs")], { log: (l) => logs.push(l), warn: (l) => logs.push(l) });
    expect(status, logs.join("\n")).toBe(0);
    expect(countsOf(out).map((r) => [r.total, r.cells])).toEqual([["3", "3"]]);
  });

  it("linked: a same-named plate of another acquisition is refused, not counted as the saved well (FCS-5)", async () => {
    const ws = join(dir, "linked-other.gatelab");
    const save = await main(["--gating", join(dir, "tree.xml"), "--data-set", "1", "--save-workspace", ws, "--out", join(dir, "save-o"), join(dir, "plate.fcs")], { log: () => {}, warn: () => {} });
    expect(save).toBe(0);
    expect(countsOf(join(dir, "save-o")).map((r) => [r.total, r.cells])).toEqual([["3", "3"]]);
    const logs: string[] = [];
    const out = join(dir, "reopen-o");
    const status = await main(["--gating", ws, "--out", out, join(dir, "run2", "plate.fcs")], { log: (l) => logs.push(l), warn: (l) => logs.push(l) });
    // Taken for the saved well, its A02 would count 4 events with 1 inside the gate.
    expect(status).not.toBe(0);
    expect(logs.join("\n")).toMatch(/plate \(data set 2 of 2, A02\)\.fcs records \$TOT 3; data set 2 of plate\.fcs has 4; it is another acquisition/);
    expect(existsSync(join(out, "counts.json"))).toBe(false);
  });
});

describe("a portable workspace headless saved from --data-set before the data set was named in it (FCS-7)", () => {
  // Between 2026-10-20 and 2026-12-10 `--data-set k --save-workspace --portable` declared the
  // plate by its own name, bundled the whole plate and recorded the gated well's identity. Built
  // here with the call it made: the plate's name and bytes, the well's gated sample.
  async function reopenLegacy(gatedWell: number, bundled: Uint8Array, name: string): Promise<{ status: number; logs: string[]; out: string }> {
    const run = timedPlate("10:00:00", "10:02:00");
    const gated = importGatingOnto(openFcs(run, "plate.fcs", { dataSet: gatedWell }), "plate.fcs", TREE, "tree.xml");
    const saved = saveWorkspace([{ gated, bytes: bundled, name: "plate.fcs" }], { portable: true, renames: [], app: "GateLab 0.11.3" });
    const ws = join(dir, `${name}.gatelab`);
    writeFileSync(ws, saved.bytes);
    const logs: string[] = [];
    const out = join(dir, name);
    const status = await main(["--gating", ws, "--out", out], { log: (l) => logs.push(l), warn: (l) => logs.push(l) });
    return { status, logs, out };
  }

  it("reopens A02, the well whose acquisition it recorded, and counts its 3 events", async () => {
    const { status, logs, out } = await reopenLegacy(1, timedPlate("10:00:00", "10:02:00"), "legacy-a02");
    expect(status, logs.join("\n")).toBe(0);
    expect(countsOf(out).map((r) => [r.total, r.cells])).toEqual([["3", "3"]]);
    expect(logs.join("\n")).toContain("recorded the acquisition of data set 2 (A02)");
  });

  it("reopens A01 as it was saved when that is the well recorded", async () => {
    const { status, logs, out } = await reopenLegacy(0, timedPlate("10:00:00", "10:02:00"), "legacy-a01");
    expect(status, logs.join("\n")).toBe(0);
    expect(countsOf(out).map((r) => [r.total, r.cells])).toEqual([["2", "2"]]);
  });

  it("refuses a bundled plate none of whose wells is the acquisition recorded", async () => {
    const { status, logs, out } = await reopenLegacy(1, timedPlate("14:00:00", "14:02:00"), "legacy-other");
    expect(status).not.toBe(0);
    expect(logs.join("\n")).toMatch(/no one data set is confirmed as the acquisition it recorded/);
    expect(existsSync(join(out, "counts.json"))).toBe(false);
  });
});
