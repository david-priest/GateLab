// Synthetic mass cytometry files and a tree of legacy CyTOF gates (no space, no transforms), for
// the tests of gating/cytofGateTransforms.ts and the paths that call it. Synthetic events only:
// donors D1/D2/D3, groups treated/control.

import type { FcsFile } from "../engine/fcs";
import { writeFcs } from "../engine/fcsExport";
import { fileHierarchyId, type StoredHierarchy } from "../engine/hierarchies";
import type { Gate, Population, PopulationMap } from "../engine/models";
import { Sample } from "../engine/sample";
import type { PersistedCompensatedLayerBinding } from "../engine/workspaceCompensation";
import { treePopulations, type GatingTree } from "../headless/headless";
import { recomputeOwnTreeGating, type Action, type CoreState } from "../store";

export type LoadWorkspaceAction = Extract<Action, { type: "loadWorkspace" }>;

export const CYTOF_CHANNELS = ["Time", "Event_length", "Nd142Di", "Nd144Di", "Sm147Di"] as const;
// No $PnS, so each channel's key is its $PnN, which the gates name.
const MARKERS: Record<string, string> = {};

/** A deterministic stream in [0, 1). */
function stream(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

/** The columns of one donor's run: Time and Event_length raw, the metals spread over 0 to 5000 counts. */
export function cytofColumns(donor: number, n = 900): Float32Array[] {
  const r = stream(1000 + donor * 7919);
  const metal = () => {
    // Log-uniform with a share of near-zero and slightly negative values, as a mass cytometer gives.
    const u = r();
    return u < 0.1 ? (r() - 0.5) * 2 : Math.exp(r() * Math.log(5000));
  };
  return [
    Float32Array.from({ length: n }, (_, i) => Math.round((i * 1000) / n) + r()),
    Float32Array.from({ length: n }, () => 10 + Math.floor(r() * 50)),
    Float32Array.from({ length: n }, metal),
    Float32Array.from({ length: n }, metal),
    Float32Array.from({ length: n }, metal),
  ];
}

export function cytofFcsFile(donor: number, n = 900): FcsFile {
  const columns = cytofColumns(donor, n);
  return {
    version: "FCS3.1",
    nEvents: n,
    instrument: "cytof",
    keywords: { $TOT: String(n), $FIL: `D${donor}.fcs` },
    channels: CYTOF_CHANNELS.map((name, index) => ({ index, name, marker: MARKERS[name] ?? null, bits: 32, range: 10_000 })),
    columns,
    spillover: null,
  };
}

export function cytofFcsBytes(donor: number, n = 900): Uint8Array {
  return writeFcs(cytofColumns(donor, n), CYTOF_CHANNELS.map((name) => ({ name, desc: MARKERS[name] ?? "" })), {
    keywords: [["$FIL", `D${donor}.fcs`]],
  });
}

/**
 * The compensated layer of a mass cytometry file at `cofactor`, each metal scaled, as a profile's
 * NNLS result would be installed (bound to the cofactor it was solved at).
 */
export function installCytofLayer(sample: Sample, cofactor: number, active: boolean): void {
  const metals = sample.channels.filter((c) => /Di$/.test(c.pnn));
  const metadata: PersistedCompensatedLayerBinding = {
    profileId: "profile-D",
    profileHash: `sha256:${"a".repeat(64)}`,
    matrixHash: `sha256:${"b".repeat(64)}`,
    kind: "cytof-spillover",
    method: "nnls",
    includedPnns: metals.map((c) => c.pnn),
    channelBindings: metals.map((c, index) => ({
      pnn: c.pnn, fcsColumnIndex: c.columnIndex, matrixSourceIndex: index, matrixReceiverIndex: index, included: true,
    })),
    transformBinding: { kind: "cytof-asinh", cofactor },
  };
  sample.installCompensatedLayer({
    metadata,
    columns: metals.map((c, index) => ({
      pnn: c.pnn,
      fcsColumnIndex: c.columnIndex,
      values: Float32Array.from(sample.originalColumnData(sample.index(c.key)!), (v) => v * (0.8 + 0.05 * index)),
    })),
  }, { activeLayer: active ? "compensated" : "original" });
}

/** A loaded mass cytometry file at `cofactor`. */
export function cytofSample(donor: number, cofactor: number, n = 900): Sample {
  const sample = new Sample(cytofFcsFile(donor, n));
  sample.setInstrumentMode("cytof");
  sample.setCytofCofactor(cofactor);
  return sample;
}

function pop(id: string, name: string, parent: string | null, refs: Population["gate_refs"], children: string[] = []): Population {
  return { population_id: id, name, gate_refs: refs, gate_logic: "and", parent_id: parent, children, event_count: null, percent_of_parent: null };
}

/**
 * A tree of legacy CyTOF gates, every kind, in display units at cofactor 5: a raw-only rectangle
 * (Time × Event_length), a polygon, an ellipse, a quadrant, and a rectangle with one raw and one
 * mass axis. `prefix` keeps ids apart between trees.
 */
export function legacyTree(prefix = ""): { gates: Record<string, Gate>; gate_order: string[]; populations: PopulationMap; root_population_id: string } {
  const id = (s: string) => `${prefix}${s}`;
  const gates: Record<string, Gate> = {
    [id("g-cells")]: { gate_id: id("g-cells"), name: "Cells", gate_type: "rectangle", x_channel: "Time", y_channel: "Event_length", vertices: [[100, 15], [900, 55]], color: "#111111", label_offset: null },
    [id("g-live")]: { gate_id: id("g-live"), name: "Live", gate_type: "polygon", x_channel: "Nd142Di", y_channel: "Nd144Di", vertices: [[1, 1], [6, 1.5], [6.5, 6], [1.5, 5.5]], color: "#222222", label_offset: null },
    [id("g-blob")]: { gate_id: id("g-blob"), name: "Blob", gate_type: "ellipse", x_channel: "Sm147Di", y_channel: "Nd142Di", mean: [3.5, 3.5], covariance: [[1.2, 0.3], [0.3, 0.9]], distance_square: 1, color: "#333333", label_offset: null },
    [id("g-quad")]: { gate_id: id("g-quad"), name: "Quad", gate_type: "quadrant", x_channel: "Nd144Di", y_channel: "Sm147Di", center: [3, 3], color: "#444444", label_offset: null },
    [id("g-mixed")]: { gate_id: id("g-mixed"), name: "Mixed", gate_type: "rectangle", x_channel: "Time", y_channel: "Sm147Di", vertices: [[200, 2], [800, 6]], color: "#555555", label_offset: null },
  };
  const populations: PopulationMap = {
    [id("root")]: { ...pop(id("root"), "All Events", null, [], [id("cells")]), percent_of_parent: 100 },
    [id("cells")]: pop(id("cells"), "Cells", id("root"), [{ gate_id: id("g-cells"), include: true }], [id("live"), id("mixed")]),
    [id("live")]: pop(id("live"), "Live", id("cells"), [{ gate_id: id("g-live"), include: true }], [id("blob"), id("q1"), id("q2"), id("q3"), id("q4")]),
    [id("blob")]: pop(id("blob"), "Blob", id("live"), [{ gate_id: id("g-blob"), include: true }]),
    [id("q1")]: pop(id("q1"), "Q1", id("live"), [{ gate_id: id("g-quad"), include: true, quadrant: 1 }]),
    [id("q2")]: pop(id("q2"), "Q2", id("live"), [{ gate_id: id("g-quad"), include: true, quadrant: 2 }]),
    [id("q3")]: pop(id("q3"), "Q3", id("live"), [{ gate_id: id("g-quad"), include: true, quadrant: 3 }]),
    [id("q4")]: pop(id("q4"), "Q4", id("live"), [{ gate_id: id("g-quad"), include: true, quadrant: 4 }]),
    [id("mixed")]: pop(id("mixed"), "Mixed", id("cells"), [{ gate_id: id("g-mixed"), include: true }]),
  };
  return { gates, gate_order: Object.keys(gates), populations, root_population_id: id("root") };
}

/** A workspace load with one tree, "Main", every file on it. */
export function oneTreeLoad(): LoadWorkspaceAction {
  const t = legacyTree();
  return {
    type: "loadWorkspace",
    ...t,
    active_population_id: t.root_population_id,
    selected_gate_id: null,
    hierarchies: [{ id: "main", name: "Main" }],
    active_hierarchy_id: "main",
    stored_hierarchies: [],
    file_hierarchies: {},
    groups: [],
    file_groups: {},
  };
}

/** The tree a file is gated under in `state`, live or parked. */
export function fileTree(state: CoreState, fileId: string): GatingTree {
  const id = fileHierarchyId(state.file_hierarchies[fileId], state.hierarchies);
  if (id === state.active_hierarchy_id) {
    return { gates: state.gates, gate_order: state.gate_order, populations: state.populations, root_population_id: state.root_population_id! };
  }
  const h: StoredHierarchy = state.stored_hierarchies[id];
  return { gates: h.gates, gate_order: h.gate_order, populations: h.populations, root_population_id: h.root_population_id! };
}

/** Each population's membership on `sample` under `tree`, by its path of names. */
export function masksByPath(sample: Sample, tree: GatingTree): Map<string, Uint8Array> {
  const masks = recomputeOwnTreeGating(sample, tree).masks;
  return new Map(treePopulations(tree).map((p) => [p.path.join(" > "), masks[p.id]]));
}

/** Event indices where two masks differ (none for identical memberships). */
export function differingEvents(a: Uint8Array | undefined, b: Uint8Array | undefined): number[] {
  if (!a || !b) throw new Error("a population has no mask");
  if (a.length !== b.length) throw new Error("masks of different lengths");
  const out: number[] = [];
  for (let i = 0; i < a.length; i++) if (!!a[i] !== !!b[i]) out.push(i);
  return out;
}

/** The number of events in a mask. */
export function countOf(mask: Uint8Array | undefined): number {
  let n = 0;
  if (mask) for (let i = 0; i < mask.length; i++) n += mask[i] ? 1 : 0;
  return n;
}
