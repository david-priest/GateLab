// HierarchyModal.tsx — name a new or duplicated population hierarchy, rename the active one,
// or confirm deleting it. Each hierarchy owns its gates: deleting one takes its gates with it,
// and duplicating one copies them. The tree manager names and deletes its trees with it (kind "tree").

import { useState } from "react";
import { useI18n } from "./i18n";
import { ModalEscape } from "./useModalEscape";

export type HierarchyModalMode = "new" | "duplicate" | "rename" | "delete";

export function HierarchyModal({
  mode,
  kind = "hierarchy",
  currentName,
  initialName,
  takenNames,
  onCancel,
  onConfirm,
}: {
  mode: HierarchyModalMode;
  /** What is being named: a hierarchy, a group of files, or one of the workspace's trees (the tree manager). */
  kind?: "hierarchy" | "group" | "tree";
  /** Name of the active hierarchy (the one renamed, duplicated or deleted). */
  currentName: string;
  initialName: string;
  takenNames: readonly string[];
  onCancel: () => void;
  onConfirm: (name: string) => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState(initialName);
  const trimmed = name.trim();
  const clash = mode !== "delete" && takenNames.some((n) => n === trimmed && n !== (mode === "rename" ? currentName : ""));
  const title = kind === "group"
    ? (mode === "new" ? t("New group") : mode === "rename" ? t("Rename group") : t("Delete group"))
    : kind === "tree"
      ? (mode === "new" ? t("New tree") : mode === "duplicate" ? t("Duplicate tree") : mode === "rename" ? t("Rename tree") : t("Delete tree"))
    : mode === "new" ? t("New hierarchy")
      : mode === "duplicate" ? t("Duplicate hierarchy")
        : mode === "rename" ? t("Rename hierarchy")
          : t("Delete hierarchy");
  const canConfirm = mode === "delete" || (trimmed.length > 0 && !clash);
  return (
    <div className="gl-modal-backdrop">
      <ModalEscape onClose={onCancel} />
      <div className="gl-modal" style={{ maxWidth: 460 }}>
        <div className="gl-modal-title">{title}</div>
        {mode === "delete" ? (
          <div className="gl-modal-note">
            {kind === "group"
              ? t("Delete the group \"{name}\"? Its files follow the tree again, their own tailoring kept. This can be undone.", { name: currentName })
              : kind === "tree"
                ? t("Delete the tree \"{name}\"? Its populations and gates go with it, and so does every file's tailoring of it. This can be undone.", { name: currentName })
                : t("Delete the hierarchy \"{name}\" with its populations and gates? This can be undone.", { name: currentName })}
          </div>
        ) : (
          <>
            <div className="gl-modal-note">
              {kind === "group" && mode === "new"
                ? t("The selected files join it and follow the tree's gates. To tailor a gate for every file in the group, choose Tailor for the group from the gate's ⋯ menu, then drag it.")
                : kind === "tree" && mode === "new"
                ? t("A new tree starts with All events only. It is added beside the current tree and does not become current.")
                : kind === "tree" && mode === "duplicate"
                ? t("The copy holds the same populations and gates, and each file's tailoring of them, under its own name. It does not become current.")
                : mode === "new"
                ? t("A new hierarchy starts with only All Events and no gates of its own.")
                : mode === "duplicate"
                  ? t("The copy holds the same populations over its own copy of every gate, under its own name.", { name: currentName })
                  : t("Rename \"{name}\".", { name: currentName })}
            </div>
            <label className="gl-modal-field">
              <span>{t("Name")}</span>
              <input
                autoFocus
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && canConfirm) onConfirm(trimmed);
                }}
              />
            </label>
            {clash && <div className="gl-modal-warning" role="alert">{kind === "group" ? t("Another group already has that name.") : kind === "tree" ? t("Another tree already has that name.") : t("Another hierarchy already has that name.")}</div>}
          </>
        )}
        <div className="gl-modal-actions">
          <button className="gl-btn-ghost" onClick={onCancel}>{t("Cancel")}</button>
          <button className={mode === "delete" ? "gl-btn gl-btn-danger" : "gl-btn"} disabled={!canConfirm} onClick={() => onConfirm(trimmed)}>
            {mode === "delete" ? t("Delete") : mode === "rename" ? t("Rename") : t("Create")}
          </button>
        </div>
      </div>
    </div>
  );
}
