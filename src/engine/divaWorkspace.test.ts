// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isDivaWorkspace, listDivaGateTrees, listDivaTubes, pairDivaTube, divaToGatingML } from "./divaWorkspace";
import { gatingMLImportOptionsFor, importGatingML, resolveGatingMLCompensation } from "./gatingml";
import { applyGatingStrategy } from "./populations";
import { parseFcs, type FcsFile } from "./fcs";
import { Sample } from "./sample";
import { S6_SOURCE_DIR as BASE } from "../testFixtures";

const DIVA = `${BASE}/diva-experiment/B cell assay 12.xml`;
const WSP = `${BASE}/flowjo-workspace/25-Sep-2023.wsp`;
const FCS = `${BASE}/flowjo-workspace/Specimen_001_B cell presort.fcs`;
const hasReal = existsSync(DIVA) && existsSync(WSP) && existsSync(FCS);

/** A minimal experiment in the shape Diva writes. */
function synthetic(worksheetGates: string, tubes = ""): string {
  return `<bdfacs version="Version 9.1.2"><experiment name="Synth">
    <acquisition_worksheets name="Global Worksheets">
      <worksheet_template name="Sheet1"><gates>${worksheetGates}</gates></worksheet_template>
    </acquisition_worksheets>
    <specimen name="Specimen_001">${tubes}</specimen>
  </experiment></bdfacs>`;
}
function regionGate(
  fullname: string, name: string, parent: string | null, region: string,
  opts: { logX?: boolean; logY?: boolean; scaledX?: boolean; scaledY?: boolean;
          scaleX?: number; scaleY?: number; count?: number; type?: string } = {},
): string {
  return `<gate fullname="${fullname}" type="${opts.type ?? "Region_Classifier"}">
    <name>${name}</name>${parent ? `<parent>${parent}</parent>` : ""}
    <num_events>${opts.count ?? 10}</num_events>
    <is_x_parameter_log>${opts.logX ?? false}</is_x_parameter_log>
    <is_y_parameter_log>${opts.logY ?? false}</is_y_parameter_log>
    <is_x_parameter_scaled>${opts.scaledX ?? false}</is_x_parameter_scaled>
    <is_y_parameter_scaled>${opts.scaledY ?? false}</is_y_parameter_scaled>
    <x_parameter_scale_value>${opts.scaleX ?? 0}</x_parameter_scale_value>
    <y_parameter_scale_value>${opts.scaleY ?? 0}</y_parameter_scale_value>
    ${region}
  </gate>`;
}
const poly = (xp: string, yp: string, pts: [number, number][]): string =>
  `<region name="r" xparm="${xp}" yparm="${yp}" type="POLYGON_REGION"><points>
     ${pts.map(([x, y]) => `<point x="${x}" y="${y}" />`).join("")}
   </points></region>`;
const rect = (xp: string, yp: string, pts: [number, number][]): string =>
  `<region name="r" xparm="${xp}" yparm="${yp}" type="RECTANGLE_REGION"><points>
     ${pts.map(([x, y]) => `<point x="${x}" y="${y}" />`).join("")}
   </points></region>`;
const ALL = `<gate fullname="All Events" type="EventSource_Classifier"><name>All Events</name><num_events>100</num_events></gate>`;

describe("Diva workspace import", () => {
  it("recognises a Diva export and rejects other XML", () => {
    expect(isDivaWorkspace(synthetic(ALL))).toBe(true);
    expect(isDivaWorkspace("<Workspace><SampleList/></Workspace>")).toBe(false);
    expect(isDivaWorkspace("not xml <<<")).toBe(false);
  });

  it("converts linear polygon and rectangle gates exactly, with names and hierarchy", () => {
    const xml = synthetic(
      ALL +
        regionGate("All Events\\Cells", "Cells", "All Events",
          poly("FSC-A", "SSC-A", [[1000, 2000], [50000, 2000], [50000, 90000]]), { count: 64 }) +
        regionGate("All Events\\Cells\\Singlets", "Singlets", "All Events\\Cells",
          rect("FSC-A", "FSC-H", [[100, 200], [5000, 200], [5000, 9000], [100, 9000]]), { count: 32 }),
    );
    const conv = divaToGatingML(xml, 0);
    expect(conv.warnings).toEqual([]);
    expect(conv.divaCounts).toEqual({ "All Events": 100, Cells: 64, Singlets: 32 });
    expect(conv.gatingMl).toContain('gating:name="Cells"');
    expect(conv.gatingMl).toContain('gating:name="Singlets"');
    // Linear vertices are raw and must survive byte-exact.
    expect(conv.gatingMl).toContain('data-type:value="1000"');
    expect(conv.gatingMl).toContain('gating:min="100"');
    expect(conv.gatingMl).toContain('gating:max="9000"');
    // The child parents to the polygon, and importGatingML rebuilds the chain.
    const res = importGatingML(conv.gatingMl, ["FSC-A", "SSC-A", "FSC-H"], {}, "flow");
    expect(res.n_gates_imported).toBe(2);
    const byName = Object.fromEntries(Object.values(res.gates).map((g) => [g.name, g]));
    expect(byName["Singlets"]).toBeTruthy();
  });

  it("refuses a pure-log axis by name and skips its descendants", () => {
    const xml = synthetic(
      ALL +
        regionGate("All Events\\LogGate", "LogGate", "All Events",
          poly("PE-A", "SSC-A", [[100, 0], [4000, 0], [4000, 4000]]), { logX: true }) +
        regionGate("All Events\\LogGate\\Child", "Child", "All Events\\LogGate",
          rect("FSC-A", "SSC-A", [[0, 0], [10, 0], [10, 10], [0, 10]])),
    );
    expect(() => divaToGatingML(xml, 0)).toThrow(/no gates GateLab can read/);
    // With a surviving sibling the conversion proceeds and the warning names the log gate.
    const xml2 = synthetic(
      ALL +
        regionGate("All Events\\LogGate", "LogGate", "All Events",
          poly("PE-A", "SSC-A", [[100, 0], [4000, 0], [4000, 4000]]), { logX: true }) +
        regionGate("All Events\\Fine", "Fine", "All Events",
          poly("FSC-A", "SSC-A", [[0, 0], [10, 0], [10, 10]])),
    );
    const conv = divaToGatingML(xml2, 0);
    expect(conv.gatingMl).toContain('gating:name="Fine"');
    expect(conv.gatingMl).not.toContain("LogGate");
    expect(conv.warnings.join(" ")).toMatch(/pure log display/);
    expect(conv.warnings.join(" ")).toMatch(/LogGate/);
  });

  it("skips an unknown region type together with its subtree, and says so", () => {
    const xml = synthetic(
      ALL +
        regionGate("All Events\\Oval", "Oval", "All Events",
          `<region name="r" xparm="FSC-A" yparm="SSC-A" type="OVAL_REGION"><points>
             <point x="0" y="0" /><point x="10" y="10" /><point x="0" y="10" /></points></region>`) +
        regionGate("All Events\\Oval\\Under", "Under", "All Events\\Oval",
          poly("FSC-A", "SSC-A", [[0, 0], [10, 0], [10, 10]])) +
        regionGate("All Events\\Fine", "Fine", "All Events",
          poly("FSC-A", "SSC-A", [[0, 0], [10, 0], [10, 10]])),
    );
    const conv = divaToGatingML(xml, 0);
    expect(conv.gatingMl).toContain('gating:name="Fine"');
    expect(conv.gatingMl).not.toContain("Under");
    expect(conv.warnings.join(" ")).toMatch(/OVAL_REGION/);
    expect(conv.warnings.length).toBe(1); // the child is covered by the subtree skip, not re-warned
  });

  it("lists worksheet and tube trees separately", () => {
    const xml = synthetic(
      ALL + regionGate("All Events\\A", "A", "All Events", poly("FSC-A", "SSC-A", [[0, 0], [1, 0], [1, 1]])),
      `<tube name="T1"><data_filename>t1.fcs</data_filename><gates>${ALL}${regionGate(
        "All Events\\B", "B", "All Events", poly("FSC-A", "SSC-A", [[0, 0], [1, 0], [1, 1]]))}</gates></tube>`,
    );
    const trees = listDivaGateTrees(xml);
    expect(trees.map((t) => [t.kind, t.label, t.gateCount, t.dataFilename])).toEqual([
      ["worksheet", "Sheet1", 1, null],
      ["tube", "T1", 1, "t1.fcs"],
    ]);
  });

  it("marks a compensated tube's gates as compensated, so the import evaluates them as Diva did", () => {
    // Synthetic tube D1: Diva's matrix computes compensated V525-A = V525-A - 5 * V450-A, so the
    // stored 10, 20, 30 (V450-A 1, 2, 3) are 5, 10, 15 compensated, and the rectangle V525-A
    // 0..16 holds all 3 events, as Diva counted. On the stored values it holds 1 (10 only).
    const comp = (on: boolean) => `<instrument_settings><compensation_enabled>${on}</compensation_enabled>
      <parameter name="V525-A"><compensation><compensation_coefficient>1</compensation_coefficient><compensation_coefficient>-5</compensation_coefficient></compensation></parameter>
      <parameter name="V450-A"><compensation><compensation_coefficient>0</compensation_coefficient><compensation_coefficient>1</compensation_coefficient></compensation></parameter>
    </instrument_settings>`;
    const xml = (on: boolean) => synthetic(ALL,
      `<tube name="Tube_001"><data_filename>D1.fcs</data_filename>${comp(on)}<gates>${ALL}${regionGate(
        "All Events\\CD4_positive", "CD4_positive", "All Events",
        rect("V525-A", "SSC-A", [[0, 0], [16, 0], [16, 1000], [0, 1000]]), { count: 3 })}</gates></tube>`);
    const file = (): FcsFile => ({
      version: "FCS3.1", nEvents: 3, instrument: "flow", keywords: {}, spillover: null,
      channels: ["FSC-A", "SSC-A", "V525-A", "V450-A"].map((name, index) => ({ index, name, marker: null, bits: 32, range: 262144 })),
      columns: [[10, 20, 30], [100, 200, 300], [10, 20, 30], [1, 2, 3]].map((v) => Float32Array.from(v)),
    });
    const count = (on: boolean) => {
      const conv = divaToGatingML(xml(on), 1);
      const sample = new Sample(file());
      const preview = conv.spillover ? sample.externalSpilloverPreview(conv.spillover.matrix).display : null;
      const res = importGatingML(conv.gatingMl, sample.channelNames(),
        Object.fromEntries(sample.channels.map((c) => [c.pnn, c.key])), "flow", gatingMLImportOptionsFor(sample, preview));
      const resolved = resolveGatingMLCompensation(res.compensation, res.compensation_refs, true, preview);
      // As the import applies it: the matrix installed, and compensation set as the gates ask.
      if (resolved.target) {
        sample.installExternalSpillover(conv.spillover!.matrix, conv.spillover!.name);
        sample.setCompensation(true);
      }
      const strat = applyGatingStrategy(res.gates, res.populations, res.root_population_id, sample.gateAssayData());
      const pop = Object.values(strat.populations).find((p) => p.name === "CD4_positive");
      return { refs: res.compensation_refs, target: resolved.target, n: pop?.event_count };
    };
    // The V525-A dimension says it is compensated; SSC-A, outside the matrix, says nothing.
    expect(divaToGatingML(xml(true), 1).gatingMl.match(/compensation-ref="FCS"/g)).toHaveLength(1);
    expect(count(true)).toEqual({ refs: ["FCS"], target: true, n: 3 });
    // Compensation off in the tube: no matrix, no compensation asked for, the stored values gated.
    expect(count(false)).toEqual({ refs: [], target: null, n: 1 });
  });
});

describe("which tube of an experiment IS the loaded file", () => {
  // Diva names its files Specimen_001_Tube_001.fcs in every experiment. Synthetic experiment.
  const tube = (name: string, file: string, begin: string, end: string, gates = "") =>
    `<tube name="${name}"><data_filename>${file}</data_filename>` +
    `<data_begin_date>${begin}</data_begin_date><data_end_date>${end}</data_end_date><gates>${ALL}${gates}</gates></tube>`;
  const tri = poly("FSC-A", "SSC-A", [[0, 0], [1, 0], [1, 1]]);
  const xml = synthetic(ALL,
    tube("Tube_001", "Specimen_001_Tube_001.fcs", "2024-01-01T10:00:00", "2024-01-01T10:01:00", regionGate("All Events\\P1", "P1", "All Events", tri)) +
    tube("Tube_002", "Specimen_001_Tube_002.fcs", "2024-01-01T10:05:00", "2024-01-01T10:06:00",
      regionGate("All Events\\P1", "P1", "All Events", tri) + regionGate("All Events\\P2", "P2", "All Events", tri)));
  const tubes = listDivaTubes(xml);

  it("reads each tube's recorded acquisition times", () => {
    // The date and times apart, as a file records them: kept whole, a contradiction printed the
    // tube's "$DATE 2024-01-01T10:00:00 and $BTIM 2024-01-01T10:00:00".
    expect(tubes.map((t) => [t.name, t.recorded])).toEqual([
      ["Tube_001", { $DATE: "2024-01-01", $BTIM: "10:00:00", $ETIM: "10:01:00" }],
      ["Tube_002", { $DATE: "2024-01-01", $BTIM: "10:05:00", $ETIM: "10:06:00" }],
    ]);
    expect(listDivaGateTrees(xml).map((t) => t.tubeIndex)).toEqual([null, 0, 1]);
  });

  it("names a tube's specimen, and reads a time zone off its times", () => {
    const zoned = synthetic(ALL, `<specimen name="Specimen_002">${tube("Tube_001", "a.fcs", "2024-01-01T10:00:00+09:00", "2024-01-01T10:01:00Z")}</specimen>`);
    expect(listDivaTubes(zoned)[0].recorded).toEqual({ $DATE: "2024-01-01", $BTIM: "10:00:00", $ETIM: "10:01:00" });
    expect(listDivaGateTrees(zoned).find((t) => t.kind === "tube")?.specimen).toBe("Specimen_002");
  });

  it("pairs the file whose times are the tube's, and not another experiment's file of the same name", () => {
    const own = pairDivaTube(tubes, { name: "Specimen_001_Tube_001.fcs", keywords: { $DATE: "01-JAN-2024", $BTIM: "10:00:00", $ETIM: "10:01:00" } });
    expect(own.pairing.kind === "own" && own.pairing.sample.name).toBe("Tube_001");
    const other = pairDivaTube(tubes, { name: "Specimen_001_Tube_001.fcs", keywords: { $DATE: "02-FEB-2024", $BTIM: "15:30:00", $ETIM: "15:31:00" } });
    expect(other.pairing.kind).toBe("contradicted");
  });

  it("finds a renamed file by its $FIL, or by the one tube whose times are its own", () => {
    const byFil = pairDivaTube(tubes, { name: "D1.fcs", keywords: { $FIL: "Specimen_001_Tube_001.fcs", $BTIM: "10:00:00" } });
    expect(byFil.pairing.kind === "own" && byFil.pairing.sample.name).toBe("Tube_001");
    const byTimes = pairDivaTube(tubes, { name: "D1.fcs", keywords: { $DATE: "01-JAN-2024", $BTIM: "10:00:00", $ETIM: "10:01:00" } });
    expect(byTimes.byTimes).toBe(true);
    expect(byTimes.pairing.kind === "own" && byTimes.pairing.sample.name).toBe("Tube_001");
    expect(pairDivaTube(tubes, { name: "D1.fcs", keywords: { $BTIM: "23:00:00" } }).pairing.kind).toBe("none");
  });

  it("takes a worksheet tree's compensation from the tube the file IS, by position", () => {
    // A tube index, not a name: the name can be another experiment's tube.
    expect(() => divaToGatingML(xml, 1, 0)).not.toThrow();
  });
});

// ── The real S6 pair: the calibration answer key ────────────────────────────────────────────
//
// The FlowJo workspace was created FROM this Diva experiment, so FlowJo's Diva importer has
// already converted exactly these gates to raw coordinates. That makes the pair an answer key
// for the biexponential bin conversion — and Diva's own num_events, evaluated against the very
// FCS the counts were recorded on, is the end-to-end check that does not depend on FlowJo at
// all.
describe.runIf(hasReal)("Diva import, real S6 experiment", () => {
  it("converts all 18 gates and reproduces Diva's own counts", { timeout: 120000 }, () => {
    const conv = divaToGatingML(readFileSync(DIVA, "utf-8"), 0, "Specimen_001_B cell presort.fcs");
    // The only expected warnings are the two crossed-name remaps (FSC-H and SSC-H are declared
    // widths and map to the FCS -W columns); anything else would be a silent-skip regression.
    expect(conv.warnings.length).toBe(2);
    for (const w of conv.warnings) expect(w).toMatch(/declares it as a width/);
    expect(Object.keys(conv.divaCounts).length).toBe(19); // 18 gates + All Events

    const b = readFileSync(FCS);
    const sample = new Sample(parseFcs(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)));
    // Diva recorded these counts on this tube: the root count must match the file exactly, or
    // every comparison below would be against the wrong tube.
    expect(conv.divaCounts["All Events"]).toBe(sample.fcs.nEvents);

    // The gates were drawn on COMPENSATED parameters; apply the matrix the conversion carries.
    expect(conv.spillover).not.toBeNull();
    sample.installExternalSpillover(conv.spillover!.matrix, conv.spillover!.name, { replaceEmbedded: true });
    sample.setCompensation(true);

    const res = importGatingML(
      conv.gatingMl, sample.channelNames(),
      Object.fromEntries(sample.channels.map((c) => [c.pnn, c.key])), "flow");
    expect(res.n_gates_imported).toBe(18);
    // The gates say so themselves, so the app's import compensates them as done by hand above.
    expect(res.compensation_refs).toEqual(["FCS"]);
    const strat = applyGatingStrategy(
      res.gates, res.populations, res.root_population_id, sample.gateAssayData());

    // Diva evaluates on its own display raster, so exact agreement is not expected — the same
    // reason FlowJo's counts differ from GateLab's on this strategy. The telling cross-check:
    // this conversion agrees with FlowJo's INDEPENDENT conversion of the same gates to within a
    // few events per population (IgD- 5,818 vs FlowJo's 5,817; CD11c+CD27- both 476), and both
    // differ from Diva's own counter by the same small margins. The bounds below are what a
    // wrong axis conversion cannot satisfy — the crossed -H/-W names failed them at 90-100%,
    // and the pre-logicle biexponential model failed them at 29%.
    const counts: Record<string, number> = {};
    for (const pop of Object.values(strat.populations)) {
      counts[pop.name] = pop.event_count ?? -1;
    }
    let worst = 0;
    let worstName = "";
    const report: string[] = [];
    for (const [name, divaN] of Object.entries(conv.divaCounts)) {
      if (name === "All Events") continue;
      const ours = counts[name];
      const rel = Math.abs(ours - divaN) / Math.max(divaN, 1);
      report.push(`  ${name.padEnd(16)} diva ${String(divaN).padStart(6)}  ours ${String(ours).padStart(6)}  rel ${(100 * rel).toFixed(2)}%`);
      if (rel > worst) { worst = rel; worstName = `${name}: diva ${divaN} vs ours ${ours}`; }
    }
    console.log(report.join("\n"));
    for (const [name, divaN] of Object.entries(conv.divaCounts)) {
      if (name === "All Events") continue;
      const ours = counts[name];
      expect(ours, `population "${name}" imported`).toBeGreaterThanOrEqual(0);
      const rel = Math.abs(ours - divaN) / Math.max(divaN, 1);
      const abs = Math.abs(ours - divaN);
      // Measured on this pair: worst 3.3% relative for populations of 100+, and 5 events on a
      // 42-event population. 4%-or-8-events holds both with headroom while staying far below
      // any real conversion error.
      expect(rel <= 0.04 || abs <= 8, `"${name}": diva ${divaN}, ours ${ours}`).toBe(true);
      // The upper tree, where boundary events are a vanishing fraction, must be tight.
      if (divaN >= 5000) expect(rel, `"${name}" (large)`).toBeLessThanOrEqual(0.02);
    }
    // Record the achieved agreement so a regression is visible as a number, not a vibe.
    console.log(`worst relative count difference vs Diva: ${(100 * worst).toFixed(3)}% (${worstName})`);
  });

  it("inverting the stored compensation reproduces the hand-adjusted DivaCompMtx", () => {
    const conv = divaToGatingML(readFileSync(DIVA, "utf-8"), 0, "Specimen_001_B cell presort.fcs");
    const sp = conv.spillover!;
    const i = (ch: string) => sp.matrix.channels.indexOf(ch);
    // Reference values from the FlowJo workspace's sample-level DivaCompMtx_19319.fcs — the
    // matrix FlowJo gated with, hand-adjusted after acquisition. If inversion is right, the
    // Diva XML reproduces it, closing the provenance loop: the XML is where the matrix
    // originates.
    expect(sp.matrix.matrix[i("PE-Cy7-A")][i("APC-Cy7-A")]).toBeCloseTo(0.069, 4);
    expect(sp.matrix.matrix[i("APC-A")][i("APC-Cy7-A")]).toBeCloseTo(0.5132114846, 6);
    expect(sp.matrix.matrix[i("BV711-A")][i("BV786-A")]).toBeCloseTo(0.51, 4);
    for (let d = 0; d < sp.matrix.channels.length; d++) {
      expect(sp.matrix.matrix[d][d]).toBeCloseTo(1, 3);
    }
  });
});
