// BarcodeSchemeImportModal.tsx — review a barcode scheme or hierarchy CSV before its gates and
// populations are created (David, 2026-12-16): what the file declares, read-only (its samples,
// barcode channels, planes and QC chain; the CSV is where they are changed), where it attaches,
// which template shapes the gates, Below zero, every problem and note, and the tree it goes into.
// The QC chain's 1-D gates are fitted to the file at the template's share; every gate is a
// starting position to tweak in the Gating tab. Nothing is created until Import.

import { useMemo, useRef } from "react";
import type { CoreState } from "../store";
import { populationTreeOrder } from "../engine/populations";
import { buildBarcodeGating, parseBarcodeTable, type BarcodeChannelLike, type BarcodePlane, type BarcodeScheme, type BarcodeTable, type QcChainPreview } from "../engine/barcodeScheme";

type QcPreviewWithSource = QcChainPreview & { source?: "file" | "template" | "none" };
import { DEFAULT_QC_FIT_COVERAGE, templateBelowZero, type BarcodeTemplate } from "../engine/barcodeTemplate";
import type { GateAssayData } from "../engine/gates";
import type { Gate, PolyRectGate } from "../engine/models";
import { useI18n } from "./i18n";
import { ModalEscape } from "./useModalEscape";
import { ApplyToTreeChoice, newTreeNameRefusal, type ApplyToTree } from "./ApplyToTreeChoice";
import { pickFilesOrInput } from "../engine/fsAccess";
import {
  isFittable,
  type QcGateSettings,
} from "./qcBuilder";

/**
 * The file's QC hierarchy alone: its "# gate:" and "# population:" lines (everything above the
 * header row) read as a hierarchy with no sample table, so the QC chain can be built when the
 * barcode columns do not match the sample. A file that declares no population takes the
 * template's QC chain, as a full import does.
 */
export function qcOnlyTableOf(text: string): BarcodeTable {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  // A comment line, also as Excel quotes it; the first other non-blank line is the header row.
  const header = lines.findIndex((l) => l.trim() !== "" && !/^"?\s*#/.test(l.trim()));
  const table = parseBarcodeTable((header < 0 ? lines : lines.slice(0, header)).join("\n"));
  if (table.hierarchyOnly) return table;
  return { ...table, hierarchyOnly: true, problems: table.problems.filter((p) => !p.startsWith("The file has no header row")) };
}

export interface BarcodeImportDraft {
  /** Name of the table file, for the summary line. */
  fileName: string;
  table: BarcodeTable;
  /** The file's QC hierarchy alone (qcOnlyTableOf), for "Import QC populations only". */
  qcTable?: BarcodeTable;
  /** Edited plane layout; null means the layout the scheme proposed or declared. */
  planes: BarcodePlane[] | null;
  template: BarcodeTemplate;
  templateLabel: string;
  /** Which of the three template choices is in use; absent, read from the label. */
  templateKind?: "default" | "learned" | "file";
  parentId: string;
  sampleId: string;
  /** Create the template's QC chain (Cells, Live, …) between the parent and the samples. */
  qc: boolean;
  /** Reference existing gates with the same name and channels instead of creating new ones. */
  reuse: boolean;
  /**
   * The share of the file's events each QC gate the template marks for fitting holds on its y
   * parameter (QcGateTemplate.yFit); DEFAULT_QC_FIT_COVERAGE unless changed here. A gate with a
   * share of its own (the QC builder's, or the template's yFitCoverage) takes that instead.
   */
  qcFitCoverage: number;
  /** The QC builder's choices per gate (fit, share, tails), by gate name; written into the template on Import. */
  qcGateSettings?: QcGateSettings;
  /** Fit to the events of every loaded file the created gates apply to, pooled, not the viewed file's alone. */
  qcFitPooled?: boolean;
  /** Workspace gates not to reuse ("Fit it instead"), by id: the gate is created and fitted. */
  qcReuseOff?: string[];
  /** "# gate:" lines set aside ("Fit it instead"), by name: the template's gate is fitted in their place. */
  qcLinesOff?: string[];
  /**
   * How far below zero (arcsinh units) the edges of the created barcode gates that lie along an
   * axis are set. Unset: the template's own (0.2 for the default template).
   */
  belowZero?: number;
  /**
   * "new": the strategy goes into a new tree named `newTreeName` (its own All Events, the QC chain
   * beneath), made current, and the tree in view is left untouched; `parentId` is ignored, and no
   * gate is reused, as the new tree holds none. Absent or "tree": into the tree in view.
   */
  applyTo?: ApplyToTree;
  newTreeName?: string;
}

/** The import's Below zero: the draft's, else the template's own (0.2 for the default template). */
export function importBelowZero(draft: Pick<BarcodeImportDraft, "belowZero" | "template">): number {
  return draft.belowZero ?? templateBelowZero(draft.template);
}

/** What the QC builder counts and fits on: the viewed file, and the files the created gates apply to. */
export interface QcBuilderData {
  /** The viewed file's name. */
  fileName: string;
  nEvents: number;
  cofactor: number;
  /** The viewed file's raw values of a channel, by key. */
  column: (key: string) => ArrayLike<number> | undefined;
  /** The viewed file's gating data (Sample.gateAssayData), read only. */
  gateData: GateAssayData;
  /** The attach point's events on the viewed file; null for all of them. */
  attachMask: Uint8Array | null;
  /** The workspace's gates, which the import may reuse. */
  existingGates: readonly Gate[];
  /**
   * The loaded files that follow the tree the import goes into, the viewed one first: the created
   * gates apply to each. With two or more, the thresholds can be fitted to their events pooled.
   */
  poolFiles: { name: string; column: (key: string) => ArrayLike<number> | undefined }[];
}

export type QcBuilderPatch = Partial<Pick<BarcodeImportDraft, "qcGateSettings" | "qcFitPooled" | "qcReuseOff" | "qcLinesOff" | "qcFitCoverage">>;

/** A threshold as the table shows it: one or two decimals by magnitude, thousands separated. */
function num(v: number): string {
  const a = Math.abs(v);
  const digits = a >= 100 ? 1 : a >= 1 ? 2 : 3;
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function BarcodeSchemeImportModal({
  draft,
  scheme,
  channels,
  state,
  canLearn,
  qcPreview,
  reusePreview,
  qcData,
  onParentChange,
  onReuseChange,
  onTemplateDefault,
  onTemplateLearn,
  onTemplateFile,
  onDownloadTemplateCsv,
  onCancel,
  onImport,
  qcOnlyProblems = null,
  onImportQcOnly,
  onBelowZeroChange,
  treeNames = [],
  onApplyToChange,
  onNewTreeNameChange,
}: {
  draft: BarcodeImportDraft;
  scheme: BarcodeScheme;
  channels: BarcodeChannelLike[];
  state: CoreState;
  canLearn: boolean;
  /** What the template's QC chain would create on this sample; null when the template has none. */
  qcPreview: QcPreviewWithSource | null;
  /** What a build would reuse and create, when the scheme has no problems. */
  reusePreview: { reused: number; created: number } | null;
  /** The events the QC builder counts and fits on; without it the builder lists the chain only. */
  qcData?: QcBuilderData | null;
  onParentChange: (populationId: string) => void;
  onReuseChange: (reuse: boolean) => void;
  onTemplateDefault: () => void;
  onTemplateLearn: () => void;
  onTemplateFile: (file: File) => void;
  onDownloadTemplateCsv: () => void;
  onCancel: () => void;
  onImport: () => void;
  /** Problems of the QC hierarchy alone (qcOnlyTableOf); null when there is no QC-only import. */
  qcOnlyProblems?: string[] | null;
  /** Build only the QC populations, without the sample populations or barcode gates. */
  onImportQcOnly?: () => void;
  /** The Below zero field: where the created barcode gates' axis edges are set. */
  onBelowZeroChange?: (belowZero: number) => void;
  /** The names of the workspace's trees: a new tree takes none of them. */
  treeNames?: readonly string[];
  /** "Apply to: this tree / a new tree named …"; the choice is offered only with it. */
  onApplyToChange?: (applyTo: ApplyToTree) => void;
  onNewTreeNameChange?: (name: string) => void;
}) {
  const { t } = useI18n();
  const templateFileRef = useRef<HTMLInputElement>(null);
  const order = populationTreeOrder(state.populations, state.root_population_id ?? null);
  const planes = draft.planes ?? scheme.planes;
  const problems = scheme.problems;
  const hierarchyOnly = scheme.hierarchyOnly;
  const applyTo: ApplyToTree = onApplyToChange ? draft.applyTo ?? "tree" : "tree";
  const intoNewTree = applyTo === "new";
  const nameRefusal = newTreeNameRefusal(applyTo, draft.newTreeName ?? "", treeNames, t);
  const schemeReady = hierarchyOnly ? !!qcPreview && qcPreview.populations.length > 0 && draft.qc : scheme.samples.length > 0 && planes.length > 0;
  const canImport = problems.length === 0 && schemeReady && nameRefusal === null;

  const showQcOnly = !hierarchyOnly && qcOnlyProblems !== null && !!onImportQcOnly;
  const canImportQcOnly = showQcOnly && nameRefusal === null && qcOnlyProblems?.length === 0 && !!qcPreview && qcPreview.populations.length > 0;

  // Why Import cannot run, in one line; the Review tab holds the details.
  const blocked = canImport ? null
    : problems.length > 0 ? t("The table has {count} problem(s) to fix first; they are listed above.", { count: problems.length })
    : hierarchyOnly && !schemeReady ? t("The CSV declares no population this template can place on this sample.")
    : !schemeReady && scheme.samples.length === 0 ? t("The table has no sample rows.")
    : !schemeReady ? t("The CSV declares no plane, and none could be proposed from its columns.")
    : nameRefusal;

  // Gates that keep thresholds of their own where the template offers a fit: reused from the
  // workspace, or taken from the file's "# gate:" line. A dry build with no fit, so it is cheap
  // enough to run for the Review tab whichever tab is shown.
  const template = draft.template;
  const replacements = useMemo(() => {
    if (!draft.qc || !qcData) return [];
    const offered = new Set(draft.template.qc.flatMap((p) => p.gates).filter(isFittable).map((g) => g.name));
    if (!offered.size) return [];
    const reuseOff = new Set(draft.qcReuseOff ?? []);
    const existing = qcData.existingGates.filter((g) => !reuseOff.has(g.gate_id));
    try {
      const r = buildBarcodeGating({ ...scheme, problems: [], samples: [], planes: [], channels: [] }, template, qcData.cofactor, {
        qc: true, channels, existingGates: existing, reuse: draft.reuse,
      });
      const byId = new Map(existing.map((g) => [g.gate_id, g]));
      const out: { name: string; kind: "reused" | "line"; gateId?: string; lo?: number; hi?: number }[] = [];
      for (const id of r.reusedGateIds) {
        const g = byId.get(id);
        if (!g || !offered.has(g.name)) continue;
        const ys = g.gate_type === "rectangle" || g.gate_type === "polygon" ? (g as PolyRectGate).vertices.map((v) => v[1]) : [];
        const spec = g.space === "display" ? g.transforms?.[g.y_channel] : undefined;
        const raw = (v: number) => (spec?.kind === "asinh" ? Math.sinh(v) * (spec.cofactor ?? qcData.cofactor) : v);
        out.push({ name: g.name, kind: "reused", gateId: id, ...(ys.length ? { lo: raw(Math.min(...ys)), hi: raw(Math.max(...ys)) } : {}) });
      }
      if (scheme.populationDeclarations.length) {
        const named = new Set(scheme.populationDeclarations.flatMap((p) => p.gates));
        for (const d of scheme.gateDeclarations) {
          if (!offered.has(d.name) || !named.has(d.name) || out.some((o) => o.name === d.name)) continue;
          const ys = d.vertices.map((v) => v[1]);
          const raw = (v: number) => (d.space === "display" && d.transforms.y === "asinh" ? Math.sinh(v) * (d.cofactors?.y ?? qcData.cofactor) : v);
          out.push({ name: d.name, kind: "line", lo: raw(Math.min(...ys)), hi: raw(Math.max(...ys)) });
        }
      }
      return out;
    } catch {
      return [];
    }
  }, [draft.qc, draft.template, draft.reuse, draft.qcReuseOff, qcData, scheme, template, channels]);

  const replacementText = (r: (typeof replacements)[number]): string => {
    const keeps = r.lo !== undefined && r.hi !== undefined ? t(", so it keeps {lo} to {hi}, not a fit.", { lo: num(r.lo), hi: num(r.hi) }) : t(", so it keeps its own shape, not a fit.");
    return (r.kind === "reused"
      ? t("{gate} is reused from this workspace (matched by name and channels)", { gate: r.name })
      : t("{gate} comes from the file's \"# gate:\" line", { gate: r.name })) + keeps;
  };

  const qcSkipped = draft.qc && qcPreview ? qcPreview.skipped : [];
  const reviewNotes = [...scheme.notes, ...qcSkipped, ...replacements.map(replacementText)];
  const templateKind = draft.templateKind ?? (draft.templateLabel === "GateLab default" ? "default" : draft.templateLabel.startsWith("learned from") ? "learned" : "file");

  const summary = hierarchyOnly
    ? t("{file}: a hierarchy of {populations} population(s) and no sample table.", { file: draft.fileName, populations: scheme.populationDeclarations.length })
    : t("{file}: {samples} sample(s), {channels} barcode channel(s), {planes} plane(s).", {
      file: draft.fileName,
      samples: scheme.samples.length,
      channels: scheme.channels.length,
      planes: planes.length,
    });

  return (
    <div className="gl-modal-backdrop">
      <ModalEscape onClose={onCancel} />
      <div className="gl-modal gl-barcode-import" role="dialog" aria-modal="true" aria-label={t("Import hierarchy")}>
        <div className="gl-modal-title">{t("Import hierarchy")}</div>
        <div className="gl-modal-note gl-barcode-import-summary">
          {qcData ? <>{qcData.fileName} · </> : null}
          {summary}
          {" · "}{t("Template")}: {draft.templateLabel}
        </div>
        <div className="gl-barcode-import-body">
          <section className="gl-barcode-import-file" aria-label={t("What the CSV declares")}>
            {!hierarchyOnly && (
              <>
                <div className="gl-modal-note">
                  <strong>{t("Samples")}</strong>: {scheme.samples.slice(0, 12).map((x) => x.name).join(", ")}
                  {scheme.samples.length > 12 && t(" … and {n} more", { n: scheme.samples.length - 12 })}
                </div>
                <div className="gl-modal-note"><strong>{t("Barcode channels")}</strong>: {scheme.channels.join(", ")}</div>
                <div className="gl-modal-note">
                  <strong>{t("Planes")}</strong>{" "}
                  ({draft.table.planeDeclarations.length ? t("declared in the CSV") : t("proposed from the column order")}):
                  <ul className="gl-barcode-import-planes">
                    {planes.map((p, i) => (
                      <li key={i}>
                        {p.y} × {p.x}
                        {p.xIsBarcode && p.yIsBarcode ? ` · ${t("4 gates (quadrants)")}` : ` · ${t("2 gates (split)")}`}
                      </li>
                    ))}
                  </ul>
                </div>
              </>
            )}
            <div className="gl-modal-note">
              <strong>{hierarchyOnly ? t("Populations") : t("QC chain")}</strong>:{" "}
              {!draft.qc
                ? t("not created: the scheme goes under {population}, below the chain.", { population: state.populations[draft.parentId]?.name ?? draft.parentId })
                : qcPreview && qcPreview.populations.length > 0
                  ? qcPreview.populations.map((pop) => `${pop.name}${pop.parent ? ` (${t("under {parent}", { parent: pop.parent })})` : ""} = ${pop.gates.map((g) => (g.fit ? `${g.name} [${t("fitted")}]` : g.name)).join(", ")}`).join("; ")
                  : t("none in this template")}
            </div>
            {draft.qc && qcPreview && qcPreview.populations.some((pop) => pop.gates.some((g) => g.fit)) && (
              <div className="gl-modal-note">{t("Gates marked fitted are placed on the events in view, each holding the central {share}% of them; the others take the shape the template or the CSV's \"# gate:\" line draws. Tweak any of them in the Gating tab after Import.", { share: Math.round(DEFAULT_QC_FIT_COVERAGE * 100) })}</div>
            )}
          </section>
          <div className="gl-barcode-import-settings">
            {scheme.metadataColumns.length > 0 && (
              <div className="gl-modal-note">{t("Metadata columns: {columns}.", { columns: scheme.metadataColumns.join(", ") })}</div>
            )}
            <label className="gl-modal-field">
              <span>{t("Attach under")}</span>
              <select value={draft.parentId} disabled={intoNewTree} onChange={(e) => onParentChange(e.target.value)}>
                {order.map(({ popId, depth }) => (
                  <option key={popId} value={popId}>{" ".repeat(depth * 2)}{state.populations[popId]?.name ?? popId}</option>
                ))}
              </select>
            </label>
            {intoNewTree && <div className="gl-modal-note">{t("A new tree takes the scheme under its own All events.")}</div>}

            <div className="gl-modal-field">
              <span>{t("Template: the shapes of the QC and barcode gates")}</span>
              <div className="gl-segmented gl-barcode-template-choice" role="group" aria-label={t("Template")}>
                <button type="button" aria-pressed={templateKind === "default"} className={templateKind === "default" ? "is-selected" : ""} onClick={onTemplateDefault}>{t("GateLab default")}</button>
                <button type="button" aria-pressed={templateKind === "learned"} className={templateKind === "learned" ? "is-selected" : ""} disabled={!canLearn} title={canLearn ? "" : t("The current workspace has no plane with four gates to learn from.")} onClick={onTemplateLearn}>
                  {t("Learn from this workspace")}
                </button>
                <button type="button" aria-pressed={templateKind === "file"} className={templateKind === "file" ? "is-selected" : ""} onClick={() => void pickFilesOrInput(templateFileRef.current, { "application/json": [".json"] }, "Barcode template").then((files) => { if (files?.[0]) onTemplateFile(files[0]); })}>{t("From a template file…")}</button>
              </div>
              <input
                ref={templateFileRef}
                type="file"
                accept=".json"
                style={{ display: "none" }}
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onTemplateFile(f);
                  e.target.value = "";
                }}
              />
              <div className="gl-modal-note">{t("In use: {label}.", { label: draft.templateLabel })}{!canLearn && templateKind !== "learned" ? <> {t("The current workspace has no plane with four gates to learn from.")}</> : null}</div>
            </div>

            <div className="gl-modal-field">
              <label style={{ display: "flex", gap: 6, alignItems: "baseline" }}>
                <input type="checkbox" checked={draft.reuse} disabled={intoNewTree} title={intoNewTree ? t("A new tree holds no gates to reuse.") : undefined} onChange={(e) => onReuseChange(e.target.checked)} />
                <span>
                  {t("Reuse gates this workspace already has, matched by name and channels")}
                  {reusePreview && draft.reuse && (
                    <>: {t("{reused} reused, {created} to create", reusePreview)}</>
                  )}
                </span>
              </label>
            </div>

            <div className="gl-modal-field">
              <span>{t("A scheme table to fill in: one row per sample, one 0/1 column per barcode channel.")}</span>
              <div><button className="gl-btn-ghost" onClick={onDownloadTemplateCsv}>{t("Download scheme template CSV")}</button></div>
            </div>
          </div>

          <div className="gl-barcode-import-review" aria-label={t("Review")}>
            {problems.length > 0 && (
              <div className="gl-modal-warning" role="alert">
                <div>{t("{count} problem(s) to fix before importing:", { count: problems.length })}</div>
                <ul style={{ margin: "4px 0 0 18px", padding: 0 }}>
                  {problems.slice(0, 12).map((p, i) => <li key={i}>{p}</li>)}
                  {problems.length > 12 && <li>{t("… and {n} more.", { n: problems.length - 12 })}</li>}
                </ul>
              </div>
            )}
            {scheme.samples.length > 0 && (
              <div className="gl-modal-note">
                {t("Sample populations to create:")}{" "}
                {scheme.samples.slice(0, 10).map((s) => s.name).join(", ")}
                {scheme.samples.length > 10 && t(" … and {n} more", { n: scheme.samples.length - 10 })}
              </div>
            )}
            {reusePreview && (
              <div className="gl-modal-note">
                {draft.reuse
                  ? t("Reuses {reused} gate(s) this workspace has and creates {created}.", reusePreview)
                  : t("Creates {created} gate(s) and reuses none.", reusePreview)}
              </div>
            )}
            {reviewNotes.length > 0 && (
              <ul className="gl-modal-note" style={{ margin: "4px 0 8px 18px", padding: 0 }}>
                {reviewNotes.map((n, i) => <li key={i}>{n}</li>)}
              </ul>
            )}
            {problems.length === 0 && reviewNotes.length === 0 && !scheme.samples.length && !reusePreview && (
              <div className="gl-modal-note">{t("Nothing to review.")}</div>
            )}
            {!hierarchyOnly && onBelowZeroChange && (
              <label className="gl-modal-field gl-import-below-zero">
                <span>{t("Below zero")}</span>
                <input
                  type="number"
                  aria-label={t("Below zero")}
                  min={0}
                  step={0.05}
                  value={importBelowZero(draft)}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v) && v >= 0) onBelowZeroChange(v);
                  }}
                />
                <span className="gl-modal-note">{t("How far below zero the created barcode gates' edges along an axis are set, so events at exactly zero are plainly inside them (in the plot's units).")}</span>
              </label>
            )}
          </div>
        </div>

        {onApplyToChange && onNewTreeNameChange && (
          <div className="gl-barcode-import-target">
            <ApplyToTreeChoice
              applyTo={applyTo}
              newTreeName={draft.newTreeName ?? ""}
              newTreeTitle={t("Import into a new tree under this name, its own All events with the QC chain beneath, and make it the current tree; the tree in view stays as it is")}
              onApplyToChange={onApplyToChange}
              onNewTreeNameChange={onNewTreeNameChange}
            />
          </div>
        )}
        <div className="gl-modal-actions gl-barcode-import-actions">
          <span className="gl-barcode-import-why" role={blocked ? "status" : undefined}>{blocked}</span>
          <button className="gl-btn-ghost" onClick={onCancel}>{t("Cancel")}</button>
          {showQcOnly && (
            <button
              className="gl-btn-ghost"
              disabled={!canImportQcOnly}
              title={canImportQcOnly
                ? t("Create the QC populations only, without the barcode gates and sample populations.")
                : qcOnlyProblems?.length ? qcOnlyProblems.join(" ") : t("The file and the template declare no QC population that can be placed on this sample.")}
              onClick={onImportQcOnly}
            >
              {t("Import QC populations only")}
            </button>
          )}
          <button className="gl-btn" disabled={!canImport} onClick={onImport}>{t("Import")}</button>
        </div>
      </div>
    </div>
  );
}
