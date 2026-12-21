// EditableMetaTable.tsx — a small hand-rolled editable metadata table (no table library — matches the
// app's lightweight house style). Rows have a name + read-only derived columns, then user-defined
// editable field columns (add / rename / delete). Used for BOTH the Sample and Population metadata
// tables in the Metadata tab. Values are keyed by row id (sample id / population id).

import { useRef, useState } from "react";
import { CloseIcon } from "./icons";
import { pickFilesOrInput } from "../engine/fsAccess";
import type { MetadataColumn } from "../engine/metadata";
import { joinRecord } from "../engine/codecs/delimitedText";
import { useI18n } from "./i18n";
import { TabIntro, TabIntroToggle, type TabIntroState } from "./TabIntro";

export interface MetaRow {
  id: string; // join key: sample id or population id
  name: string; // first-column display name
  fixed: (string | number)[]; // read-only derived cell values, aligned to fixedHeaders
}

interface Props {
  title: string;
  rowHeader: string; // "Sample" | "Population"
  fixedHeaders: string[]; // read-only derived column headers
  rows: MetaRow[];
  columns: MetadataColumn[]; // editable field columns
  values: Record<string, Record<string, string>>; // rowId → field → value
  onSetCell: (id: string, field: string, value: string) => void;
  onAddColumn: (name: string) => void;
  onRenameColumn: (oldName: string, newName: string) => void;
  onDeleteColumn: (name: string) => void;
  onImport?: (file: File) => void; // optional CSV/TSV import
  templateFilename: string;
  templateKeyHeader: string; // first CSV column header: "filename" | "population"
  hint: string;
  emptyMessage: string;
  protectedColumns?: string[];
  /** Editable columns given more room: the sample_id, which is usually as long as a filename. */
  wideColumns?: string[];
  /** Read-only text columns after the name, each a header and a value per row id. */
  textColumns?: { header: string; values: Record<string, string> }[];
  /** The tab's explanation: the hint shows with it, and its "?" by the title when hidden. */
  intro?: TabIntroState;
  /** False where another table on the tab already carries the "?". */
  introToggle?: boolean;
}

export function EditableMetaTable({
  title, rowHeader, fixedHeaders, rows, columns, values,
  onSetCell, onAddColumn, onRenameColumn, onDeleteColumn, onImport,
  templateFilename, templateKeyHeader, hint, emptyMessage, protectedColumns = [], wideColumns = [],
  textColumns = [], intro, introToggle = true,
}: Props) {
  const { t } = useI18n();
  const fileRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Record<string, string>>({}); // "cell:id:field" | "hdr:field" → live text
  const cellKey = (id: string, f: string) => `cell:${id}:${f}`;
  const hdrKey = (f: string) => `hdr:${f}`;
  const clear = (k: string) => setDraft((d) => { const n = { ...d }; delete n[k]; return n; });

  // Download a CSV template (key column + one row per entity, current field values pre-filled).
  const downloadTemplate = () => {
    const cols = columns.length ? columns.map((c) => c.name) : ["group"];
    // Header and body quoted by the codec the import reads with (engine/codecs/delimitedText.ts).
    const header = joinRecord([templateKeyHeader, ...cols]);
    const body = rows.map((r) => joinRecord([r.name, ...cols.map((c) => values[r.id]?.[c] ?? "")]));
    const url = URL.createObjectURL(new Blob([[header, ...body].join("\n") + "\n"], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = templateFilename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="gl-meta-section">
      <div className="gl-tab-head">
        <h2 className="gl-tab-title">{title}{intro && introToggle && <TabIntroToggle intro={intro} />}</h2>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="gl-btn-ghost" onClick={() => onAddColumn(`field${columns.length + 1}`)}>{t("+ Field")}</button>
          <button className="gl-btn-ghost" onClick={downloadTemplate}>{t("Export template")}</button>
          {onImport && (
            <>
              <button className="gl-btn-ghost" onClick={() => void pickFilesOrInput(fileRef.current, { "text/csv": [".csv", ".tsv", ".txt"] }, "Metadata table").then((files) => { if (files?.[0] && onImport) onImport(files[0]); })}>{t("Import CSV/TSV…")}</button>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
                style={{ display: "none" }}
                onChange={(e) => { const f = e.target.files?.[0]; if (f && onImport) onImport(f); e.currentTarget.value = ""; }}
              />
            </>
          )}
        </div>
      </div>
      {intro ? <TabIntro intro={intro} className="gl-panel-hint">{hint}</TabIntro> : <p className="gl-hint gl-panel-hint">{hint}</p>}

      {rows.length === 0 ? (
        <p className="gl-hint">{emptyMessage}</p>
      ) : (
        <div className="gl-stats-scroll">
          <table className="gl-stats-table gl-meta-table">
            <thead>
              <tr>
                <th className="gl-stats-name">{rowHeader}</th>
                {textColumns.map((c) => <th key={c.header} className="gl-stats-name gl-meta-readonly">{c.header}</th>)}
                {fixedHeaders.map((h) => <th key={h} className="gl-stats-num">{h}</th>)}
                {columns.map((c) => (
                  <th key={c.name} className="gl-meta-col">
                    <div className="gl-meta-col-head">
                      <input
                        className={`gl-field-input gl-meta-hdr-input${wideColumns.includes(c.name) ? " is-wide" : ""}`}
                        readOnly={protectedColumns.includes(c.name)}
                        value={draft[hdrKey(c.name)] ?? c.name}
                        onChange={(e) => setDraft((d) => ({ ...d, [hdrKey(c.name)]: e.target.value }))}
                        onBlur={(e) => { const v = e.currentTarget.value.trim(); if (v && v !== c.name) onRenameColumn(c.name, v); clear(hdrKey(c.name)); }}
                        onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                      />
                      {!protectedColumns.includes(c.name) && <button className="gl-meta-del" title={t("Delete field")} aria-label={t("Delete field")} onClick={() => onDeleteColumn(c.name)}><CloseIcon size={12} /></button>}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="gl-stats-name">{r.name}</td>
                  {textColumns.map((c) => <td key={c.header} className="gl-stats-name gl-meta-readonly">{c.values[r.id] ?? ""}</td>)}
                  {r.fixed.map((v, i) => <td key={i} className="gl-stats-num">{v}</td>)}
                  {columns.map((c, i) => {
                    const k = cellKey(r.id, c.name);
                    const val = values[r.id]?.[c.name] ?? "";
                    // Keyed by place, not name: renaming a field, which the header's blur does as
                    // the next cell is clicked, would otherwise replace that cell and lose its focus.
                    return (
                      <td key={i} className="gl-meta-cell">
                        <input
                          className={`gl-field-input gl-meta-input${wideColumns.includes(c.name) ? " is-wide" : ""}`}
                          value={draft[k] ?? val}
                          onChange={(e) => setDraft((d) => ({ ...d, [k]: e.target.value }))}
                          onBlur={(e) => { onSetCell(r.id, c.name, e.currentTarget.value); clear(k); }}
                          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
