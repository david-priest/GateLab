// TreeManager.tsx — the workspace's trees, one row each, opened from the tree's name in the
// Populations header. A workspace may hold several trees; one is the current tree, and every file
// and sample is gated with it at the same time, each file differing only by its tailoring of the
// current tree's gate coordinates. The others keep their gates and their files' tailoring until
// one of them is made current. A row shows the tree's name, its populations, how many files tailor
// it, and which tree is current; the actions act on the selected row.

import { useState } from "react";
import { currentHierarchyId, duplicateHierarchyFamily, type CoreState } from "../store";
import type { PlainAction } from "../gating/gatingFor";
import {
  emptyHierarchyTree, isCopyRef, newHierarchyId, storeHierarchy, uniqueHierarchyName, type StoredHierarchy,
} from "../engine/hierarchies";
import { templateOf } from "../engine/groups";
import { tailoredInCopy } from "../plots/tailoredGates";
import { HierarchyModal } from "./HierarchyModal";
import { useI18n } from "./i18n";
import { ModalEscape } from "./useModalEscape";

export interface TreeRow {
  id: string;
  name: string;
  /** Its populations, All events not counted. */
  populations: number;
  /** Loaded files whose own copy of the tree has a gate tailored. */
  tailoredFiles: number;
  current: boolean;
}

/** A hierarchy's tree, live or parked. */
function treeOf(state: CoreState, id: string): StoredHierarchy | null {
  const ref = state.hierarchies.find((h) => h.id === id);
  if (!ref) return null;
  return id === state.active_hierarchy_id ? storeHierarchy(ref, state) : state.stored_hierarchies[id] ?? null;
}

/** One row per tree (a hierarchy nobody owns), in list order. */
export function treeRows(state: CoreState, fileIds: readonly string[]): TreeRow[] {
  const current = currentHierarchyId(state);
  const loaded = new Set(fileIds);
  return state.hierarchies.filter((h) => !isCopyRef(h)).map((tree) => {
    const own = treeOf(state, tree.id);
    const tailored = new Set<string>();
    for (const h of state.hierarchies) {
      if (!h.owner_sample_id || !loaded.has(h.owner_sample_id) || !h.source_hierarchy_id) continue;
      if (templateOf(h.id, state.hierarchies)?.id !== tree.id) continue;
      const copy = treeOf(state, h.id);
      if (copy && tailoredInCopy(copy, treeOf(state, h.source_hierarchy_id)).size > 0) tailored.add(h.owner_sample_id);
    }
    return {
      id: tree.id,
      name: tree.name,
      populations: Math.max(0, Object.keys(own?.populations ?? {}).length - 1),
      tailoredFiles: tailored.size,
      current: tree.id === current,
    };
  });
}

export function TreeManager({ state, dispatch, fileIds, transferBlocked, onExport, onImport, onClose }: {
  state: CoreState;
  dispatch: (action: PlainAction) => void;
  /** The loaded files, for the tailored count. */
  fileIds: readonly string[];
  /** Why Export and Import cannot run now (they read the viewed file's channels); null when they can. */
  transferBlocked: string | null;
  /** Write the tree as a gating template file. */
  onExport: (id: string) => void;
  /** Read a gating template file and add it as a tree beside the current one. */
  onImport: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const rows = treeRows(state, fileIds);
  const current = rows.find((row) => row.current)?.id ?? rows[0]?.id ?? "";
  const [picked, setPicked] = useState<string>(current);
  const [naming, setNaming] = useState<"new" | "duplicate" | "rename" | "delete" | null>(null);
  // A tree deleted, or gone with an Undo, leaves the current tree selected.
  const selected = rows.find((row) => row.id === picked) ?? rows.find((row) => row.id === current) ?? null;
  const templates = state.hierarchies.filter((h) => !isCopyRef(h));
  const lastTree = rows.length < 2;

  function confirmNaming(name: string) {
    const mode = naming;
    setNaming(null);
    if (!selected && mode !== "new") return;
    if (mode === "new") {
      const tree: StoredHierarchy = {
        id: newHierarchyId(), name, gates: {}, gate_order: [], selected_pop_ids: [], active_population_id: null,
        ...emptyHierarchyTree(state.root_population_id ? state.populations[state.root_population_id]?.event_count ?? null : null),
      };
      tree.active_population_id = tree.root_population_id;
      dispatch({ type: "addHierarchyFamily", template: tree });
      setPicked(tree.id);
    } else if (mode === "duplicate") {
      const copy = duplicateHierarchyFamily(state, selected!.id, name);
      if (!copy) return;
      dispatch({ type: "addHierarchyFamily", template: copy.template, copies: copy.copies });
      setPicked(copy.template.id);
    } else if (mode === "rename") {
      dispatch({ type: "renameHierarchy", id: selected!.id, name });
    } else if (mode === "delete") {
      dispatch({ type: "deleteHierarchyFamily", id: selected!.id });
    }
  }

  return (
    <div className="gl-modal-backdrop">
      {!naming && <ModalEscape onClose={onClose} />}
      <div className="gl-modal gl-tree-manager" role="dialog" aria-label={t("Trees")} aria-modal="true">
        <div className="gl-tree-manager-head">
          <div className="gl-modal-title">{t("Trees")}</div>
          <button type="button" className="gl-btn-ghost gl-tree-new" title={t("Add an empty tree, All events only, beside the current one")} onClick={() => setNaming("new")}>
            {t("New")}
          </button>
          <button type="button" className="gl-btn-ghost gl-tree-import" disabled={transferBlocked !== null}
            title={transferBlocked ?? t("Add a tree from a gating template file, beside the current one")} onClick={onImport}>
            {t("Import…")}
          </button>
        </div>
        <div className="gl-modal-note">
          {t("Every file is gated with the current tree, each with its own tailoring of its gates. The other trees keep their gates and their files' tailoring until one is made current.")}
        </div>
        <div className="gl-tree-manager-rows" role="listbox" aria-label={t("Trees")}>
          {rows.map((row) => (
            <div
              key={row.id}
              role="option"
              aria-selected={row.id === selected?.id}
              tabIndex={0}
              data-tree-id={row.id}
              className={"gl-tree-row" + (row.id === selected?.id ? " is-selected" : "") + (row.current ? " is-current" : "")}
              onClick={() => setPicked(row.id)}
              onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); setPicked(row.id); } }}
            >
              <span className="gl-tree-row-mark" aria-hidden="true">{row.current ? "●" : ""}</span>
              <span className="gl-tree-row-name">{row.name}</span>
              <span className="gl-tree-row-count">{t("{count} populations", { count: row.populations })}</span>
              <span className="gl-tree-row-tailored">{t("{count} files tailored", { count: row.tailoredFiles })}</span>
              <span className="gl-tree-row-current">{row.current ? t("current") : ""}</span>
            </div>
          ))}
        </div>
        <div className="gl-modal-actions gl-tree-manager-actions">
          <button type="button" className="gl-btn gl-tree-make-current" disabled={!selected || selected.current}
            title={selected?.current ? t("This is the current tree.") : t("Gate every file with this tree, each with its own tailoring of it. Undo is available.")}
            onClick={() => selected && dispatch({ type: "makeCurrentHierarchy", id: selected.id })}>
            {t("Make current")}
          </button>
          <button type="button" className="gl-btn-ghost gl-tree-duplicate" disabled={!selected}
            title={t("Copy the tree with each file's tailoring of it, beside the current one")} onClick={() => setNaming("duplicate")}>
            {t("Duplicate")}
          </button>
          <button type="button" className="gl-btn-ghost gl-tree-rename" disabled={!selected} onClick={() => setNaming("rename")}>
            {t("Rename…")}
          </button>
          <button type="button" className="gl-btn-ghost gl-tree-export" disabled={!selected || transferBlocked !== null}
            title={transferBlocked ?? t("Write the tree as a gating template file")} onClick={() => selected && onExport(selected.id)}>
            {t("Export…")}
          </button>
          <button type="button" className="gl-btn-ghost gl-tree-delete" disabled={!selected || lastTree}
            title={lastTree ? t("A workspace keeps at least one tree, so the last one cannot be deleted.") : t("Delete the tree with its gates and every file's tailoring of it, after confirmation")}
            onClick={() => setNaming("delete")}>
            {t("Delete…")}
          </button>
          <button type="button" className="gl-btn-ghost gl-tree-close" onClick={onClose}>{t("Close")}</button>
        </div>
      </div>
      {naming && (
        <HierarchyModal
          mode={naming}
          kind="tree"
          currentName={selected?.name ?? ""}
          initialName={naming === "new"
            ? uniqueHierarchyName(t("Tree"), templates)
            : naming === "duplicate" ? uniqueHierarchyName(t("{name} copy", { name: selected?.name ?? "" }), templates)
              : naming === "rename" ? selected?.name ?? "" : ""}
          takenNames={templates.map((h) => h.name)}
          onCancel={() => setNaming(null)}
          onConfirm={confirmNaming}
        />
      )}
    </div>
  );
}
