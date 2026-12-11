// DivisionTab.tsx — the Division Profiler, mirroring GateLabR's Division tab. A 1-D histogram of one
// dye channel with DRAGGABLE division-boundary lines (Div0 = brightest = undivided), rendered via the
// reused window.DivisionD3. Boundaries are seeded by KDE peak-finding and then dragged/nudged. "Apply
// to selected" stores a per-sample division profile whose per-event Div0..DivN level becomes a
// Category in the Proportions tab. Optional biplot: dye vs a marker (e.g. Ki-67), coloured by level.

import { useEffect, useMemo, useRef, useState } from "react";
import { SearchableSelect } from "./SearchableSelect";

/** The Y marker picker's row for no marker; the picker cannot choose an empty value. */
const NO_MARKER = "__none__";
import { usePersistedTabState } from "./tabState";
import type { Derived } from "../store";
import type { Sample } from "../engine/sample";
import { loadDivisionPlots } from "../plots/loadPlots";
import { buildDivisionPayload, seedDivisionBoundaries, spaceEvenly, resizeBoundaries, computeAxisRange } from "../engine/division";
import { useI18n } from "./i18n";
import { TabIntro, TabIntroToggle, useTabIntro } from "./TabIntro";

export interface DivisionProfile {
  channelKey: string;
  boundaries: number[];
  n: number;
  colName: string;
  /** Exact assay + channel display-coordinate system in which boundaries were fitted. */
  coordinateBindingKey: string;
  /** The population the boundaries were fitted in, and its hierarchy; App records them on Apply. */
  populationId?: string;
  hierarchyId?: string;
}
interface Props {
  sample: Sample;
  sampleName: string;
  derived: Derived;
  savedProfile: DivisionProfile | null;
  profileStale: boolean;
  onApply: (profile: DivisionProfile) => void;
  onWriteToHost?: (profile: DivisionProfile) => void;
  hostWriteBusy?: boolean;
  dataRevision: number;
  /** The loaded files, for the Data side tab's file choice, and the one shown. */
  files?: { id: string; name: string }[];
  activeFileId?: string | null;
  onChooseFile?: (id: string) => void;
}

const guessChannel = (keys: string[], re: RegExp, fallback: number) => {
  const i = keys.findIndex((k) => re.test(k));
  return i >= 0 ? i : fallback;
};
function strided(idx: number[], cap: number): number[] {
  if (cap <= 0 || idx.length <= cap) return idx;
  const out = new Array<number>(cap);
  const denom = cap > 1 ? cap - 1 : 1;
  for (let k = 0; k < cap; k++) out[k] = idx[Math.round((k * (idx.length - 1)) / denom)];
  return out;
}

export function DivisionTab({
  sample,
  sampleName,
  derived,
  savedProfile,
  profileStale,
  onApply,
  onWriteToHost,
  hostWriteBusy = false,
  dataRevision,
  files = [],
  activeFileId = null,
  onChooseFile,
}: Props) {
  const { t } = useI18n();
  // The left pane's side tab: what to fit (Data), the fit itself (Fit), how it is drawn (Display).
  const [section, setSection] = usePersistedTabState<"data" | "fit" | "display">("div.section", "data");
  const intro = useTabIntro("division");
  const keys = sample.channels.map((c) => c.key);
  // A file's saved profile is where the tab starts (it mounts per file): its dye, division count,
  // boundaries (seeded below) and column, so an unchanged Apply stores the same profile again.
  // Otherwise the first dye-looking channel.
  const [dyeIdx, setDyeIdx] = useState(() => {
    const saved = savedProfile ? keys.indexOf(savedProfile.channelKey) : -1;
    return saved >= 0 ? saved : guessChannel(keys, /CFSE|CTV|CellTrace|Violet|Tag/i, 0);
  });
  const [yMarker, setYMarker] = usePersistedTabState<string>("div.yMarker", ""); // "" = none
  const [n, setN] = useState(() => savedProfile?.n ?? 6);
  const [bins, setBins] = usePersistedTabState("div.bins", 120);
  const [subsample, setSubsample] = usePersistedTabState("div.subsample", 50000); // 0 = every event
  /** The subsample "All events" goes back to when switched off: the last one set above zero. */
  const lastSubsample = useRef(50000);
  useEffect(() => {
    if (subsample > 0) lastSubsample.current = subsample;
  }, [subsample]);
  const [pointAlpha, setPointAlpha] = usePersistedTabState("div.pointAlpha", 0.4);
  // The column last typed carries to a file with no profile; a saved profile keeps its own.
  const [lastColName, setLastColName] = usePersistedTabState("div.colName", "div");
  const [colName, setOwnColName] = useState(() => savedProfile?.colName ?? lastColName);
  const setColName = (value: string) => {
    setOwnColName(value);
    setLastColName(value);
  };
  const [xmin, setXmin] = useState<number | "">("");
  const [xmax, setXmax] = useState<number | "">("");
  const [boundaries, setBoundaries] = useState<number[]>([]);
  const containerRef = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0);
  const dyeCoordinateBindingKey = sample.displayCoordinateBindingKey(keys[dyeIdx]);

  // Full active-population dye values (for range + seeding); subsampled only for the histogram draw.
  const maskedDye = useMemo(() => {
    const col = sample.displayColumn(dyeIdx);
    const mask = derived.activeMask;
    const out: number[] = [];
    for (let i = 0; i < col.length; i++) if (!mask || mask[i]) out.push(col[i]);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample, dyeIdx, derived, dataRevision]);

  const autoRange = useMemo(() => computeAxisRange(maskedDye), [maskedDye]);
  const xRange: [number, number] = [
    xmin === "" ? autoRange[0] : xmin,
    xmax === "" ? autoRange[1] : xmax,
  ];

  const reseed = (nn = n) => setBoundaries(seedDivisionBoundaries(maskedDye, nn));

  // Seed when the dye channel / sample changes (new distribution → fresh ladder).
  useEffect(() => {
    if (savedProfile && savedProfile.channelKey === keys[dyeIdx]) {
      setBoundaries(savedProfile.boundaries);
      setN(savedProfile.n);
    } else {
      setBoundaries(seedDivisionBoundaries(maskedDye, n));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dyeIdx, sampleName, dyeCoordinateBindingKey, savedProfile]);

  // Receive dragged boundaries from division_plot.js.
  useEffect(() => {
    const { bus } = loadDivisionPlots();
    return bus.on("division_gates", (v) => {
      const b = (v as { boundaries?: number[] }).boundaries;
      if (Array.isArray(b)) setBoundaries(b.slice().sort((x, y) => x - y));
    });
  }, []);

  // Render (debounced).
  useEffect(() => {
    if (!containerRef.current) return;
    const id = setTimeout(() => {
      const { api } = loadDivisionPlots();
      const dyeCol = sample.displayColumn(dyeIdx);
      const mask = derived.activeMask;
      const maskIdx: number[] = [];
      for (let i = 0; i < dyeCol.length; i++) if (!mask || mask[i]) maskIdx.push(i);
      const idx = strided(maskIdx, subsample);
      const dyeValues = idx.map((i) => dyeCol[i]);
      const yIdx = yMarker ? sample.index(yMarker) : undefined;
      let biplotDye: number[] | undefined;
      let markerValues: number[] | undefined;
      let yRange: [number, number] | undefined;
      if (yIdx !== undefined) {
        const bIdx = strided(maskIdx, Math.min(subsample, 30000));
        const yCol = sample.displayColumn(yIdx);
        biplotDye = bIdx.map((i) => dyeCol[i]);
        markerValues = bIdx.map((i) => yCol[i]);
        yRange = computeAxisRange(markerValues);
      }
      api.render(buildDivisionPayload({
        dyeValues,
        xLabel: sample.channelLabel(dyeIdx),
        xRange,
        bins: Math.max(10, Math.min(1000, bins || 120)), // clamp at use; the input holds raw typed value
        boundaries,
        seq: ++seqRef.current,
        biplotDye,
        markerValues,
        yLabel: yIdx !== undefined ? sample.channelLabel(yIdx) : undefined,
        yRange,
        pointAlpha,
      }));
    }, 180);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sample, dyeIdx, boundaries, bins, subsample, yMarker, pointAlpha, xRange[0], xRange[1], derived, dataRevision]);

  // Change # divisions IN PLACE (add at the dim end / drop the dimmest), preserving manual fits —
  // only reseed when there are no boundaries yet (R app.R:3859-3886), instead of a full reseed.
  const changeN = (nn: number) => {
    const v = Math.max(1, Math.min(11, nn));
    setN(v);
    setBoundaries((prev) => resizeBoundaries(prev, v, () => seedDivisionBoundaries(maskedDye, v)));
  };
  const shift = (dir: -1 | 1) => {
    const span = xRange[1] - xRange[0];
    const d = dir * span * 0.02;
    setBoundaries((b) => b.map((x) => Math.max(xRange[0], Math.min(xRange[1], x + d))));
  };
  const profileValid = boundaries.length === n && boundaries.every((value, index) =>
    Number.isFinite(value) && (index === 0 || value > boundaries[index - 1]));
  // Apply writes the profile to the ACTIVE sample only (the button label says so). R's multi-sample
  // "Apply to selected" (app.R:4190-4218) is intentionally deferred until GateLab has a global
  // sample-inclusion set; it would then loop the selected samples here.
  const currentProfile = (): DivisionProfile => ({
    channelKey: keys[dyeIdx],
    boundaries: [...boundaries].sort((a, b) => a - b),
    n,
    colName: colName.trim() || "div",
    coordinateBindingKey: sample.displayCoordinateBindingKey(keys[dyeIdx]),
  });
  const apply = () => onApply(currentProfile());

  return (
    // The left pane every analysis tab has (Data / Fit / Display, Apply at its foot), the chart taking
    // the rest of the width (David, 2026-10-23).
    <div className={`gl-tab-panel gl-tab-fill gl-plotting-workspace gl-division-workspace section-${section}`}>
      <div className="gl-plotting-head">
        <strong>{t("Division")}</strong>
        <span>{sampleName}</span>
        <TabIntroToggle intro={intro} />
      </div>
      <aside className="gl-plotting-inspector gl-division-inspector" aria-label={t("Division controls")}>
        <nav className="gl-presentation-tabs" aria-label={t("Division settings")}>
          {(["data", "fit", "display"] as const).map((id) => (
            <button key={id} type="button" aria-pressed={section === id} onClick={() => setSection(id)}>
              {t(id === "data" ? "Data" : id === "fit" ? "Fit" : "Display")}
            </button>
          ))}
        </nav>
        <section className="gl-division-section gl-division-data">
          {files.length > 1 && onChooseFile && (
            <label className="gl-field-inline">
              {t("File")}
              <select value={activeFileId ?? ""} onChange={(e) => onChooseFile(e.target.value)}>
                {files.map((file) => <option key={file.id} value={file.id}>{file.name}</option>)}
              </select>
            </label>
          )}
          <label className="gl-field-inline">
            {t("Dye channel")}
            <SearchableSelect
              label={t("Dye channel")}
              value={String(dyeIdx)}
              options={sample.channels.map((_, i) => ({ value: String(i), label: sample.channelLabel(i) }))}
              onChange={(value) => setDyeIdx(+value)}
            />
          </label>
          <label className="gl-field-inline">{t("Subsample")}<input type="number" min={1000} step={1000} value={subsample || ""} placeholder={t("all")} disabled={subsample === 0} onChange={(e) => setSubsample(Math.max(1000, +e.target.value || 50000))} /></label>
          <label className="gl-check" title={t("Draw every event of the population in the histogram and the biplot rather than a sample of them; the boundaries and counts always use every event")}>
            <input type="checkbox" aria-label={t("All events in the division plots")} checked={subsample === 0} onChange={(e) => setSubsample(e.target.checked ? 0 : lastSubsample.current)} />
            {t("All events")}
          </label>
        </section>
        <section className="gl-division-section gl-division-fit">
          <label className="gl-field-inline">
            {t("# divisions")}
            <input type="number" min={1} max={11} value={n} onChange={(e) => changeN(+e.target.value || 1)} />
          </label>
          <div className="gl-division-buttons">
            <button className="gl-mini-btn" onClick={() => changeN(n - 1)}>−</button>
            <button className="gl-mini-btn" onClick={() => changeN(n + 1)}>+</button>
            <button className="gl-mini-btn" onClick={() => reseed()}>{t("Re-seed")}</button>
            <button className="gl-mini-btn" onClick={() => setBoundaries((prev) => (prev.length >= 2 ? spaceEvenly(prev) : seedDivisionBoundaries(maskedDye, n)))}>{t("Space evenly")}</button>
            <button className="gl-mini-btn" onClick={() => shift(-1)}>{t("← shift")}</button>
            <button className="gl-mini-btn" onClick={() => shift(1)}>{t("shift →")}</button>
          </div>
        </section>
        <section className="gl-division-section gl-division-display">
          <label className="gl-field-inline">{t("Bins")}<input type="number" min={10} max={1000} value={bins} onChange={(e) => setBins(e.target.value === "" ? 0 : +e.target.value)} onBlur={(e) => setBins(Math.max(10, Math.min(1000, +e.target.value || 120)))} /></label>
          <label className="gl-field-inline">{t("X min")}<input type="number" step={0.2} value={xmin} placeholder="auto" onChange={(e) => setXmin(e.target.value === "" ? "" : +e.target.value)} /></label>
          <label className="gl-field-inline">{t("X max")}<input type="number" step={0.2} value={xmax} placeholder="auto" onChange={(e) => setXmax(e.target.value === "" ? "" : +e.target.value)} /></label>
          <label className="gl-field-inline">
            {t("Y marker")}
            <SearchableSelect
              label={t("Y marker")}
              value={yMarker || NO_MARKER}
              options={[{ value: NO_MARKER, label: t("(none)") }, ...sample.channels.map((c, i) => ({ value: c.key, label: sample.channelLabel(i) }))]}
              onChange={(value) => setYMarker(value === NO_MARKER ? "" : value)}
            />
          </label>
          <label className="gl-field-inline">{t("Opacity")}<input type="range" min={0.02} max={1} step={0.05} value={pointAlpha} onChange={(e) => setPointAlpha(+e.target.value)} /></label>
        </section>
        {/* Apply, whichever side tab is open: what the fit is for. */}
        <section className="gl-division-apply">
          <label className="gl-field-inline">{t("Column")}<input type="text" value={colName} onChange={(e) => setColName(e.target.value)} /></label>
          <button
            className="gl-mini-btn gl-btn-apply"
            onClick={apply}
            disabled={!profileValid}
            title={profileValid ? "" : t("Re-seed or separate the division boundaries before applying")}
          >
            {t("Apply to {sample}", { sample: sampleName })}
          </button>
          {onWriteToHost && (
            <button
              className="gl-mini-btn gl-btn-apply"
              onClick={() => onWriteToHost(currentProfile())}
              disabled={!profileValid || hostWriteBusy}
              title={t("Persist division calls for compatible samples in SingleCellExperiment colData")}
            >
              {hostWriteBusy ? t("Writing…") : t("Write divisions to SCE")}
            </button>
          )}
        </section>
      </aside>
      <div className="gl-prop-body gl-division-body">
        <TabIntro intro={intro} className="gl-panel-hint">
          {t("Div0 = brightest (undivided); drag the black lines to fit the dilution peaks. Apply writes a per-event Div0..Div{n} level for {sample}, usable as a Proportions Category.", { n, sample: sampleName })}
        </TabIntro>
        {profileStale && (
          <div className="gl-hint gl-panel-hint" role="alert">
            {t("The saved division profile was fitted in another data layer or display transform and is not being applied. Re-fit the boundaries here, then apply them for the current view.")}
          </div>
        )}
        <div id="division-plot-container" ref={containerRef} className="gl-division-container" style={{ flex: "none", overflow: "visible" }} />
      </div>
    </div>
  );
}
