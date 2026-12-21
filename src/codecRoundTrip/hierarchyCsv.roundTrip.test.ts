// The hierarchy CSV, written by exportHierarchyCsv and read by parseBarcodeTable (engine/
// barcodeScheme.ts), seeded: every gate the writer does not refuse comes back with its name, kind,
// channels and vertices, and every population it writes comes back with its name, its parent and
// its gates. The membership side of the trip is hierarchyCsvRoundTrip.test.ts; this file is the
// text: names holding the grammar's own characters and words, and the file as a spreadsheet saves
// it again (quoted lines, a trailing delimiter).
import { describe, expect, it } from "vitest";
import { exportHierarchyCsv, parseBarcodeTable, type BarcodeTable } from "../engine/barcodeScheme";
import { linkChildToParent, newGate, newGateRef, newPopulation, newRootPopulation, type Gate, type PolyRectGate, type PopulationMap } from "../engine/models";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { forSeeds, gen, type Gen } from "./seeded";

const CHANNELS = ["FSC-A", "SSC-A", "FL1-A", "FL2-A"];
/** Characters a name may hold that the grammar does not reserve for gate names (barcodeScheme.ts, unreadableGateName). */
const NAME_CHARS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", " ", "+", "-", "/", "(", ")", "_", ".", "é", "γ", "日"];

interface Tree {
  gates: PolyRectGate[];
  populations: PopulationMap;
  root: string;
}

function uniqueName(g: Gen, taken: Set<string>, extra: readonly string[]): string {
  for (;;) {
    let name = g.string(NAME_CHARS, 1, 10).trim();
    if (extra.length && g.bool(0.5)) name = `${name}${g.pick(extra)}${g.string(NAME_CHARS, 1, 4).trim()}`;
    name = name.trim();
    if (name && !taken.has(name) && name !== "All Events" && !/^(?:not\s|!)/i.test(name)) {
      taken.add(name);
      return name;
    }
  }
}

/** A tree of raw rectangles and polygons, each population under a random earlier one. */
function tree(g: Gen, gateExtra: readonly string[], popExtra: readonly string[]): Tree {
  const gateNames = new Set<string>();
  const gates: PolyRectGate[] = [];
  for (let i = 0; i < g.int(1, 6); i++) {
    const x = g.pick(CHANNELS);
    let y = g.pick(CHANNELS);
    while (y === x) y = g.pick(CHANNELS);
    const lo = () => Math.round(g.next() * 50000);
    const kind = g.pick(["rectangle", "polygon"] as const);
    const vertices: [number, number][] = kind === "rectangle"
      ? (() => { const [x0, y0] = [lo(), lo()]; const [x1, y1] = [x0 + 1 + lo(), y0 + 1 + lo()]; return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]; })()
      : Array.from({ length: g.int(3, 7) }, () => [lo() + g.next(), lo() - g.next()] as [number, number]);
    gates.push({ ...newGate(uniqueName(g, gateNames, gateExtra), kind, x, y, vertices), space: "raw", bounds: "closed" } as PolyRectGate);
  }
  const root = newRootPopulation();
  let populations: PopulationMap = { [root.population_id]: root };
  const ids = [root.population_id];
  const popNames = new Set<string>();
  for (let i = 0; i < g.int(1, 6); i++) {
    const refs = Array.from({ length: g.int(1, Math.min(3, gates.length)) }, () => g.pick(gates))
      .filter((gate, k, all) => all.indexOf(gate) === k)
      .map((gate) => newGateRef(gate.gate_id, g.bool(0.75)));
    const parent = g.pick(ids);
    const p = newPopulation(uniqueName(g, popNames, popExtra), refs, parent);
    populations[p.population_id] = p;
    populations = linkChildToParent(populations, p.population_id, parent);
    ids.push(p.population_id);
  }
  return { gates, populations, root: root.population_id };
}

function exportTree(t: Tree) {
  const byId: Record<string, Gate> = Object.fromEntries(t.gates.map((gate) => [gate.gate_id, gate]));
  return { byId, out: exportHierarchyCsv(t.gates, t.populations, t.root, "a synthetic workspace") };
}

function expectBack(t: Tree, csv: string, refused: ReadonlySet<string>, label: string, table?: BarcodeTable): void {
  const back = table ?? parseBarcodeTable(csv);
  expect(back.problems, `${label}: problems reading the file`).toEqual([]);
  const byName = new Map(back.gateDeclarations.map((d) => [d.name, d]));
  for (const gate of t.gates) {
    if (refused.has(gate.gate_id)) continue;
    const d = byName.get(gate.name);
    expect(d, `${label}: gate ${JSON.stringify(gate.name)} comes back`).toBeTruthy();
    expect({ type: d!.gate_type, x: d!.x, y: d!.y, space: d!.space }, `${label}: gate ${JSON.stringify(gate.name)}`).toEqual({ type: gate.gate_type, x: gate.x_channel, y: gate.y_channel, space: "raw" });
    const xs = (vs: readonly (readonly number[])[]) => vs.map((v) => [v[0], v[1]]);
    if (gate.gate_type === "polygon") expect(xs(d!.vertices), `${label}: vertices of ${JSON.stringify(gate.name)}`).toEqual(xs(gate.vertices));
  }
  // Populations written: every one whose gates were all written, and whose parent was.
  const gateName = new Map(t.gates.map((gate) => [gate.gate_id, gate.name]));
  const written = new Set<string>([t.root]);
  const pops = Object.values(t.populations).filter((p) => p.population_id !== t.root);
  for (let pass = 0; pass < pops.length; pass++) {
    for (const p of pops) {
      if (written.has(p.population_id) || !p.parent_id || !written.has(p.parent_id)) continue;
      if (p.gate_refs.some((r) => refused.has(r.gate_id))) continue;
      written.add(p.population_id);
    }
  }
  const declared = new Map(back.populationDeclarations.map((d) => [d.name, d]));
  for (const p of pops) {
    if (!written.has(p.population_id)) continue;
    const d = declared.get(p.name);
    expect(d, `${label}: population ${JSON.stringify(p.name)} comes back`).toBeTruthy();
    const parent = t.populations[p.parent_id!];
    expect({ parent: d!.parent, gates: d!.gates, excluded: d!.excluded }, `${label}: population ${JSON.stringify(p.name)}`).toEqual({
      parent: parent.population_id === t.root ? "All Events" : parent.name,
      gates: p.gate_refs.map((r) => gateName.get(r.gate_id)),
      excluded: p.gate_refs.filter((r) => !r.include).map((r) => gateName.get(r.gate_id)),
    });
  }
}

function run(g: Gen, label: string, gateExtra: readonly string[], popExtra: readonly string[], resave?: (csv: string) => string): void {
  const t = tree(g, gateExtra, popExtra);
  const { out } = exportTree(t);
  const refused = new Set(out.gateRefusals.map((r) => r.gate_id));
  expectBack(t, resave ? resave(out.csv) : out.csv, refused, label);
}

/** The file as a spreadsheet saves it again: each line a cell, quoted where it holds a comma or a quote. */
function asSpreadsheetQuotes(csv: string): string {
  return csv.split("\n").map((line) => (/[",]/.test(line) ? `"${line.replace(/"/g, '""')}"` : line)).join("\n");
}

describe("hierarchy CSV round trip (exportHierarchyCsv to parseBarcodeTable), seeded", () => {
  it("plain names: every written gate and population comes back", () => {
    forSeeds(80, (g, label) => run(g, label, [], []));
  });

  it("gate names holding characters the grammar does not reserve come back", () => {
    forSeeds(60, (g, label) => run(g, label, ["=", "<", ">", ":", "#", " x ", "'", "\""], []));
  });

  it("names quoted as a spreadsheet quotes a line come back", () => {
    forSeeds(40, (g, label) => run(g, label, [], [], asSpreadsheetQuotes));
  });

  it("hierarchy CSV: a population whose name holds \"<\", \"=\" or the word \"under\" comes back with its name and parent", () => {
    // parsePopulationDeclaration reads the head of "# population: Name < Parent = gates" up to
    // the first "=" and splits it at the first "<" or "under". Until 2026-12 exportHierarchyCsv
    // wrote a population's name as it stood; it now quotes a name that would not read back bare
    // (hierarchyNameText), and the reader takes a quoted name or parent whole.
    forSeeds(40, (g, label) => run(g, label, [], [" < ", "=", " under ", "<"]));
  });

  it("hierarchy CSV: a population named \"Cells under 5\" comes back with its name, under All Events (smallest case)", () => {
    const gate = { ...newGate("G1", "rectangle", "FSC-A", "SSC-A", [[0, 0], [10, 0], [10, 10], [0, 10]]), space: "raw", bounds: "closed" } as PolyRectGate;
    const root = newRootPopulation();
    const p = newPopulation("Cells under 5", [newGateRef(gate.gate_id, true)], root.population_id);
    let populations: PopulationMap = { [root.population_id]: root, [p.population_id]: p };
    populations = linkChildToParent(populations, p.population_id, root.population_id);
    expectBack({ gates: [gate], populations, root: root.population_id }, exportTree({ gates: [gate], populations, root: root.population_id }).out.csv, new Set(), "minimal");
  });

  it.fails("[XF:HCSV.name-edge-space] hierarchy CSV: a gate or population name with a leading or trailing space comes back without it", () => {
    const gate = { ...newGate(" G1 ", "rectangle", "FSC-A", "SSC-A", [[0, 0], [10, 0], [10, 10], [0, 10]]), space: "raw", bounds: "closed" } as PolyRectGate;
    const root = newRootPopulation();
    const p = newPopulation("Cells ", [newGateRef(gate.gate_id, true)], root.population_id);
    let populations: PopulationMap = { [root.population_id]: root, [p.population_id]: p };
    populations = linkChildToParent(populations, p.population_id, root.population_id);
    expectBack({ gates: [gate], populations, root: root.population_id }, exportTree({ gates: [gate], populations, root: root.population_id }).out.csv, new Set(), "minimal");
  });

  it("hierarchy CSV: a trailing delimiter after a rectangle line, as some spreadsheets pad rows, is ignored", () => {
    // parseGateDeclaration's range pattern wants white space or the end of the line after the
    // upper bound, and until 2026-12 "y 3..4,,," was refused; a comment line's padding is now
    // dropped before it is read (codecs/delimitedText.ts, withoutPadding).
    forSeeds(40, (g, label) => run(g, label, [], [], (csv) => csv.split("\n").map((line) => (line ? `${line},,,` : line)).join("\n")));
  });

  it("hierarchy CSV: population names holding quotes, \"<\", \"=\" and \"under\", quoted again as a spreadsheet quotes a line, come back", () => {
    forSeeds(40, (g, label) => run(g, label, [], ['"', ' "x" ', " < ", "=", " UNDER ", "<"], asSpreadsheetQuotes));
  });

  it("hierarchy CSV: a population name with a leading quote, and one ending in a delimiter, come back with them", () => {
    const gate = { ...newGate("G1", "rectangle", "FSC-A", "SSC-A", [[0, 0], [10, 0], [10, 10], [0, 10]]), space: "raw", bounds: "closed" } as PolyRectGate;
    const root = newRootPopulation();
    const p = newPopulation('"D1" cells', [newGateRef(gate.gate_id, true)], root.population_id);
    const q = newPopulation("CD4_positive,", [newGateRef(gate.gate_id, false)], p.population_id);
    let populations: PopulationMap = { [root.population_id]: root, [p.population_id]: p, [q.population_id]: q };
    populations = linkChildToParent(populations, p.population_id, root.population_id);
    populations = linkChildToParent(populations, q.population_id, p.population_id);
    const t = { gates: [gate], populations, root: root.population_id };
    expectBack(t, exportTree(t).out.csv, new Set(), "leading quote");
  });

  it("hierarchy CSV: a quoted line padded by a spreadsheet is read as the comment it is", () => {
    const csv = '"# gate: P1 | polygon | FSC-A x SSC-A | raw | (0,0) (10,0) (10,10)",,,\n# population: "Cells < 5" < All Events = P1,,,\n';
    const back = parseBarcodeTable(csv);
    expect(back.problems).toEqual([]);
    expect(back.gateDeclarations.map((d) => d.name)).toEqual(["P1"]);
    expect(back.populationDeclarations.map((d) => [d.name, d.parent, d.gates])).toEqual([["Cells < 5", "All Events", ["P1"]]]);
  });

  it("hierarchy CSV: a population name holding a line break is refused at export by name, with everything beneath it, and the file stays one comment per line", () => {
    const gate = { ...newGate("G1", "rectangle", "FSC-A", "SSC-A", [[0, 0], [10, 0], [10, 10], [0, 10]]), space: "raw", bounds: "closed" } as PolyRectGate;
    const root = newRootPopulation();
    const p = newPopulation("Cells\nD1", [newGateRef(gate.gate_id, true)], root.population_id);
    const child = newPopulation("Live", [newGateRef(gate.gate_id, true)], p.population_id);
    let populations: PopulationMap = { [root.population_id]: root, [p.population_id]: p, [child.population_id]: child };
    populations = linkChildToParent(populations, p.population_id, root.population_id);
    populations = linkChildToParent(populations, child.population_id, p.population_id);
    const { out } = exportTree({ gates: [gate], populations, root: root.population_id });
    expect(out.nPopulations).toBe(0);
    expect(out.notes[0]).toBe('"Cells\\nD1": a population name holding a line break cannot be written on a "# population:" line, so the population is left out; rename it to write it.');
    expect(out.notes[1]).toMatch(/^Live: it is beneath "Cells\\nD1", which was left out/);
    const back = parseBarcodeTable(out.csv);
    expect(back.populationDeclarations).toEqual([]);
    expect(out.csv.split("\n").filter((l) => l && !l.startsWith("#"))).toEqual([]);
  });

  it("hierarchy CSV: \"# samples under:\" takes a quoted name", () => {
    const back = parseBarcodeTable('# population: "A < B" = G1\n# samples under: "A < B"\n');
    expect(back.samplesUnder).toBe("A < B");
  });
});

// Well-formed files read, and hierarchies write, exactly as before: digests of what
// parseBarcodeTable makes of seeded hand-written files and of what exportHierarchyCsv writes for
// trees with plain names (its first line, which carries the date, left out), recorded on the base
// tree (test/codec-roundtrip at ace8bd1b) with GATELAB_PRINT_DIGESTS=<a file to write them to>.
// Left out of the inputs, as changed on purpose: a population name or "# samples under:" name
// beginning with a quote, and a comment line ending in a delimiter.
const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

function handWritten(g: Gen): string {
  const word = () => g.string([..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789", "+", "-", "_"], 1, 7);
  const name = () => g.pick([word(), `${word()} ${word()}`, `${word()}" ${word()}`, `${word()}+`, "All Events"]);
  const lines: string[] = [];
  const gates: string[] = [];
  for (let i = 0; i < g.int(0, 4); i++) {
    const n = `G${i}${word()}`;
    gates.push(n);
    const ch = `${g.pick(CHANNELS)} ${g.pick(["x", "X", "×"])} ${g.pick(CHANNELS)}`;
    const scale = g.pick(["raw", "asinh", "linear", "asinh(5)", "linear, asinh", "asinh (150)", "display"]);
    lines.push(g.bool()
      ? `# gate: ${n} | ${g.pick(["rectangle", "rect"])} | ${ch} | ${scale} | x ${g.pick(["full", "1..2", "0..<5", "-3 to 4"])} | y ${g.pick(["3..4", "0..<9", "1e3..2e4"])}`
      : `# gate: ${n} | ${g.pick(["polygon", "poly"])} | ${ch} | ${scale} | (0,0) (${g.int(1, 9)},0) (${g.int(1, 9)};${g.int(1, 9)})`);
  }
  for (let i = 0; i < g.int(0, 5); i++) {
    const refs = Array.from({ length: g.int(1, 3) }, () => `${g.pick(["", "not ", "!"])}${gates.length ? g.pick(gates) : word()}`);
    const parent = g.pick(["", ` < ${name()}`, ` under ${name()}`, " < All Events"]);
    lines.push(`# ${g.pick(["population", "qc", "parent"])}: ${name()}${parent} ${g.pick(["=", " = "])} ${refs.join(g.pick([", ", "; ", " & ", " and "]))}`);
  }
  if (g.bool(0.3)) lines.push(`# samples under: ${name()}`);
  if (g.bool(0.3)) lines.push(`# plane: ${g.pick(["195Pt x 194Pt", "103Rh(display) x 89Y", "A/B"])}`);
  if (g.bool(0.2)) lines.push(g.pick(["# population: = G1", "# gate: only | two", "# population: A <  = G1"]));
  // Some lines as a spreadsheet quotes them.
  const out = lines.map((l) => (g.bool(0.2) ? `"${l.replace(/"/g, '""')}"` : l));
  if (g.bool(0.4)) out.push("name,file_name,89Y,113In", "01,s1.fcs,1,0", '02,"s,2.fcs",0,1');
  return out.join(g.pick(["\n", "\r\n"]));
}

function hierarchyDigests(): Record<string, string[]> {
  const reads: string[] = [];
  const writes: string[] = [];
  for (let i = 0; i < 80; i++) reads.push(sha(JSON.stringify(parseBarcodeTable(handWritten(gen(4000 + i))))));
  for (let i = 0; i < 40; i++) {
    const { out } = exportTree(tree(gen(4500 + i), ["=", ">", ":", "#"], []));
    writes.push(sha(out.csv.split("\n").slice(1).join("\n") + JSON.stringify(out.notes)));
  }
  return { reads, writes };
}

/** Recorded on the base tree; see above. */
const BASE: Record<string, string[]> = {
  reads: [
    "bddd33de4c3a47d6",
    "67f29b680dd9523d",
    "1598ab2bf5817af6",
    "15ba43e690f48fec",
    "a681f6a4ab52a5ee",
    "9e8b367b665815ac",
    "73abdc1d1700c73e",
    "0614362b67f954c5",
    "2b30a941dddfb8aa",
    "3c8935815d31385a",
    "f86e291ab8506d29",
    "2fcb9f6972dafa1b",
    "98ae4ca4ace69ab4",
    "48e849f8a2150d56",
    "956e1014c3de9b67",
    "81f7dfa9fe3545d1",
    "24b76e03427ee4cf",
    "db8fc08c459bac88",
    "75b314ac3ae7826d",
    "a569451b6540da3f",
    "30fbe3c67cb4889d",
    "7e329dbf20615585",
    "89df56571cd6296c",
    "96909bd228bcce8f",
    "20b084399c9787ba",
    "3782af6b95a13810",
    "3cbb8949c93127e1",
    "153c616689bf8750",
    "3408e6e8fcc74d72",
    "2b263f9125593d08",
    "8b264665d3da9947",
    "5e01114312e2aa26",
    "4361f9e0a0430773",
    "c452c4c18969a21b",
    "7eb29114f72fae59",
    "b094afa1c303dd2d",
    "ee19e6b15b7fee46",
    "0526c4a0ccd425e4",
    "35decddea2beca68",
    "ac3634fb35a9c6ee",
    "e4297bbd88776530",
    "3c646ebe91ab8a58",
    "7e9a2cf4eb3e0144",
    "819c987bc88a1006",
    "9b97d610d769e5e2",
    "206694488559a791",
    "11e11d8589278c22",
    "3385e64e52e4735b",
    "689e2e2c8ff0a4a6",
    "0a2e1c8dfbae9fbf",
    "b85fd222ca98d618",
    "9e222f63c6f575c8",
    "62e5ab7f7dd3fe4c",
    "d49803173fd15974",
    "1678cbab5748d447",
    "c67ddb61027f0d6f",
    "383749273a8711a8",
    "101ca07452fc83ac",
    "f550be3ed5e2aea5",
    "f21df89c0e2c2ead",
    "a023538737807480",
    "6e9725f599c5fd87",
    "503a84a5af3aca74",
    "725fe59eb5bf981a",
    "46ce0e8105317660",
    "409764540db291f7",
    "8a5681893ae2ea40",
    "294856b98b295e6c",
    "e9916cd7d062eb9e",
    "4009ba8df3476583",
    "1ce3ee4c7bf9da50",
    "7e839a376b78fb73",
    "988b587e05b84ab1",
    "89426bf1108b0863",
    "b59a750771c082b7",
    "f7c418760ea0b345",
    "939194c4829ff50b",
    "72860c2055980639",
    "fcfdc4b2cf68734c",
    "faae05d828e1d85f",
  ],
  writes: [
    "401a995796eabc25",
    "7391c177096e2a8f",
    "b4508cf42c17bdc3",
    "fddad7cfa8220d36",
    "5a10972a77f70aa3",
    "2a6a1b030cef1c7a",
    "13f79eaa1c056773",
    "b798638cf5ef38d2",
    "c3382a0e0bdf5cc4",
    "5e49d05dfb82473c",
    "15d4992017b1bdc6",
    "6bcec450134c2d4c",
    "9512262dd9b04243",
    "5120d2bb2357fa36",
    "27a676a80e8dc4de",
    "2ae62000164363fe",
    "431f2ca55d3867c5",
    "5da2a0b6ed6a88b4",
    "c62d0e3459463d9f",
    "091d749835ec12ee",
    "3061e0096dbee2b5",
    "8c84cca1e15e9b97",
    "b64bad1a679ab58e",
    "625b5a1a704a657b",
    "e7a2c1cc713c2b5f",
    "aa630fa79231415b",
    "f5a1b331e054a78b",
    "e4f4c14b3fe7f25a",
    "a264064deb220420",
    "3b63c2f05d204f45",
    "d43a55c8c2cabfc7",
    "25d2198d0ba9c8c2",
    "981c8168a6e5486f",
    "041e6e6d036d71f1",
    "ec7ac9dcd528cfb9",
    "821356bcc9e5c206",
    "fe35bfb5e0774630",
    "3da9dc79b28b00db",
    "5fba574543bb1e7d",
    "c78e59ff897d9e75",
  ],
};

describe("hierarchy CSV: well-formed files read, and hierarchies write, as before", () => {
  // The digest writer is registered only when GATELAB_PRINT_DIGESTS is set, and the comparison only
  // when it is not, so neither is ever a declared case that is skipped.
  if (process.env.GATELAB_PRINT_DIGESTS) {
    it("writes the digests to the file GATELAB_PRINT_DIGESTS names", () => {
      writeFileSync(process.env.GATELAB_PRINT_DIGESTS!, JSON.stringify(hierarchyDigests(), null, 2));
    });
  } else {
    it("hand-written files parse, and plain trees export, to the base tree's digests", () => {
      const now = hierarchyDigests();
      expect(Object.keys(BASE).sort()).toEqual(["reads", "writes"]);
      for (const key of Object.keys(BASE)) expect(now[key], key).toEqual(BASE[key]);
    });
  }
});

