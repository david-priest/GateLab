// ApplyToTreeChoice.tsx — "Apply to: this tree / a new tree named [field]", shared by the dialogs
// that write gates into the workspace (Refine gates, the barcode import). With a new tree the
// dialog's result goes into a tree of its own, made current, and the tree in view is left as it
// is (David, 2026-12-16).

import { useId } from "react";
import { useI18n } from "./i18n";

export type ApplyToTree = "tree" | "new";

/**
 * Why a new tree cannot take the name, as Duplicate refuses one: empty, or another tree's name.
 * Null when it can, or when the result goes into this tree and the name is not used.
 */
export function newTreeNameRefusal(
  applyTo: ApplyToTree,
  name: string,
  treeNames: readonly string[],
  t: ReturnType<typeof useI18n>["t"],
): string | null {
  if (applyTo !== "new") return null;
  const trimmed = name.trim();
  if (!trimmed) return t("Name the new tree to apply.");
  if (treeNames.includes(trimmed)) return t("A tree is already named {name}: choose another name for the new one.", { name: trimmed });
  return null;
}

export function ApplyToTreeChoice({ applyTo, newTreeName, newTreeTitle, onApplyToChange, onNewTreeNameChange }: {
  applyTo: ApplyToTree;
  newTreeName: string;
  /** What a new tree means in this dialog, as the choice's tooltip. */
  newTreeTitle: string;
  onApplyToChange: (applyTo: ApplyToTree) => void;
  onNewTreeNameChange: (name: string) => void;
}) {
  const { t } = useI18n();
  const group = useId();
  return (
    <div className="gl-apply-to-tree" role="radiogroup" aria-label={t("Apply to:")}>
      <span>{t("Apply to:")}</span>
      <label>
        <input type="radio" name={group} checked={applyTo === "tree"} onChange={() => onApplyToChange("tree")} />
        {t("this tree")}
      </label>
      <label title={newTreeTitle}>
        <input type="radio" name={group} checked={applyTo === "new"} onChange={() => onApplyToChange("new")} />
        {t("a new tree named")}
      </label>
      <input
        type="text"
        className="gl-apply-to-tree-name"
        aria-label={t("Name of the new tree")}
        value={newTreeName}
        onChange={(e) => {
          onNewTreeNameChange(e.target.value);
          // Typing a name chooses a new tree.
          if (applyTo !== "new") onApplyToChange("new");
        }}
      />
    </div>
  );
}
