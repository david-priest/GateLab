import { useEffect, useRef, useState } from "react";
import { REFINE_RANGES, REFINE_STEPS, type RefineKeptReason, type RefinedGate, type RefinedPlane, type RefineSettings, type RefineStep } from "../refine/refineGates";
import type { RefineTreeResult } from "../refine/refineTree";
import { linearTicks } from "../engine/cellValuesModel";
import { useGateColour, useGateSwatch } from "../plots/gateInk";
import { ApplyToTreeChoice, newTreeNameRefusal, type ApplyToTree } from "./ApplyToTreeChoice";
import { useI18n } from "./i18n";
import { ModalEscape } from "./useModalEscape";
import type { RefineProgress } from "../refine/refineGates";

export interface RefineGatesPlane {
  /** The plane's two channels, the first along the bottom of its preview, and as the plots label them. */
  x: string;
  y: string;
  xLabel: string;
  yLabel: string;
  gates: { id: string; name: string; color: string }[];
  /** The plane's gates no sample uses: listed and drawn, never refined. */
  unused?: { id: string; name: string; color: string }[];
}

/** The barcode gates the children of one population (the samples of a scheme) use, on the file shown. */
export interface RefineGatesGroup {
  parentId: string;
  parentName: string;
  planes: RefineGatesPlane[];
}

/** A run of Refine gates, as the dialog's status bar shows it. */
export interface RefineRunView {
  status: "idle" | "preparing" | "running" | "failed";
  progress?: RefineProgress | null;
  /** Why a run failed. */
  message?: string;
}

export interface RefineGatesModalProps {
  /** The files whose events the gates are refined on, pooled: the viewed file first, then the others that follow the tree. */
  fileNames: string[];
  /** Empty when the tree holds no barcode gate that can be refined. */
  groups: RefineGatesGroup[];
  /** Ticked gates, as `gateKey(parentId, gateId)`. */
  checked: ReadonlySet<string>;
  settings: RefineSettings;
  /** The proposal at the current ticks and settings; null while it is worked out, or until Start works it out. */
  result: RefineTreeResult | null;
  /** Where Start's run stands; with onStart, ticks and settings work nothing out until Start. */
  run?: RefineRunView;
  onStart?: () => void;
  /** Cancels the run in progress. */
  onStopRun?: () => void;
  /**
   * The ticks of a channel over a range of its display scale, as the Gating tab's plot ticks it on
   * the viewed file: major ticks with their labels, and minor ticks. Plain round numbers when absent.
   */
  axisTicks?: (channel: string, range: [number, number]) => RefineAxisTicks | null;
  /** Where Apply moves the gates: in the current tree, or in a new tree, a copy of it named `newTreeName`. */
  applyTo: RefineApplyTo;
  newTreeName: string;
  /** The names of the workspace's trees: a new tree takes none of them. */
  treeNames: readonly string[];
  onToggle: (parentId: string, gateIds: string[], on: boolean) => void;
  onSettingsChange: (settings: RefineSettings) => void;
  /** Saves the diagnostics as CSV: the before and after tables and the separation histograms. */
  onExportDiagnostics?: () => void;
  onApplyToChange: (applyTo: RefineApplyTo) => void;
  onNewTreeNameChange: (name: string) => void;
  onApply: () => void;
  onCancel: () => void;
}

export type RefineApplyTo = ApplyToTree;

export const gateKey = (parentId: string, gateId: string) => `${parentId}\u0000${gateId}`;

export interface RefineAxisTicks {
  major: { at: number; label: string }[];
  minor: number[];
}

/** The plot area of a preview, and the room around it for the axes: tick labels and a title left and below. */
const PLOT = 210;
const ROOM = { left: 50, right: 8, top: 8, bottom: 40 };
const PREVIEW_WIDTH = ROOM.left + PLOT + ROOM.right, PREVIEW_HEIGHT = ROOM.top + PLOT + ROOM.bottom;
/** As the Gating tab's plot draws its axes: frame, tick lengths, and its fonts scaled to a small plot. */
const AXIS = { frame: "#555", major: 6, minor: 3, tickFont: 11, titleFont: 12, family: "Helvetica, Arial, sans-serif" };

/** Round ticks in the scale's own units, where the channel has none of its own (a mass cytometry channel on its arcsinh scale). */
function plainTicks([lo, hi]: [number, number]): RefineAxisTicks {
  const values = linearTicks(lo, hi, 6);
  const decimals = Math.max(0, ...values.map((v) => (String(v).split(".")[1] ?? "").length));
  return { major: values.map((at) => ({ at, label: at.toLocaleString("en-US", { maximumFractionDigits: Math.min(4, decimals) }) })), minor: [] };
}

/**
 * The major ticks whose labels are drawn: each needs `room(label)` pixels either side of its
 * place, and a label that would run into one already kept is left out. Zero is placed first.
 */
export function spacedTickLabels(major: RefineAxisTicks["major"], place: (at: number) => number, room: (label: string) => number): Set<number> {
  const kept: { at: number; from: number; to: number }[] = [];
  const order = major.map((_, i) => i).sort((a, b) => Number(major[b].label === "0") - Number(major[a].label === "0") || a - b);
  for (const i of order) {
    const centre = place(major[i].at), half = room(major[i].label);
    if (kept.every((k) => centre + half <= k.from || centre - half >= k.to)) kept.push({ at: i, from: centre - half, to: centre + half });
  }
  return new Set(kept.map((k) => k.at));
}
/** The steps shown one after another: how long each takes, and the share of that spent moving the outlines. */
const STEP_MS = 900;
const STEP_MOVING = 0.6;

/** Where the replay of the steps stands: before the first step (-1) or at a step of `REFINE_STEPS`, and how far into it (0 to 1). */
export interface RefineReplay {
  step: RefineStep | null;
  part: number;
}

/** A gate's outline at a point of the replay: as the step before left it, and what this step makes of it. */
function outlineDuring(row: RefinedGate, replay: RefineReplay): { from: [number, number][]; to: [number, number][] } {
  if (replay.step === null) return { from: row.outline.before, to: row.outline.before };
  const at = REFINE_STEPS.indexOf(replay.step);
  let from = row.outline.before, to = row.outline.before;
  for (const s of row.steps) {
    const k = REFINE_STEPS.indexOf(s.step);
    if (k < at) { from = s.outline; to = s.outline; }
    else if (k === at) to = s.outline;
  }
  return { from, to };
}

/**
 * A plane drawn the other way round, its first channel up the side: the image's rows and columns
 * swapped, and every outline's coordinates. The search keeps the plane as the scheme reads it;
 * the dialog draws it as the Gating tab draws the gates.
 */
export function transposedPlane(plane: RefinedPlane): RefinedPlane {
  const image = plane.image;
  if (!image) return { ...plane, x: plane.y, y: plane.x };
  const counts = new Float32Array(image.nx * image.ny);
  for (let r = 0; r < image.ny; r++) for (let c = 0; c < image.nx; c++) counts[c * image.ny + r] = image.counts[r * image.nx + c];
  return { ...plane, x: plane.y, y: plane.x, image: { x0: image.y0, y0: image.x0, cellX: image.cellY, cellY: image.cellX, nx: image.ny, ny: image.nx, counts } };
}

export function transposedRow(row: RefinedGate): RefinedGate {
  const swap = (outline: [number, number][]) => outline.map(([x, y]) => [y, x] as [number, number]);
  return {
    ...row,
    shift: [row.shift[1], row.shift[0]],
    outline: { before: swap(row.outline.before), after: swap(row.outline.after) },
    steps: row.steps.map((s) => ({ step: s.step, outline: swap(s.outline) })),
  };
}

/**
 * The plane's events as a grey image with each gate's outline: dashed as it is, solid as
 * proposed. Every event of the parent population is drawn. The view takes in the events and the
 * outlines, an outline reaching no further than a quarter of the events' extent beyond them.
 */
function PlanePreview({ plane, rows, colors, label, caption, replay, titles, axisTicks }: {
  plane: RefinedPlane;
  rows: RefinedGate[];
  colors: Record<string, string>;
  label: string;
  /** What is said under the plot; `label` names the plot for a reader that cannot see it. */
  caption: string;
  replay: RefineReplay | null;
  titles: [string, string];
  axisTicks?: RefineGatesModalProps["axisTicks"];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const node = canvas.current;
    const image = plane.image;
    const ctx = node?.getContext("2d");
    if (!node || !ctx || !image) return;
    const scale = window.devicePixelRatio || 1;
    node.width = PREVIEW_WIDTH * scale;
    node.height = PREVIEW_HEIGHT * scale;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, PREVIEW_WIDTH, PREVIEW_HEIGHT);
    const width = image.nx * image.cellX, height = image.ny * image.cellY;
    let x0 = image.x0, x1 = image.x0 + width, y0 = image.y0, y1 = image.y0 + height;
    const xLo = x0 - width / 4, xHi = x1 + width / 4, yLo = y0 - height / 4, yHi = y1 + height / 4;
    for (const row of rows) for (const outline of [row.outline.before, row.outline.after]) for (const [x, y] of outline) {
      x0 = Math.min(x0, Math.max(x, xLo)); x1 = Math.max(x1, Math.min(x, xHi));
      y0 = Math.min(y0, Math.max(y, yLo)); y1 = Math.max(y1, Math.min(y, yHi));
    }
    const padX = (x1 - x0) * 0.03, padY = (y1 - y0) * 0.03;
    x0 -= padX; x1 += padX; y0 -= padY; y1 += padY;
    const px = (v: number) => ROOM.left + ((v - x0) / (x1 - x0)) * PLOT;
    const py = (v: number) => ROOM.top + PLOT - ((v - y0) / (y1 - y0)) * PLOT;
    // The events and the outlines stay inside the frame.
    ctx.save();
    ctx.beginPath();
    ctx.rect(ROOM.left, ROOM.top, PLOT, PLOT);
    ctx.clip();
    let most = 0;
    for (let i = 0; i < image.counts.length; i++) if (image.counts[i] > most) most = image.counts[i];
    const w = Math.max(1, px(image.x0 + image.cellX) - px(image.x0)), h = Math.max(1, py(image.y0) - py(image.y0 + image.cellY));
    const ink = getComputedStyle(node).color || "rgb(120,130,150)";
    ctx.fillStyle = ink;
    for (let r = 0; r < image.ny; r++) {
      for (let c = 0; c < image.nx; c++) {
        const count = image.counts[r * image.nx + c];
        if (!count) continue;
        ctx.globalAlpha = 0.25 + 0.75 * (Math.log1p(count) / Math.log1p(most));
        ctx.fillRect(px(image.x0 + c * image.cellX), py(image.y0 + (r + 1) * image.cellY), w, h);
      }
    }
    ctx.globalAlpha = 1;
    const trace = (outline: [number, number][]) => {
      ctx.beginPath();
      outline.forEach(([x, y], i) => (i ? ctx.lineTo(px(x), py(y)) : ctx.moveTo(px(x), py(y))));
      ctx.closePath();
      ctx.stroke();
    };
    for (const row of rows) {
      if (!row.outline.before.length) continue;
      ctx.strokeStyle = colors[row.gateId] ?? ink;
      if (row.status === "moved") {
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        trace(row.outline.before);
      }
      ctx.lineWidth = 1.6;
      ctx.setLineDash([]);
      if (!replay) { trace(row.outline.after); continue; }
      const { from, to } = outlineDuring(row, replay), part = replay.part;
      if (from === to || part >= 1) trace(to);
      // The same vertices before and after the step: each on its way. Otherwise one outline gives way to the other.
      else if (from.length === to.length) trace(from.map(([x, y], i) => [x + (to[i][0] - x) * part, y + (to[i][1] - y) * part]));
      else {
        ctx.globalAlpha = 1 - part;
        trace(from);
        ctx.globalAlpha = part;
        trace(to);
        ctx.globalAlpha = 1;
      }
    }
    ctx.restore();

    // The axes, as the Gating tab's plot draws them: a frame, ticks outside it, labels, and each channel's name.
    const text = getComputedStyle(node).getPropertyValue("--text").trim() || "#222";
    ctx.setLineDash([]);
    ctx.lineWidth = 1;
    ctx.strokeStyle = AXIS.frame;
    ctx.strokeRect(ROOM.left + 0.5, ROOM.top + 0.5, PLOT - 1, PLOT - 1);
    ctx.strokeStyle = text;
    ctx.fillStyle = text;
    ctx.font = `${AXIS.tickFont}px ${AXIS.family}`;
    const bottom = ROOM.top + PLOT, left = ROOM.left;
    const xTicks = axisTicks?.(plane.x, [x0, x1]) ?? plainTicks([x0, x1]), yTicks = axisTicks?.(plane.y, [y0, y1]) ?? plainTicks([y0, y1]);
    const line = (ax: number, ay: number, bx: number, by: number) => { ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke(); };
    const inX = (at: number) => at >= x0 && at <= x1, inY = (at: number) => at >= y0 && at <= y1;
    for (const at of xTicks.minor) if (inX(at)) line(Math.round(px(at)) + 0.5, bottom, Math.round(px(at)) + 0.5, bottom + AXIS.minor);
    for (const at of yTicks.minor) if (inY(at)) line(left - AXIS.minor, Math.round(py(at)) + 0.5, left, Math.round(py(at)) + 0.5);
    const xMajor = xTicks.major.filter((tick) => inX(tick.at)), yMajor = yTicks.major.filter((tick) => inY(tick.at));
    const xShown = spacedTickLabels(xMajor, px, (l) => ctx.measureText(l).width / 2 + 4);
    const yShown = spacedTickLabels(yMajor, py, () => AXIS.tickFont / 2 + 3);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    xMajor.forEach((tick, i) => {
      const at = Math.round(px(tick.at)) + 0.5;
      line(at, bottom, at, bottom + AXIS.major);
      if (xShown.has(i)) ctx.fillText(tick.label, at, bottom + AXIS.major + 2);
    });
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    yMajor.forEach((tick, i) => {
      const at = Math.round(py(tick.at)) + 0.5;
      line(left - AXIS.major, at, left, at);
      if (yShown.has(i)) ctx.fillText(tick.label, left - AXIS.major - 3, at);
    });
    ctx.font = `${AXIS.titleFont}px ${AXIS.family}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.fillText(titles[0], left + PLOT / 2, PREVIEW_HEIGHT - 4, PLOT + ROOM.right);
    ctx.save();
    ctx.translate(4, ROOM.top + PLOT / 2);
    ctx.rotate(-Math.PI / 2);
    ctx.textBaseline = "top";
    ctx.fillText(titles[1], 0, 0, PLOT + ROOM.top);
    ctx.restore();
  }, [plane, rows, colors, replay, titles[0], titles[1], axisTicks]);
  return (
    <figure className="gl-refine-plane">
      <canvas ref={canvas} style={{ width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT }} role="img" aria-label={label} />
      <figcaption>{caption}</figcaption>
    </figure>
  );
}

/**
 * The barcode gates refined on the viewed file: which gates under which population, what each
 * would hold, and the outlines before and after on each plane. Nothing changes until Apply, which
 * writes every proposed gate as one step; Cancel leaves the gates as they are.
 */
/** A row drawn as its trace's step `index` left it: that step's outline in place of the proposed one. */
export function rowAtStep(row: RefinedGate, index: number): RefinedGate {
  const point = row.trace?.[index];
  return point ? { ...row, outline: { before: row.outline.before, after: point.outline } } : row;
}

export function RefineGatesModal(props: RefineGatesModalProps) {
  const { fileNames, groups, checked, settings, result } = props;
  const { t } = useI18n();
  const fileName = fileNames[0] ?? "";
  const files = fileNames.length > 1 ? t("{first} and {last}", { first: fileNames.slice(0, -1).join(", "), last: fileNames[fileNames.length - 1] }) : fileName;
  // With "Coloured gates" off the list shows no swatch and the outlines take the one ink.
  const gateColour = useGateColour();
  const gateSwatch = useGateSwatch();
  const rowOf = new Map<string, RefinedGate>();
  for (const group of result?.groups ?? []) for (const row of group.gates) rowOf.set(gateKey(group.parentId, row.gateId), row);
  const resultOf = new Map((result?.groups ?? []).map((g) => [g.parentId, g]));
  const pct = (part: number, whole: number) => `${(whole > 0 ? (100 * part) / whole : 0).toFixed(1)}%`;
  const count = (n: number) => n.toLocaleString();
  const kept: Record<RefineKeptReason, string> = {
    "not-refinable": t("not a polygon or a rectangle"),
    "not-in-scheme": t("not a barcode gate"),
    "few-events": t("too few events of its own"),
    "one-mode": t("its channel shows one population"),
    "no-extent": t("no events to place it on"),
    "in-place": t("already in place"),
    unused: t("no sample uses it: left as it is, the other gates kept off it"),
  };
  const colors: Record<string, string> = {};
  for (const group of groups) for (const plane of group.planes) for (const g of [...plane.gates, ...(plane.unused ?? [])]) colors[g.id] = gateColour(g.color);
  const number = (key: keyof typeof REFINE_RANGES, label: string, title: string) => (
    <label className="gl-refine-setting" title={title}>
      <span>{label}</span>
      <input
        type="number"
        min={REFINE_RANGES[key].min}
        max={REFINE_RANGES[key].max}
        step={REFINE_RANGES[key].step}
        value={settings[key]}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v)) props.onSettingsChange({ ...settings, [key]: Math.min(REFINE_RANGES[key].max, Math.max(REFINE_RANGES[key].min, v)) });
        }}
      />
    </label>
  );
  const moving = result ? Object.keys(result.proposed).length : 0;
  // Start's run: the step and plane it is at, and how far through the planes.
  const running = props.run?.status === "preparing" || props.run?.status === "running";
  const at = props.run?.progress ?? null;
  const planeLabel = (plane: { x: string; y: string }) => {
    for (const group of groups) for (const p of group.planes) {
      if ((p.x === plane.x && p.y === plane.y) || (p.x === plane.y && p.y === plane.x)) return t("{y} by {x}", { x: p.xLabel, y: p.yLabel });
    }
    return t("{y} by {x}", { x: plane.x, y: plane.y });
  };
  const stepText: Record<RefineProgress["step"], string> = {
    assignment: t("giving each event to a sample"),
    placement: t("placing the gates"),
    vertices: t("moving the vertices"),
    honing: t("honing"),
    apart: t("pulling apart"),
    axes: t("setting the axis edges"),
  };
  const runText = props.run?.status === "preparing" || !at ? t("Taking the events of the population…")
    : !at.plane ? t("Step: {step}", { step: stepText[at.step] })
    : t("Plane {n} of {count}, {plane}: {step}", { n: at.planeIndex + 1, count: at.planes, plane: planeLabel(at.plane), step: stepText[at.step] });
  const stepOrder: RefineProgress["step"][] = ["placement", "vertices", "honing", "apart", "axes"];
  const runShare = !at || !at.plane ? 0 : Math.min(1, (at.planeIndex + (stepOrder.indexOf(at.step) + 1) / (stepOrder.length + 1)) / Math.max(1, at.planes));
  const newName = props.newTreeName.trim();
  // As Duplicate names a tree: not empty, and no other tree's name.
  const nameRefusal = newTreeNameRefusal(props.applyTo, props.newTreeName, props.treeNames, t);

  // The steps that changed a gate, replayed in the plots one after another.
  const steps = REFINE_STEPS.filter((step) => [...rowOf.values()].some((row) => row.steps.some((s) => s.step === step)));
  const [replay, setReplay] = useState<{ from: number; now: number } | null>(null);
  useEffect(() => setReplay(null), [result]);
  useEffect(() => {
    if (!replay) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      setReplay(now - replay.from >= (steps.length + 1) * STEP_MS ? null : { from: replay.from, now });
    }, 40);
    return () => clearTimeout(timer);
  });
  const stepAt = replay ? Math.min(steps.length, Math.floor((replay.now - replay.from) / STEP_MS)) - 1 : -1;
  const shownReplay: RefineReplay | null = replay
    ? { step: stepAt < 0 ? null : steps[stepAt], part: Math.min(1, (((replay.now - replay.from) % STEP_MS) / STEP_MS) / STEP_MOVING) }
    : null;
  const stepNames: Record<RefineStep, string> = {
    moved: t("moved onto their events"),
    edges: t("vertices refined"),
    honed: t("edges drawn in to their events"),
    apart: t("cut back from one another"),
    axes: t("edges along the axes set below zero"),
  };

  return (
    <div className="gl-modal-backdrop">
      <ModalEscape onClose={props.onCancel} />
      <div className="gl-modal gl-refine-modal" role="dialog" aria-modal="true" aria-label={t("Refine barcode gates")}>
        <div className="gl-modal-title">{t("Refine barcode gates")}</div>
        {groups.length === 0 ? (
          <>
            <div className="gl-modal-note">
              {t("This tree has no barcode gate to refine on {file}: refining moves the gates of a barcoding scheme, the gates whose populations are the samples of a barcode table import.", { file: fileName })}
            </div>
            <div className="gl-modal-actions">
              <button className="gl-btn" onClick={props.onCancel}>{t("Close")}</button>
            </div>
          </>
        ) : (
          <>
            <div className="gl-modal-note">
              {t("Moves each ticked barcode gate, keeping its shape, onto the events of the samples that use it, draws its edges in to those events and sets its edges along the axes just below zero. Nothing changes until you apply.")}
            </div>
            <div className="gl-modal-note gl-refine-files-used">{t("Fitted to the events of {files}.", { files })}</div>
            <div className="gl-refine-body">
              <div className="gl-refine-gates">
                <table className="gl-refine-table">
                  <thead>
                    <tr>
                      <th>{t("Gate")}</th>
                      <th title={t("Events of the parent population inside the gate on {file}, as it is and as proposed", { file: files })}>{t("Events, before and after")}</th>
                      <th title={t("Of the events inside the proposed gate, those of a sample that uses it")}>{t("Its own")}</th>
                      <th title={t("Events inside the proposed gate that the scheme cannot give to one sample")}>{t("Check")}</th>
                    </tr>
                  </thead>
                  {groups.map((group) => {
                    const done = resultOf.get(group.parentId);
                    return (
                      <tbody key={group.parentId}>
                        <tr className="gl-refine-group-row">
                          <th colSpan={4}>
                            {t("Under {population}", { population: group.parentName })}
                            {done && (
                              <span className="gl-refine-muted">
                                {" · "}
                                {t("{assigned} of {events} events given to a sample", { assigned: count(done.assigned), events: count(done.parentEvents) })}
                              </span>
                            )}
                          </th>
                        </tr>
                        {group.planes.map((plane) => {
                          const ids = plane.gates.map((g) => g.id);
                          const all = ids.every((id) => checked.has(gateKey(group.parentId, id)));
                          return [
                            <tr key={`${plane.x}\u0000${plane.y}`} className="gl-refine-plane-row">
                              <th colSpan={4}>
                                <label>
                                  <input type="checkbox" checked={all} onChange={() => props.onToggle(group.parentId, ids, !all)} />
                                  {t("{y} by {x}", { x: plane.xLabel, y: plane.yLabel })}
                                </label>
                              </th>
                            </tr>,
                            ...plane.gates.map((g) => {
                              const key = gateKey(group.parentId, g.id);
                              const row = rowOf.get(key);
                              const on = checked.has(key);
                              return (
                                <tr key={key} className={on ? "gl-refine-gate-row" : "gl-refine-gate-row gl-refine-off"}>
                                  <td>
                                    <label>
                                      <input type="checkbox" checked={on} onChange={() => props.onToggle(group.parentId, [g.id], !on)} />
                                      {gateSwatch(g.color) && <span className="gl-refine-swatch" style={{ background: gateSwatch(g.color)! }} />}
                                      {g.name}
                                    </label>
                                  </td>
                                  {!on ? (
                                    <td colSpan={3} className="gl-refine-muted">{t("left as it is")}</td>
                                  ) : !row ? (
                                    <td colSpan={3} className="gl-refine-muted">{result || (props.onStart && !running) ? "" : t("working…")}</td>
                                  ) : row.status === "kept" ? (
                                    <td colSpan={3} className="gl-refine-muted">{kept[row.reason ?? "in-place"]}</td>
                                  ) : (
                                    <>
                                      <td>{t("{before} to {after}", { before: count(row.before), after: count(row.after) })}</td>
                                      <td>{pct(row.own, row.after)}</td>
                                      <td>
                                        {t("{share} low separation", { share: pct(row.lowSeparation, row.after) })}
                                        {row.overlap > 0 && (
                                          <span className="gl-refine-overlap" title={t("Events that also lie inside another gate of this plane")}>
                                            {" "}{t("{count} shared", { count: count(row.overlap) })}
                                          </span>
                                        )}
                                      </td>
                                    </>
                                  )}
                                </tr>
                              );
                            }),
                            ...(plane.unused ?? []).map((g) => (
                              <tr key={gateKey(group.parentId, g.id)} className="gl-refine-gate-row gl-refine-off gl-refine-unused">
                                <td>
                                  <span className="gl-refine-unused-name">
                                    {gateSwatch(g.color) && <span className="gl-refine-swatch" style={{ background: gateSwatch(g.color)! }} />}
                                    {g.name}
                                  </span>
                                </td>
                                <td colSpan={3} className="gl-refine-muted">{kept.unused}</td>
                              </tr>
                            )),
                          ];
                        })}
                      </tbody>
                    );
                  })}
                </table>
              </div>
              <div className="gl-refine-planes">
                {steps.length > 0 && (
                  <div className="gl-refine-replay">
                    <button type="button" className="gl-btn-ghost" disabled={!!replay} title={t("Draw the gates as each step of the fit leaves them, one step after another")} onClick={() => { const now = Date.now(); setReplay({ from: now, now }); }}>
                      {t("Show the steps")}
                    </button>
                    {shownReplay && (
                      <span className="gl-refine-muted" aria-live="polite">
                        {shownReplay.step === null
                          ? t("The gates as they are")
                          : t("Step {step} of {count}: {name}", { step: stepAt + 1, count: steps.length, name: stepNames[shownReplay.step] })}
                      </span>
                    )}
                  </div>
                )}
                {(result?.groups ?? []).flatMap((group) => group.planes.map((plane) => {
                  const rows = [...plane.gateIds, ...(plane.unused ?? [])].map((id) => rowOf.get(gateKey(group.parentId, id))).filter((r): r is RefinedGate => !!r);
                  const view = groups.find((g) => g.parentId === group.parentId)?.planes.find((p) => (p.x === plane.x && p.y === plane.y) || (p.x === plane.y && p.y === plane.x));
                  if (!plane.image || !rows.length || !view) return null;
                  // Drawn with the view's channel along the bottom, as the Gating tab draws its gates.
                  const turned = view.x !== plane.x;
                  const { xLabel, yLabel } = view;
                  return (
                    <PlanePreview
                      key={`${group.parentId}\u0000${plane.x}\u0000${plane.y}`}
                      plane={turned ? transposedPlane(plane) : plane}
                      rows={turned ? rows.map(transposedRow) : rows}
                      colors={colors}
                      label={t("{y} by {x} · all {events} events", { x: xLabel, y: yLabel, events: count(group.parentEvents) })}
                      caption={t("All {events} events", { events: count(group.parentEvents) })}
                      replay={shownReplay}
                      titles={[xLabel, yLabel]}
                      axisTicks={props.axisTicks}
                    />
                  );
                }))}
              </div>
            </div>
            <div className="gl-refine-settings">
              {number("hone", t("Honing"), t("How closely a barcode gate is drawn to its own events. At 0 it keeps its reach; above that each edge is moved inwards to a margin beyond the gate's events, and at 1 the margin is one cell of the 256 across the plot"))}
              {number("belowZero", t("Below zero"), t("How far below zero the edge of a gate that lies along an axis is set, so the events at exactly zero are plainly inside it (in the plot's units)"))}
              {number("gap", t("Gap between gates"), t("The least distance, in the plot's units, that pulling apart leaves between two gates of a plane"))}
              <button type="button" className="gl-btn-ghost gl-refine-diagnostics-save" disabled={!result || !props.onExportDiagnostics} title={t("Saves two CSV tables: each gate's and each sample's events before and after, and each gate's separation histogram before and after.")} onClick={() => props.onExportDiagnostics?.()}>
                {t("Save diagnostics CSV…")}
              </button>
            </div>
            <ApplyToTreeChoice
              applyTo={props.applyTo}
              newTreeName={props.newTreeName}
              newTreeTitle={t("Copy the tree with each file's tailoring of it under this name, move the gates in the copy only and make the copy the current tree")}
              onApplyToChange={props.onApplyToChange}
              onNewTreeNameChange={props.onNewTreeNameChange}
            />
            {props.onStart && (
              <div className="gl-refine-run" role="status" aria-live="polite">
                <button type="button" className="gl-btn gl-refine-start" disabled={running || checked.size === 0} onClick={props.onStart}>{t("Start")}</button>
                {running && (
                  <>
                    <span className="gl-refine-run-text">{runText}</span>
                    <progress className="gl-refine-run-bar" max={1} value={runShare} aria-label={t("Progress of the run")} />
                    <button type="button" className="gl-btn-ghost gl-refine-stop" aria-label={t("Cancel the run")} onClick={props.onStopRun}>{t("Cancel")}</button>
                  </>
                )}
                {props.run?.status === "failed" && <span className="gl-refine-run-text is-failed">{t("The run failed: {message}", { message: props.run.message ?? "" })}</span>}
              </div>
            )}
            <div className="gl-modal-note">
              {!result ? (props.onStart ? (running ? "" : t("Start works out where the ticked gates go: nothing is worked out until then.")) : t("Working out the proposal…")) : moving === 0 ? t("No gate would move.")
                : nameRefusal ?? (props.applyTo === "new"
                  ? t("Apply copies this tree as {name}, moves {gates} gate(s) in the copy and makes the copy the current tree, as one step that Undo takes back.", { name: newName, gates: moving })
                  : t("Apply moves {gates} gate(s), as one step that Undo takes back.", { gates: moving }))}
            </div>
            <div className="gl-modal-actions">
              <button className="gl-btn-ghost" onClick={props.onCancel}>{t("Cancel")}</button>
              <button className="gl-btn" disabled={!result || moving === 0 || nameRefusal !== null} title={nameRefusal ?? undefined} onClick={props.onApply}>{t("Apply")}</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
