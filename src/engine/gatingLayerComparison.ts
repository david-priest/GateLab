// gatingLayerComparison.ts — a file's gating evaluated on its Original values and on its
// compensation profile's values, without changing which of the two the file is on.
//
// A file compensated with a Compensation-tab profile is gated on that profile's values. Gating-ML
// can state no compensation but a linear matrix, and for a CyTOF NNLS profile not even that, so a
// Gating-ML file of such gates is exact only for GateLab's compensated-assay FCS export; applied to
// the original FCS, its gates fall on other values. The export dialog says how many of this file's
// events that moves: this module counts them. Each layer is evaluated as Sample evaluates its
// active one (Sample.gatingDataFor), from the same columns and the same transforms.

import type { GateAssayData, AssayData } from "./gates";
import { applyGatingStrategy } from "./populations";
import type { Gate, PopulationMap } from "./models";
import type { NumericColumn } from "./fcs";
import { pinnedInDouble, transformFromSpec, type AssayLayer, type ProfileCompensatedLayerMetadata, type Sample } from "./sample";

/**
 * Columns for every gate on one linear layer of a sample, as Sample.gateAssayData gives them for
 * its active layer: a raw-space gate reads the layer's linear values; a display-space gate reads
 * them through its own recorded transform, or, with none recorded, through the current display
 * transform (CyTOF) or as linear values (flow), as Sample.gatingData does.
 */
export function layerGateAssayData(sample: Sample, layer: AssayLayer): GateAssayData {
  const n = sample.fcs.nEvents;
  const linear = (idx: number): NumericColumn =>
    layer === "compensated" ? sample.compensatedColumnData(idx) : sample.originalColumnData(idx);
  const cache = new Map<string, NumericColumn>();
  const through = (key: string, idx: number, forward: (v: number) => number, double: boolean): NumericColumn => {
    const hit = cache.get(key);
    if (hit) return hit;
    const raw = linear(idx);
    const out = double ? new Float64Array(raw.length) : new Float32Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = forward(raw[i]);
    cache.set(key, out);
    return out;
  };
  const displayed = (channel: string, idx: number): NumericColumn => {
    if (sample.gatingSpace === "raw") return linear(idx);
    // Copied to float32 even where the transform is the identity, as Sample.displayColumn does.
    return through(`${idx}|display`, idx, transformFromSpec(sample.transformSpec(channel)).forward, false);
  };
  const raw: AssayData = {
    n,
    column: (channel) => {
      const idx = sample.index(channel);
      return idx === undefined ? undefined : linear(idx);
    },
  };
  return {
    n,
    forGate: (gate: Gate): AssayData => {
      if (sample.gateSpace(gate) === "raw") return raw;
      const specs = gate.transforms;
      return {
        n,
        column: (channel) => {
          const idx = sample.index(channel);
          if (idx === undefined) return undefined;
          const spec = specs?.[channel];
          if (!spec) return displayed(channel, idx);
          // In the precision Sample.pinnedColumn holds it in, identity included.
          return through(`${idx}|${JSON.stringify(spec)}`, idx, transformFromSpec(spec).forward, pinnedInDouble(spec));
        },
      };
    },
  };
}

export interface GatingLayerComparison {
  /** The layer the file is gated on now: its Original values, or the profile's. */
  gatedOn: "original" | "profile";
  /** The profile whose layer is installed on the file. */
  profile: ProfileCompensatedLayerMetadata;
  /** Events in the file. */
  events: number;
  /** Events whose membership of at least one population differs between the two layers. */
  changed: number;
  /** Each population whose count differs between the layers, in tree order, with both counts. */
  populations: { id: string; name: string; original: number; profile: number }[];
}

/**
 * The file's gating on its Original values and on its installed profile's values, or null when no
 * profile layer is ready on it (no profile, the file's own $SPILLOVER layer, or a layer gone stale).
 */
export function compareGatingLayers(
  sample: Sample,
  gates: Record<string, Gate>,
  populations: PopulationMap,
  rootPopulationId: string,
): GatingLayerComparison | null {
  const status = sample.compensatedLayerStatus();
  if (status.state !== "ready" || status.metadata.runtimeIdentity !== "profile") return null;
  if (!populations[rootPopulationId]) return null;
  // applyGatingStrategy writes each population's count into the map it is given.
  const copy = (): PopulationMap =>
    Object.fromEntries(Object.entries(populations).map(([id, p]) => [id, { ...p }]));
  const onOriginal = applyGatingStrategy(gates, copy(), rootPopulationId, layerGateAssayData(sample, "original"));
  const onProfile = applyGatingStrategy(gates, copy(), rootPopulationId, layerGateAssayData(sample, "compensated"));
  const n = sample.fcs.nEvents;
  const moved = new Uint8Array(n);
  const differing: GatingLayerComparison["populations"] = [];
  for (const id of treeOrder(populations, rootPopulationId)) {
    const a = onOriginal.masks[id];
    const b = onProfile.masks[id];
    if (!a || !b) continue;
    let ca = 0;
    let cb = 0;
    for (let i = 0; i < n; i++) {
      ca += a[i];
      cb += b[i];
      if (a[i] !== b[i]) moved[i] = 1;
    }
    if (ca !== cb) differing.push({ id, name: populations[id].name, original: ca, profile: cb });
  }
  let changed = 0;
  for (let i = 0; i < n; i++) changed += moved[i];
  return {
    gatedOn: sample.activeLayer === "compensated" ? "profile" : "original",
    profile: status.metadata,
    events: n,
    changed,
    populations: differing,
  };
}

/** Populations below the root, each after its parent, siblings in stored order. */
function treeOrder(populations: PopulationMap, rootId: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([rootId]);
  const visit = (id: string): void => {
    for (const child of populations[id]?.children ?? []) {
      if (seen.has(child) || !populations[child]) continue;
      seen.add(child);
      out.push(child);
      visit(child);
    }
  };
  visit(rootId);
  return out;
}
