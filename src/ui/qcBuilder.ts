// qcBuilder.ts — the Import hierarchy dialog's QC builder: the per-gate fit settings the user
// chooses, applied to the template; and the preview of what the QC chain will hold on the viewed
// file, counted with the engine's own gate evaluation on a read-only view of the file's events.
// Nothing here changes the workspace or the sample.

import {
  buildBarcodeGating,
  effectiveQcChain,
  resolveQcChannel,
  type BarcodeBuildOptions,
  type BarcodeChannelLike,
  type BarcodeScheme,
  type BarcodeTable,
  type QcFitReport,
} from "../engine/barcodeScheme";
import type { BarcodeTemplate, QcFitTails, QcGateTemplate } from "../engine/barcodeTemplate";
import type { AssayData, GateAssayData } from "../engine/gates";
import type { Gate, PolyRectGate } from "../engine/models";
import { applyGatingStrategy, computeGateMasks, gateMaskKey } from "../engine/populations";

/** One gate's choices in the QC builder; absent fields take the template's, then the dialog's. */
export interface QcGateSetting {
  fit?: boolean;
  coverage?: number;
  tails?: QcFitTails;
}

/** By gate name, as the template and the file's population lines name the gates. */
export type QcGateSettings = Record<string, QcGateSetting>;

/** A gate the template offers for fitting: it carries yFit, true or false (QcGateTemplate.yFit). */
export const isFittable = (g: QcGateTemplate): boolean => g.yFit !== undefined && !g.yFull;

/** A gate's fit as the dialog will build it: the user's choice, else the template's, else the dialog's share. */
export function effectiveSetting(g: QcGateTemplate, settings: QcGateSettings, coverage: number): { fit: boolean; coverage: number; tails: QcFitTails; ownCoverage: boolean } {
  const s = settings[g.name] ?? {};
  const own = s.coverage ?? g.yFitCoverage;
  return { fit: s.fit ?? g.yFit === true, coverage: own ?? coverage, tails: s.tails ?? g.yFitTails ?? "both", ownCoverage: own !== undefined };
}

/**
 * The template with the QC builder's choices written into its fittable gates: yFit,
 * yFitCoverage and yFitTails, which buildBarcodeGating reads. Gates the template does not offer
 * for fitting are left as they are. With no choices the template itself is returned.
 */
export function withQcSettings(template: BarcodeTemplate, settings: QcGateSettings): BarcodeTemplate {
  if (!Object.keys(settings).length) return template;
  return {
    ...template,
    qc: template.qc.map((pop) => ({
      ...pop,
      gates: pop.gates.map((g) => {
        const s = settings[g.name];
        if (!s || !isFittable(g)) return g;
        return {
          ...g,
          ...(s.fit !== undefined ? { yFit: s.fit } : {}),
          ...(s.coverage !== undefined ? { yFitCoverage: s.coverage } : {}),
          ...(s.tails !== undefined ? { yFitTails: s.tails } : {}),
        };
      }),
    })),
  };
}

/**
 * The template as "Save QC settings in template…" writes it: every fittable gate with its fit
 * (true or false), its share of events and its tails written out, so the file brings back the
 * same choices whatever the dialog's share is when it is loaded.
 */
export function templateWithQcSettings(template: BarcodeTemplate, settings: QcGateSettings, coverage: number): BarcodeTemplate {
  return {
    ...template,
    qc: template.qc.map((pop) => ({
      ...pop,
      gates: pop.gates.map((g) => {
        if (!isFittable(g)) return g;
        const e = effectiveSetting(g, settings, coverage);
        return { ...g, yFit: e.fit, yFitCoverage: e.coverage, yFitTails: e.tails };
      }),
    })),
  };
}

/** The table without the "# gate:" lines the user chose to fit instead ("Fit it instead"). */
export function withoutGateLines(table: BarcodeTable, names: readonly string[]): BarcodeTable {
  if (!names.length) return table;
  const off = new Set(names);
  return { ...table, gateDeclarations: table.gateDeclarations.filter((d) => !off.has(d.name)) };
}

/**
 * Raw min/max of each channel a full axis spans ("x full", the Time gates, or "y full"), as
 * Import measures them: for the gates the build creates, the file's own "# gate:" lines when it
 * has population lines, not only the template's chain.
 */
export function fullAxisRanges(
  scheme: Pick<BarcodeScheme, "gateDeclarations" | "populationDeclarations">,
  template: BarcodeTemplate,
  channels: BarcodeChannelLike[],
  column: (key: string) => ArrayLike<number> | undefined,
): Record<string, [number, number]> {
  const ranges: Record<string, [number, number]> = {};
  const fullAxes = effectiveQcChain(scheme, template).chain
    .flatMap((p) => p.gates)
    .flatMap((g) => [...(g.xFull ? [g.x] : []), ...(g.yFull ? [g.y] : [])]);
  for (const name of fullAxes) {
    const key = resolveQcChannel(name, channels);
    if (!key || ranges[key]) continue;
    const col = column(key);
    if (!col) continue;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < col.length; i++) {
      const v = col[i];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    if (Number.isFinite(lo) && Number.isFinite(hi)) ranges[key] = [lo, hi];
  }
  return ranges;
}

/** Above this many events the preview counts every k-th event of the parent (estimate). */
export const QC_PREVIEW_MAX_EVENTS = 200_000;

/**
 * The events the preview counts: the parent's events (all of the file's when `mask` is null),
 * every k-th one when there are more than `max`, k = ceil(count / max). Deterministic: the same
 * file and parent always give the same events. Null when every event is counted.
 */
export function previewEventIndex(n: number, mask: Uint8Array | null, max = QC_PREVIEW_MAX_EVENTS): Uint32Array | null {
  let count = n;
  if (mask) {
    count = 0;
    for (let i = 0; i < n; i++) if (mask[i]) count++;
  }
  const step = Math.max(1, Math.ceil(count / max));
  if (!mask && step === 1) return null;
  const out = new Uint32Array(Math.ceil(count / step));
  let seen = 0;
  let j = 0;
  for (let i = 0; i < n; i++) {
    if (mask && !mask[i]) continue;
    if (seen++ % step === 0) out[j++] = i;
  }
  return j === out.length ? out : out.slice(0, j);
}

/**
 * The file's gating data restricted to the events in `index`: each gate still reads its own
 * resolved columns (raw or transformed, as Sample.gateAssayData gives them), picked at those
 * events once per column and cached for later previews.
 */
export function gateDataAt(full: GateAssayData, index: Uint32Array | null, cache: WeakMap<object, Float64Array>): GateAssayData {
  if (!index) return full;
  const pick = (col: ArrayLike<number> | undefined): ArrayLike<number> | undefined => {
    if (!col) return undefined;
    let out = cache.get(col as object);
    if (!out) {
      out = new Float64Array(index.length);
      for (let j = 0; j < index.length; j++) out[j] = col[index[j]];
      cache.set(col as object, out);
    }
    return out;
  };
  return {
    n: index.length,
    forGate: (gate: Gate): AssayData => {
      const d = full.forGate(gate);
      return { n: index.length, column: (ch: string) => pick(d.column(ch)) };
    },
  };
}

/** Where a QC gate's thresholds come from, as the builder's tag says it. */
export type QcThresholdSource = "fit" | "template" | "line" | "reused";

export interface QcBuilderRow {
  population: string;
  name: string;
  x: string;
  y: string;
  gateId: string;
  source: QcThresholdSource;
  /** The template offers this gate for fitting (it has a fit checkbox). */
  fittable: boolean;
  fit: boolean;
  coverage: number;
  ownCoverage: boolean;
  tails: QcFitTails;
  /** Why a gate set to be fitted keeps the template's thresholds. */
  keptReason?: string;
  gateType: Gate["gate_type"];
  /** A band against Time: a rectangle whose x spans the file. */
  timeAxis: boolean;
  /** Raw y thresholds of a band against Time, as the gate will be created. */
  lo?: number;
  hi?: number;
  /** Share of the population's parent events inside this gate (passing its reference). */
  keepsAlone: number | null;
  /** Share of the parent's events this gate removes and no other gate of its population does. */
  removesOnly: number | null;
  /** A gate reused from the workspace or taken from a "# gate:" line where the template offers a fit. */
  replacesFit: boolean;
}

export interface QcBuilderPreview {
  rows: QcBuilderRow[];
  /** The QC populations, in chain order, with the events each keeps of the counted parent events. */
  populations: { name: string; parent?: string; kept: number }[];
  /** The counted events of the attach point. */
  counted: number;
  /** The events of the attach point on the file, every one. */
  total: number;
  /** Every event was counted (no every-k-th estimate). */
  exact: boolean;
  fit?: QcFitReport;
  skipped: string[];
}

/** A rectangle's y extent in raw values, from its own units (raw, or arcsinh at a cofactor). */
function rawYRange(gate: PolyRectGate, cofactor: number): [number, number] {
  const ys = gate.vertices.map((v) => v[1]);
  let lo = Math.min(...ys);
  let hi = Math.max(...ys);
  const spec = gate.space === "display" ? gate.transforms?.[gate.y_channel] : undefined;
  if (spec?.kind === "asinh") {
    const c = spec.cofactor ?? cofactor;
    [lo, hi] = [Math.sinh(lo) * c, Math.sinh(hi) * c];
  }
  return [lo, hi];
}

export interface QcBuilderInput {
  scheme: BarcodeScheme;
  /** The template with the builder's choices written in (withQcSettings). */
  template: BarcodeTemplate;
  /** The template as loaded, to tell which gates it offers for fitting. */
  baseTemplate: BarcodeTemplate;
  settings: QcGateSettings;
  coverage: number;
  cofactor: number;
  channels: BarcodeChannelLike[];
  ranges: Record<string, [number, number]>;
  existingGates: readonly Gate[];
  reuse: boolean;
  /** The values the thresholds are fitted to: the viewed file's, or every file's pooled. */
  fitColumn: (key: string) => ArrayLike<number> | undefined;
  fitSorted: (key: string) => Float64Array | undefined;
  /** The viewed file's gating data at the counted events (gateDataAt). */
  gateData: GateAssayData;
  /** The attach point's events on the file. */
  total: number;
  exact: boolean;
}

/**
 * What the QC chain will create and hold. The gates are built by buildBarcodeGating exactly as
 * Import builds them (the same thresholds, fitted to all of the file's events), and counted with
 * the engine's gate masks and gating on the counted events, which are the attach point's: the
 * chain's first population's parent.
 */
export function qcBuilderPreview(input: QcBuilderInput): QcBuilderPreview | null {
  const { scheme, template, baseTemplate } = input;
  // The QC chain alone: the sample table plays no part in it, and its problems are the Review tab's.
  const qcScheme: BarcodeScheme = { ...scheme, problems: [], samples: [], planes: [], channels: [] };
  const options: BarcodeBuildOptions = {
    qc: true,
    channels: input.channels,
    ranges: input.ranges,
    existingGates: input.existingGates,
    reuse: input.reuse,
    qcFit: { coverage: input.coverage, column: input.fitColumn, sorted: input.fitSorted },
  };
  let result;
  try {
    result = buildBarcodeGating(qcScheme, template, input.cofactor, options);
  } catch {
    return null;
  }
  const chain = effectiveQcChain(qcScheme, template).chain;
  const declared = new Set(scheme.gateDeclarations.map((d) => d.name));
  const fileChain = scheme.populationDeclarations.length > 0;
  const offered = new Map<string, QcGateTemplate>();
  for (const pop of baseTemplate.qc) for (const g of pop.gates) if (!offered.has(g.name) && isFittable(g)) offered.set(g.name, g);
  const existing = new Map(input.existingGates.map((g) => [g.gate_id, g]));
  const reused = new Set(result.reusedGateIds);

  // Every gate the chain references, created or reused, counted once over the counted events.
  const gates: Record<string, Gate> = { ...result.gates };
  for (const id of result.reusedGateIds) {
    const g = existing.get(id);
    if (g) gates[id] = g;
  }
  const masks = computeGateMasks(gates, input.gateData);
  const pops = result.populations;
  const { masks: popMasks } = applyGatingStrategy(gates, pops, result.root_population_id, input.gateData, masks);
  const count = (m: Uint8Array | undefined): number => {
    let s = 0;
    if (m) for (let i = 0; i < m.length; i++) s += m[i];
    return s;
  };

  const rows: QcBuilderRow[] = [];
  const populations: QcBuilderPreview["populations"] = [];
  for (const placed of result.qc.populations) {
    const pop = Object.values(pops).find((p) => p.name === placed.name && p.population_id !== result.root_population_id);
    if (!pop) continue;
    const parentMask = popMasks[pop.parent_id ?? result.root_population_id];
    const parentCount = count(parentMask);
    populations.push({ name: placed.name, ...(placed.parent ? { parent: placed.parent } : {}), kept: count(popMasks[pop.population_id]) });
    const entry = chain.find((c) => c.name === placed.name);
    const refs = pop.gate_refs.map((r) => ({ ref: r, mask: masks[gateMaskKey(r.gate_id)] }));
    pop.gate_refs.forEach((ref, ri) => {
      const gate = gates[ref.gate_id];
      if (!gate) return;
      const t = entry?.gates.find((g) => g.name === gate.name);
      const fromLine = !!t && fileChain && declared.has(gate.name);
      const isReused = reused.has(ref.gate_id);
      const base = offered.get(gate.name);
      const fittable = !!t && !fromLine && !isReused && isFittable(t);
      const e = t ? effectiveSetting(base ?? t, input.settings, input.coverage) : { fit: false, coverage: input.coverage, tails: "both" as QcFitTails, ownCoverage: false };
      const fitted = result.qcFit?.fitted.find((f) => f.name === gate.name);
      const kept = result.qcFit?.kept.find((k) => k.name === gate.name);
      const source: QcThresholdSource = isReused ? "reused" : fromLine ? "line" : fittable && e.fit && fitted ? "fit" : "template";
      const timeAxis = gate.gate_type === "rectangle" && !!t?.xFull;
      const [lo, hi] = timeAxis ? rawYRange(gate as PolyRectGate, input.cofactor) : [undefined, undefined];
      let inside = 0;
      let onlyHere = 0;
      if (parentMask && refs[ri].mask) {
        const own = refs[ri];
        for (let i = 0; i < parentMask.length; i++) {
          if (!parentMask[i]) continue;
          const bit = own.ref.include ? own.mask![i] : own.mask![i] ? 0 : 1;
          if (bit) { inside++; continue; }
          let others = true;
          for (let r = 0; r < refs.length && others; r++) {
            if (r === ri || !refs[r].mask) continue;
            const b = refs[r].ref.include ? refs[r].mask![i] : refs[r].mask![i] ? 0 : 1;
            if (!b) others = false;
          }
          if (others) onlyHere++;
        }
      }
      rows.push({
        population: placed.name,
        name: gate.name,
        x: gate.x_channel,
        y: gate.y_channel,
        gateId: ref.gate_id,
        source,
        fittable,
        fit: e.fit,
        coverage: e.coverage,
        ownCoverage: e.ownCoverage,
        tails: e.tails,
        ...(fittable && e.fit && kept ? { keptReason: kept.reason } : {}),
        gateType: gate.gate_type,
        timeAxis,
        ...(lo !== undefined ? { lo, hi } : {}),
        keepsAlone: parentCount > 0 ? inside / parentCount : null,
        removesOnly: parentCount > 0 && refs.length > 1 ? onlyHere / parentCount : null,
        replacesFit: (isReused || fromLine) && !!base,
      });
    });
  }
  return {
    rows,
    populations,
    counted: input.gateData.n,
    total: input.total,
    exact: input.exact,
    ...(result.qcFit ? { fit: result.qcFit } : {}),
    skipped: result.qc.skipped,
  };
}

/** Values the sparkline draws: every k-th event of the file, at most `max`, deterministic. */
export function strideSample(values: ArrayLike<number>, max: number): Float64Array {
  const step = Math.max(1, Math.ceil(values.length / max));
  const out = new Float64Array(Math.ceil(values.length / step));
  for (let i = 0, j = 0; i < values.length; i += step) out[j++] = values[i];
  return out;
}
