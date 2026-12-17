// gatingImport.ts -- applying a staged gating import (Gating-ML, FlowJo, FACSDiva, FACSChorus,
// Cytobank, a gating template) to the loaded files, outside App.tsx so it can be tested without
// mounting the application.
//
// planGatingImport reads the staged import, the loaded files and the core state, and returns the
// plan, or the refusal: every reason the import is refused is found here, before any file or the
// live tree changes. The plan holds each file's compensation as the import sets it, where the tree
// goes (the reducer actions, the switch to the live tree's template first) and what the result
// line says. It changes nothing. commitGatingImport carries the plan out through the effects App
// gives it: the checkpoint before a replace, the other files' compensation, the viewed file's
// compensation, layer and scales, then the tree and the message. A file whose compensation does
// not take part way puts every file already changed back as it was, before the live tree or the
// strategy changes, so a failed import leaves the workspace as it found it.

import { compareIdentity, identityKeywords } from "../engine/fileIdentity";
import type { SpilloverMatrix } from "../engine/fcs";
import type { FlowJoReference } from "../engine/flowjoCountCheck";
import {
  gatingMergeSpaceConflict,
  hasGatingStrategy,
  type GatingImportMode,
  type GatingImportTarget,
} from "../engine/gatingMerge";
import {
  restoreGatingMLScaleState,
  type GatingMLCompensationResolution,
  type GatingMLProfileResolution,
  type GatingMLResult,
} from "../engine/gatingml";
import { templateOf } from "../engine/groups";
import { describeDiffering, planOneTreeImport, sameStructure, tailorFilesToTree } from "../engine/oneTreeImport";
import type { Sample } from "../engine/sample";
import { templateNameFromOrigin, type TailoredFile } from "../engine/tailoredImport";
import type { PlainAction } from "../gating/gatingFor";
import type { CoreState } from "../store";
import type { GatingImportSourceKind } from "../ui/CrudModals";

/** A matrix a staged import carries for a file, as App's PendingGatingMLImport holds it. */
interface StagedSpillover {
  readonly matrix: SpilloverMatrix;
  readonly label: string;
  readonly replacesEmbedded: boolean;
  readonly differsFromEmbedded: boolean;
}

/**
 * What the apply step reads of a staged import (App.tsx's PendingGatingMLImport, which says what
 * each field means). Only these fields: the rest are the dialog's.
 */
export interface GatingImportPending {
  readonly result: GatingMLResult;
  readonly sourceKind?: GatingImportSourceKind;
  readonly compensation: GatingMLCompensationResolution;
  readonly siblingTrees?: readonly Readonly<{
    name: string;
    result: GatingMLResult;
    fileName?: string;
    entryId?: string | null;
    origin?: string;
    sampleId?: string;
    compensation?: GatingMLCompensationResolution;
    externalSpillover?: StagedSpillover | null;
  }>[];
  readonly primaryFileName?: string;
  readonly primaryEntryId?: string;
  readonly primaryOrigin?: string;
  readonly profileLayer?: GatingMLProfileResolution;
  readonly notes?: readonly string[];
  readonly unreadFiles?: readonly Readonly<{ name: string; entryId: string | null; reason?: "unreadable" | "unapplied" }>[];
  readonly followFiles?: readonly Readonly<{ name: string; entryId: string }>[];
  readonly cytobankTailoring?: readonly Readonly<{ fileName: string; entryId: string; result: GatingMLResult }>[];
  readonly sourceNote: string;
  readonly externalSpillover: (StagedSpillover & { readonly source: "workspace" | "gatingml" | "supplied" }) | null;
  readonly matrixChoice: "workspace" | "file";
  readonly missingMatrix?: Readonly<{ useFcs: boolean }>;
  readonly flowJoReferences?: readonly FlowJoReference[];
}

/** A loaded file, as the app's list of samples holds it. */
export interface GatingImportFile {
  readonly id: string;
  readonly name: string;
  readonly sample: Sample;
}

/** What the import is applied to, read when it is applied. */
export interface GatingImportContext {
  readonly mode: GatingImportMode;
  readonly target: GatingImportTarget;
  /** The viewed file. */
  readonly sample: Sample;
  readonly activeSampleId: string | null;
  /** The viewed file's name. */
  readonly fileName: string;
  readonly samples: readonly GatingImportFile[];
  /** The checked files: what "selected files" means. */
  readonly checkedSamples: readonly GatingImportFile[];
  readonly state: Pick<CoreState, "active_hierarchy_id" | "hierarchies" | "gates" | "gate_order" | "populations" | "root_population_id">;
  /** The live tree's name. */
  readonly activeHierarchyName: string;
  /** The tree a file is gated with. */
  readonly hierarchyOfFile: (fileId: string) => string;
  /** A loaded file as a message names it: told from another loaded file of its name, else its name. */
  readonly calledLoaded: (name: string, entryId: string | null | undefined) => string;
}

/** A matrix installed on a file before its compensation is set. */
export interface GatingImportInstall {
  readonly matrix: SpilloverMatrix;
  readonly label: string;
  readonly replaceEmbedded: boolean;
}

/** One file's compensation as the import sets it. */
export interface GatingImportSampleStep {
  readonly sample: Sample;
  /** The file as messages name it. */
  readonly name: string;
  readonly install: GatingImportInstall | null;
  /** Compensation on, off, or left as it is. */
  readonly compensation: boolean | null;
  /** Said when the compensation does not take. */
  readonly failure: string;
}

export interface GatingImportPlan {
  readonly context: GatingImportContext;
  readonly pending: GatingImportPending;
  /** The tree the import lands on: the live tree's template. */
  readonly activeId: string;
  readonly viewedName: string;
  readonly displayContextBeforeImport: string;
  /** Files with a tree of their own in this import, in order. */
  readonly siblings: readonly GatingImportSampleStep[];
  /** Loaded files that are the viewed file's own acquisition under another name, in order. */
  readonly copies: readonly GatingImportSampleStep[];
  /** The matrix installed on the viewed file, if any. */
  readonly primaryInstall: GatingImportInstall | null;
  /**
   * The reducer actions, in order: the switch to the live tree's template where a copy is live,
   * then the tree. An importGating action's clearHistory is decided by the commit, from whether
   * the viewed file's compensation or transforms changed.
   */
  readonly actions: readonly PlainAction[];
  readonly perFileSummary: string | null;
  readonly tailoredCount: number | null;
  /** Files a merge left on their own tailored copy of the tree. */
  readonly tailoringKept: number;
  readonly cytobankSummary: string;
  /** Trees of files that are not loaded. */
  readonly notImported: readonly string[];
}

export interface GatingImportRefusal {
  readonly refused: string;
}

/** What the commit changes outside the samples: App's dispatch and setters. */
export interface GatingImportEffects {
  readonly dispatch: (action: PlainAction) => void;
  /** Awaited before a replace; a rejection stops the import before any file changes. */
  readonly checkpointCurrentWorkspace: (reason: "before-gatingml-replace") => Promise<void>;
  readonly queueCheckpoint: (reason: "after-gatingml-import") => void;
  readonly setGlobalScales: (update: (current: Record<string, [number, number]>) => Record<string, [number, number]>) => void;
  readonly preserveScalesForContext: (context: string) => void;
  readonly bumpScales: () => void;
  readonly setXRange: (range: null) => void;
  readonly setYRange: (range: null) => void;
  readonly setPendingGatingMlImport: (pending: null) => void;
  readonly setError: (message: string | null) => void;
  readonly setImportMsg: (message: string) => void;
  readonly setFlowJoReferences: (references: readonly FlowJoReference[]) => void;
}

/**
 * A file holding a matrix applied in the Compensation tab cannot also be compensated with the
 * file's or the workspace's matrix (Sample.setCompensation refuses beside a profile layer).
 * Whether the import should give up that layer or keep it is not decided here, so the import
 * is refused, naming the file: the viewed file and the files with trees of their own before
 * anything changes, a copy of the viewed file before its own matrix is touched.
 */
function besideProfileLayer(target: Sample, name: string, pendingImport: GatingImportPending): string | null {
  const status = target.compensatedLayerStatus();
  if (status.state === "missing" || status.metadata.runtimeIdentity !== "profile") return null;
  return `${name} holds a compensation matrix applied in the Compensation tab, and these gates are drawn on the spillover matrix ${pendingImport.externalSpillover ? "the imported workspace names" : "the FCS file carries"}. The import does not replace one compensation with the other, so the gating strategy was not imported. Remove the matrix in the Compensation tab to import these gates on that compensation.`;
}

/**
 * What applying a staged import would do, or why it is refused. Reads the samples and the state;
 * changes nothing.
 */
export function planGatingImport(pendingImport: GatingImportPending, context: GatingImportContext): GatingImportPlan | GatingImportRefusal {
  try {
    return planSteps(pendingImport, context);
  } catch (e) {
    return { refused: e instanceof Error ? e.message : String(e) };
  }
}

function planSteps(pendingImport: GatingImportPending, context: GatingImportContext): GatingImportPlan {
  const { mode, target, sample, activeSampleId, fileName, samples, checkedSamples, state, calledLoaded, hierarchyOfFile } = context;
  // A tree lands on a group's template, never on a file's copy: the reducer drops a structural
  // change to a locked copy without a word, and a plain click on a file makes its copy the live
  // tree. So the live tree's template becomes live first, and the actions below land there. The
  // switch is the plan's first action, so a refused or failed import leaves the live tree alone.
  const activeId = templateOf(state.active_hierarchy_id, state.hierarchies)?.id ?? state.active_hierarchy_id;
  const refuseBesideProfileLayer = (target: Sample, name: string) => {
    const why = besideProfileLayer(target, name, pendingImport);
    if (why) throw new Error(why);
  };
  const viewedName = calledLoaded(fileName, activeSampleId);
  const res = pendingImport.result;
  const comp = pendingImport.compensation;
  const displayContextBeforeImport = sample.workspaceScaleContextKey;
  const existingStrategy = state.root_population_id !== null && hasGatingStrategy({
    gates: state.gates,
    populations: state.populations,
    root_population_id: state.root_population_id,
  });
  const mergeBlockedReason = gatingMergeSpaceConflict({
    hasExistingStrategy: existingStrategy,
    isFlow: sample.instrument === "flow",
    currentCompensation: sample.compensationEnabled,
    importedCompensationTarget: comp.target,
    currentCytofCofactor: sample.arcsinhCofactor,
    importedCytofCofactor: res.cytof_cofactor,
  });
  if (mode === "merge" && mergeBlockedReason) throw new Error(mergeBlockedReason);
  if (comp.target === true) refuseBesideProfileLayer(sample, viewedName);
  for (const tree of pendingImport.siblingTrees ?? []) {
    if (!tree.sampleId || tree.compensation?.target !== true) continue;
    const entry = samples.find((e) => e.id === tree.sampleId);
    if (entry) refuseBesideProfileLayer(entry.sample, calledLoaded(entry.name, entry.id));
  }
  // Every tree drawn on another loaded file gets the same decision applied to ITS sample,
  // and first: a file whose hierarchy was imported while it stayed on its original layer
  // evaluated every fluorescence gate on uncompensated values. Done before the primary is
  // touched, so a file whose matrix cannot be applied aborts the import with nothing changed.
  const siblingSteps: GatingImportSampleStep[] = [];
  for (const tree of pendingImport.siblingTrees ?? []) {
    if (!tree.sampleId || !tree.compensation) continue;
    const entry = samples.find((e) => e.id === tree.sampleId);
    if (!entry) continue;
    const own = tree.compensation;
    siblingSteps.push({
      sample: entry.sample,
      name: calledLoaded(entry.name, entry.id),
      install: (
        own.target === true &&
        tree.externalSpillover &&
        !(tree.externalSpillover.differsFromEmbedded && pendingImport.matrixChoice === "file")
      )
        ? { matrix: tree.externalSpillover.matrix, label: tree.externalSpillover.label, replaceEmbedded: tree.externalSpillover.replacesEmbedded }
        : null,
      compensation: own.target,
      failure: `The spillover matrix could not be applied to ${entry.name}, so the gating strategy was not imported.`,
    });
  }
  // A loaded file that is the viewed file's own acquisition under another name (its identity
  // keywords confirmed, its events as many) and has no tree of its own in this import follows
  // the viewed file's tree, and takes its compensation too: the matrix it is installed with
  // and the layer. It stayed on its original layer, its fluorescence gates evaluated on
  // uncompensated values, while the result said "applied to all 2 files · FCS compensation
  // enabled" (#343's round-4 verifier, FR-FCM-Z2V4 F_022 and a copy: 863 against 770 and
  // FlowJo's 771), on every route that imports one tree: onto a loaded file with only its copy
  // beside it, the open dialog with a file and its copy, and "One hierarchy per file" cleared.
  const ownTree = new Set<string>([
    ...(activeSampleId ? [activeSampleId] : []),
    ...(pendingImport.siblingTrees ?? []).flatMap((tree) => [tree.sampleId, tree.entryId]).filter((id): id is string => !!id),
  ]);
  const viewedIdentity = identityKeywords(sample.fcs.keywords);
  const copiesOfViewed = samples.filter((entry) =>
    !ownTree.has(entry.id) &&
    entry.sample.instrument === sample.instrument &&
    entry.sample.fcs.nEvents === sample.fcs.nEvents &&
    compareIdentity(viewedIdentity, identityKeywords(entry.sample.fcs.keywords)).verdict === "confirmed");
  for (const entry of copiesOfViewed) {
    if (comp.target === true) refuseBesideProfileLayer(entry.sample, calledLoaded(entry.name, entry.id));
  }
  // The layer the gates were drawn on, where the file holds it (resolveGatingMLProfile), is made
  // active once the viewed file's compensation is set: off, or left as it is while the file is on
  // Original (on, the file is on its compensated layer and nothing is made active). The profile
  // must still be installed for that.
  if (
    pendingImport.profileLayer?.action === "activate" &&
    (comp.target === false || (comp.target === null && sample.activeLayer !== "compensated"))
  ) {
    const hash = pendingImport.profileLayer.record.profile.profile_hash;
    const status = sample.compensatedLayerStatus();
    if (status.state !== "ready" || status.metadata.runtimeIdentity !== "profile" || status.metadata.profileHash !== hash) {
      throw new Error("The compensation profile these gates were drawn on is no longer installed on this file, so the gating strategy was not imported.");
    }
  }
  const copySteps: GatingImportSampleStep[] = copiesOfViewed.map((entry) => {
    const target = entry.sample;
    return {
      sample: target,
      name: calledLoaded(entry.name, entry.id),
      install: (
        comp.target === true &&
        pendingImport.externalSpillover &&
        !(pendingImport.externalSpillover.differsFromEmbedded && pendingImport.matrixChoice === "file")
      )
        ? { matrix: pendingImport.externalSpillover.matrix, label: pendingImport.externalSpillover.label, replaceEmbedded: target.spillover !== null }
        : null,
      compensation: comp.target,
      failure: `The spillover matrix could not be applied to ${calledLoaded(entry.name, entry.id)}, a copy of the viewed file, so the gating strategy was not imported.`,
    };
  });
  // Installed only once the import is going ahead. It rewrites every fluorescence value,
  // so it must not happen while the confirmation dialog can still be dismissed.
  const primaryInstall = (
    comp.target === true &&
    pendingImport.externalSpillover &&
    // Declining the workspace's matrix leaves the file's in place, which needs no install.
    !(pendingImport.externalSpillover.differsFromEmbedded && pendingImport.matrixChoice === "file")
  )
    ? { matrix: pendingImport.externalSpillover.matrix, label: pendingImport.externalSpillover.label, replaceEmbedded: pendingImport.externalSpillover.replacesEmbedded }
    : null;

  const actions: PlainAction[] = [];
  if (activeId !== state.active_hierarchy_id) actions.push({ type: "switchHierarchy", id: activeId });
  const siblings = pendingImport.siblingTrees ?? [];
  // Which hierarchy each FCS belongs to, when the workspace was imported one hierarchy per
  // file. Collected as the hierarchies are created, because the id is only known here.
  const assignments: Record<string, string> = {};
  // Each tree goes on the loaded entry the open paired it with, by id; a file name can be
  // carried by two loaded files, and the first of them was not necessarily the one.
  const loadedId = (id: string | null | undefined): string | null =>
    id && samples.some((entry) => entry.id === id) ? id : null;
  // Per-file import, the way FlowJo means it: files whose strategies share a STRUCTURE
  // (populations and gate identities, geometry aside) share one template hierarchy, and
  // every file gets a file-owned, structure-locked copy of it carrying its own tailored
  // coordinates, with provenance back to the template's gates. A file whose structure
  // differs starts a template of its own. Each sample as its own unlinked hierarchy plus a
  // copy on top doubled the hierarchies and lost the fact that they were one tree.
  const perFileFiles: TailoredFile[] = [];
  const primaryId = pendingImport.primaryFileName ? loadedId(pendingImport.primaryEntryId) : null;
  // Each file's channels by the detector ($PnN) they read, so its gates are matched with the
  // tree's by detector: two samples of one workspace can label a detector differently, and a
  // file whose labels differed from the tree's file lost its own gates on them.
  const detectorsOf = (id: string): Record<string, string> | undefined => {
    const entry = samples.find((e) => e.id === id);
    return entry ? Object.fromEntries(entry.sample.channels.map((c) => [c.key, c.pnn])) : undefined;
  };
  if (pendingImport.primaryFileName && primaryId) {
    perFileFiles.push({ fileId: primaryId, fileName: pendingImport.primaryFileName, tree: res, origin: pendingImport.primaryOrigin ?? null, detectors: detectorsOf(primaryId) });
  }
  if (pendingImport.primaryFileName) {
    for (const tree of siblings) {
      const id = tree.fileName ? loadedId(tree.entryId) : null;
      if (id && tree.fileName) perFileFiles.push({ fileId: id, fileName: tree.fileName, tree: tree.result, origin: tree.origin ?? null, detectors: detectorsOf(id) });
    }
  }
  // Found files whose own strategy could not be read, and files no sample is: they follow
  // the tree, and are counted.
  const unreadIds = (pendingImport.unreadFiles ?? []).flatMap(({ name, entryId, reason }) => {
    const id = loadedId(entryId);
    return id && !perFileFiles.some((f) => f.fileId === id) ? [{ id, name, reason: reason ?? "unreadable" }] : [];
  });
  const followIds = (pendingImport.followFiles ?? []).flatMap(({ name, entryId }) => {
    const id = loadedId(entryId);
    return id && !perFileFiles.some((f) => f.fileId === id) && !unreadIds.some((u) => u.id === id) ? [{ id, name }] : [];
  });
  let perFileSummary: string | null = null;
  let tailoredCount: number | null = null;
  /** Files a merge left on their own tailored copy of the tree. */
  let tailoringKept = 0;
  let cytobankSummary = "";
  const notImported = siblings.filter((tree) => !tree.fileName || !loadedId(tree.entryId)).map((tree) => tree.name);
  // A per-file import is laid out as one: also when one file is left to give the tree, the
  // others' strategies unreadable -- they are then named as following it, not lost under
  // "applied to all N files".
  if (pendingImport.primaryFileName && perFileFiles.length > 0 && (perFileFiles.length > 1 || unreadIds.length > 0) && mode === "replace") {
    // One tree, tailored per file: the primary's strategy is the tree, and every other file
    // gets it with its own coordinates on the gates they share. Files whose strategy differs
    // in structure are reported by name with what was dropped and what follows the tree.
    const plan = planOneTreeImport(perFileFiles, {
      templateId: activeId, leadFileId: primaryId, existing: state.hierarchies,
      name: (lead) => templateNameFromOrigin({ key: "", lead, files: perFileFiles }, "Imported strategy"),
    });
    const name = plan.template.name;
    // Files whose own gates stay on channels the tree's file labels otherwise, or are drawn as
    // another kind: matched with the tree by detector, they keep their own, and so their copy
    // is out of step with the tree -- edits to it do not reach them -- which is said, not left
    // to be found.
    const ownLabels = plan.copies.filter((copy) => Object.entries(copy.source_gate_ids ?? {}).some(([own, source]) => {
      const a = copy.gates[own], b = plan.template.tree.gates[source];
      return !!a && !!b && (a.x_channel !== b.x_channel || a.y_channel !== b.y_channel || a.gate_type !== b.gate_type);
    })).map((copy) => {
      const f = perFileFiles.find((x) => x.fileId === copy.owner_sample_id);
      return f ? calledLoaded(f.fileName, f.fileId) : "";
    }).filter(Boolean);
    // Other files whose own matrix differs from their sample's: settled by the dialog's answer.
    const matrixFiles = siblings.filter((tree) => tree.sampleId && tree.externalSpillover?.differsFromEmbedded && tree.compensation?.target === true)
      .map((tree) => calledLoaded(tree.fileName ?? tree.name, tree.entryId));
    // Files named as the other messages name them: told from another loaded file of their name.
    const leadName = calledLoaded(plan.lead.fileName, plan.lead.fileId);
    const differing = plan.differing.map((d) => ({ ...d, fileName: calledLoaded(d.fileName, d.fileId) }));
    actions.push({
      type: "importGating",
      gates: plan.template.tree.gates,
      gate_order: plan.template.tree.gate_order,
      populations: plan.template.tree.populations,
      root_population_id: plan.template.tree.root_population_id,
      mode: "replace",
      clearHistory: false,
    });
    actions.push({ type: "renameHierarchy", id: activeId, name });
    // A file whose strategy could not be read follows the tree, whatever it followed before,
    // and is counted with the files that follow it: the line used to count only the files
    // it could read, and disagreed with the tree's own summary.
    // So does a file the open loaded that no sample in the workspace is: it has no strategy of
    // its own to tailor, and the result names it (the source note says why).
    const assignments = {
      ...plan.assignments,
      ...Object.fromEntries([...unreadIds, ...followIds].map((u) => [u.id, activeId])),
    };
    if (plan.copies.length) actions.push({ type: "addHierarchyCopies", copies: plan.copies, activeHierarchyId: activeId, assignments });
    else actions.push({ type: "assignFileHierarchies", assignments });
    const unread = unreadIds.length;
    const follow = followIds.length;
    // A FACSDiva or FACSChorus experiment is not a workspace.
    const asInSource = pendingImport.sourceKind === "flowjo" ? " as in the workspace"
      : pendingImport.sourceKind === "diva" || pendingImport.sourceKind === "chorus" ? " as in the experiment" : "";
    const unreadOf = (reason: "unreadable" | "unapplied") => unreadIds.filter((u) => u.reason === reason);
    const said = (list: readonly { id: string; name: string }[], why: (one: boolean) => string) => list.length
      ? ` ${list.map((u) => calledLoaded(u.name, u.id)).join(", ")} ${list.length === 1 ? "follows" : "follow"} it without tailoring: ${why(list.length === 1)}.`
      : "";
    // The files that follow with no tree of their own are counted here and named once, with
    // why, in the source note: named here too, with another reason, they read as two claims.
    perFileSummary =
      `Imported one tree, "${name}", from ${leadName} for ${perFileFiles.length + unread + follow} files: ` +
      `${plan.following + unread + follow} ${plan.following + unread + follow === 1 ? "follows" : "follow"} it${unread || follow ? "" : asInSource}, ${plan.copies.length} tailored.` +
      said(unreadOf("unreadable"), (one) => `${one ? "its strategy" : "their strategies"} could not be read`) +
      said(unreadOf("unapplied"), (one) => `${one ? "its tree" : "their trees"} could not be applied to ${one ? "it" : "them"}`) +
      (differing.length
        ? ` ${differing.length} file${differing.length === 1 ? "" : "s"} carried a different tree: ${describeDiffering(differing)}.`
        : "") +
      (ownLabels.length
        ? ` ${ownLabels.join(", ")} ${ownLabels.length === 1 ? "labels" : "label"} a detector differently from ${leadName}, ` +
          `or ${ownLabels.length === 1 ? "draws" : "draw"} a gate as another kind, and ${ownLabels.length === 1 ? "keeps its own" : "keep their own"} there; ` +
          `edits to the tree do not reach ${ownLabels.length === 1 ? "that file" : "those files"}.`
        : "") +
      (matrixFiles.length
        ? ` ${matrixFiles.join(", ")} ${matrixFiles.length === 1 ? "carries" : "carry"} a matrix that differs from ${matrixFiles.length === 1 ? "its" : "their"} sample's in the workspace; ` +
          `${pendingImport.matrixChoice === "file" ? "the file's own" : "the workspace's"} was used, as chosen.`
        : "");
  } else if (target !== "all" && samples.length > 1 && state.root_population_id) {
    // The selected files, or the viewed file, take the imported coordinates as tailoring of
    // the tree they already follow. That needs the tree's structure; the dialog only offers
    // it then, and this is the same check.
    const current = { gates: state.gates, gate_order: state.gate_order, populations: state.populations, root_population_id: state.root_population_id };
    if (!sameStructure(current, res)) {
      throw new Error("The imported tree differs in structure from the current tree, so it cannot tailor files. Import it for all files to replace the tree, or open it in a new workspace.");
    }
    const targetIds = target === "viewed" ? (activeSampleId ? [activeSampleId] : []) : checkedSamples.map((entry) => entry.id);
    const files: TailoredFile[] = targetIds.flatMap((id) => {
      const entry = samples.find((candidate) => candidate.id === id);
      return entry ? [{ fileId: id, fileName: entry.name, tree: res }] : [];
    });
    const tailoring = tailorFilesToTree({ id: activeId, name: context.activeHierarchyName, tree: current }, files, state.hierarchies, new Set(targetIds));
    // The tree stays live: the viewed file's tailoring shows on its gates (viewedGates).
    if (tailoring.copies.length) actions.push({ type: "addHierarchyCopies", copies: tailoring.copies, activeHierarchyId: activeId, assignments: tailoring.assignments });
    else if (Object.keys(tailoring.assignments).length) actions.push({ type: "assignFileHierarchies", assignments: tailoring.assignments });
    tailoredCount = tailoring.copies.length;
  } else {
    actions.push({
      type: "importGating",
      gates: res.gates,
      gate_order: res.gate_order,
      populations: res.populations,
      root_population_id: res.root_population_id,
      mode,
      clearHistory: false,
    });
    // Every file follows the tree; a copy a file had is dropped with the move, as the dialog
    // said -- when the tree is replaced. A merge keeps the tree, so a file already tailored to
    // it keeps its copy, which the merge's new gates reach like any edit to the tree: moving
    // it back onto the tree threw away the per-file geometry an earlier import had given it,
    // and it drifted to another sample's.
    const followsTree = (fileId: string): boolean => {
      let id: string | undefined = hierarchyOfFile(fileId);
      const seen = new Set<string>();
      while (id && !seen.has(id)) {
        if (id === activeId) return true;
        seen.add(id);
        id = state.hierarchies.find((h) => h.id === id)?.source_hierarchy_id ?? undefined;
      }
      return false;
    };
    for (const entry of samples) {
      if (mode === "merge" && followsTree(entry.id)) {
        if (hierarchyOfFile(entry.id) !== activeId) tailoringKept += 1;
        continue;
      }
      assignments[entry.id] = activeId;
    }
    // ...except that a file Cytobank tailored gates for takes them, as its own tailoring of the
    // tree, and no other file does.
    const cytobankFiles: TailoredFile[] = mode === "replace"
      ? (pendingImport.cytobankTailoring ?? []).flatMap((c) => loadedId(c.entryId) ? [{ fileId: c.entryId, fileName: c.fileName, tree: c.result }] : [])
      : [];
    const cytobankPlan = cytobankFiles.length
      ? tailorFilesToTree(
          { id: activeId, name: context.activeHierarchyName, tree: { gates: res.gates, gate_order: res.gate_order, populations: res.populations, root_population_id: res.root_population_id } },
          cytobankFiles, state.hierarchies, new Set(cytobankFiles.filter((f) => sameStructure(f.tree, res)).map((f) => f.fileId)))
      : null;
    if (cytobankPlan) {
      Object.assign(assignments, cytobankPlan.assignments);
      const tailoredNames = cytobankPlan.copies.map((c) => samples.find((e) => e.id === c.owner_sample_id)?.name ?? "").filter(Boolean);
      cytobankSummary = tailoredNames.length
        ? ` · Cytobank's tailored gates applied to ${tailoredNames.length === 1 ? "the file" : `the ${tailoredNames.length} files`} they were tailored for: ${tailoredNames.join(", ")}`
        : "";
    } else if ((pendingImport.cytobankTailoring ?? []).length && mode !== "replace") {
      cytobankSummary = " · Cytobank's per-file tailoring was not applied: it applies when the tree is replaced, not merged";
    }
    if (cytobankPlan?.copies.length) {
      actions.push({ type: "addHierarchyCopies", copies: cytobankPlan.copies, activeHierarchyId: activeId, assignments });
    } else if (Object.keys(assignments).length) {
      actions.push({ type: "assignFileHierarchies", assignments });
    }
  }
  return {
    context,
    pending: pendingImport,
    activeId,
    viewedName,
    displayContextBeforeImport,
    siblings: siblingSteps,
    copies: copySteps,
    primaryInstall,
    actions,
    perFileSummary,
    tailoredCount,
    tailoringKept,
    cytobankSummary,
    notImported,
  };
}

/**
 * Carry a plan out. Every sample whose spillover the import touches is recorded with its state
 * before (matrix, compensation and the active layer); a failure while the files are being set
 * puts every one of them back, and the live tree and the strategy are changed only after every
 * file has been set. Nothing after that can refuse.
 */
export async function commitGatingImport(plan: GatingImportPlan, effects: GatingImportEffects): Promise<void> {
  const { pending: pendingImport, context, viewedName } = plan;
  const { mode, target, sample, fileName, samples, calledLoaded } = context;
  const { dispatch, setXRange, setYRange } = effects;
  // Every sample whose spillover this import touches, with its state before. A failure after
  // a matrix had been installed used to leave that matrix in place with no strategy to go
  // with it; until the strategy is committed, a failure puts every sample back.
  // The viewed file's display transforms too, which restoreGatingMLScaleState sets channel by
  // channel and could leave half set if it threw (Sample.displayTransformSnapshot).
  const touched: {
    sample: Sample;
    name: string;
    snapshot: ReturnType<Sample["spilloverSnapshot"]>;
    transforms?: ReturnType<Sample["displayTransformSnapshot"]>;
  }[] = [];
  let committed = false;
  try {
    const res = pendingImport.result;
    const comp = pendingImport.compensation;
    if (mode === "replace") {
      // Replacing the hierarchy is destructive; merge mode retains the current strategy.
      await effects.checkpointCurrentWorkspace("before-gatingml-replace");
    }
    for (const step of plan.siblings) {
      const target = step.sample;
      touched.push({ sample: target, name: step.name, snapshot: target.spilloverSnapshot() });
      if (step.install) {
        target.installExternalSpillover(
          step.install.matrix,
          step.install.label,
          { replaceEmbedded: step.install.replaceEmbedded },
        );
      }
      if (step.compensation !== null) {
        target.setCompensation(step.compensation);
        if (target.compensationEnabled !== step.compensation) {
          throw new Error(step.failure);
        }
      }
    }
    for (const step of plan.copies) {
      const target = step.sample;
      touched.push({ sample: target, name: step.name, snapshot: target.spilloverSnapshot() });
      if (step.install) {
        target.installExternalSpillover(
          step.install.matrix,
          step.install.label,
          { replaceEmbedded: step.install.replaceEmbedded },
        );
      }
      if (step.compensation !== null) {
        target.setCompensation(step.compensation);
        if (target.compensationEnabled !== step.compensation) {
          throw new Error(step.failure);
        }
      }
    }
    // Installed only now that the import is going ahead. It rewrites every fluorescence value,
    // so it must not happen while the confirmation dialog can still be dismissed.
    touched.push({ sample, name: viewedName, snapshot: sample.spilloverSnapshot(), transforms: sample.displayTransformSnapshot() });
    if (plan.primaryInstall) {
      sample.installExternalSpillover(
        plan.primaryInstall.matrix,
        plan.primaryInstall.label,
        { replaceEmbedded: plan.primaryInstall.replaceEmbedded },
      );
    }

    const compensationChanged = comp.target !== null && sample.compensationEnabled !== comp.target;
    if (comp.target !== null) {
      sample.setCompensation(comp.target);
      if (sample.compensationEnabled !== comp.target) {
        throw new Error("The FCS spillover matrix could not be applied, so the gating strategy was not imported.");
      }
      setXRange(null);
      setYRange(null);
    }
    // The layer the gates were drawn on, where the file holds it (resolveGatingMLProfile). The plan
    // refused an import whose profile is not installed; checked again, as setActiveLayer would.
    const profileActivated = pendingImport.profileLayer?.action === "activate" && sample.activeLayer !== "compensated";
    if (profileActivated) {
      const hash = pendingImport.profileLayer!.record.profile.profile_hash;
      const status = sample.compensatedLayerStatus();
      if (status.state !== "ready" || status.metadata.runtimeIdentity !== "profile" || status.metadata.profileHash !== hash) {
        throw new Error("The compensation profile these gates were drawn on is no longer installed on this file, so the gating strategy was not imported.");
      }
      sample.setActiveLayer("compensated");
      setXRange(null);
      setYRange(null);
    }
    // v3 scale metadata carries axis endpoints in compensated linear space. Restore transforms
    // first, then map those endpoints into GateLab's own display coordinates. Legacy lo/hi are
    // deliberately not applied because GateLabR/flowCore uses a different logicle display scale.
    const restoredScales = restoreGatingMLScaleState(sample, res.scales);
    const restoredRanges = Object.keys(restoredScales.ranges).length;
    if (restoredRanges) {
      const targetContext = sample.workspaceScaleContextKey;
      const contextChanged = targetContext !== plan.displayContextBeforeImport;
      if (contextChanged) effects.preserveScalesForContext(targetContext);
      effects.setGlobalScales((current) => contextChanged
        ? { ...restoredScales.ranges }
        : { ...current, ...restoredScales.ranges });
    }
    if (restoredScales.transformsChanged || restoredRanges) {
      setXRange(null);
      setYRange(null);
      effects.bumpScales();
    }
    committed = true;
    effects.queueCheckpoint("after-gatingml-import");
    const siblings = pendingImport.siblingTrees ?? [];
    for (const action of plan.actions) {
      dispatch(action.type === "importGating"
        ? { ...action, clearHistory: compensationChanged || restoredScales.transformsChanged }
        : action);
    }
    const { perFileSummary, tailoredCount, tailoringKept, cytobankSummary, notImported } = plan;
    effects.setPendingGatingMlImport(null);
    const said = [...res.warnings, ...(pendingImport.notes ?? [])];
    effects.setError(said.length ? said.join("\n") : null);
    // Where one tree is applied to every file, the files it is applied to whose compensation is
    // not what the import set on the viewed file: another sample following by choice, or a file
    // no sample is, keeps its own layer, and is named rather than covered by "FCS compensation
    // enabled" said once for them all.
    const layerDiffers = perFileSummary || tailoredCount !== null || samples.length < 2 || comp.target === null
      ? []
      : samples.filter((entry) => entry.sample.instrument === "flow" && entry.sample.compensationEnabled !== comp.target)
        .map((entry) => calledLoaded(entry.name, entry.id));
    const layerNote = layerDiffers.length
      ? (comp.target === true
          ? ` on ${samples.length - layerDiffers.length} of ${samples.length} files; ${layerDiffers.join(", ")} ${layerDiffers.length === 1 ? "is" : "are"} not compensated`
          : `; ${layerDiffers.join(", ")} ${layerDiffers.length === 1 ? "is" : "are"} still compensated`)
      : "";
    effects.setImportMsg(perFileSummary
      ? perFileSummary +
        (comp.target === true ? " FCS compensation enabled." : "") +
        (comp.target === false ? " Compensation disabled." : "") +
        pendingImport.sourceNote
      :
      `${mode === "merge" ? "Merged" : "Imported"} ${res.n_gates_imported} gates, ${res.n_pops_imported} populations` +
        (tailoredCount !== null
          ? (target === "viewed"
              ? ` · as ${fileName}'s tailoring${tailoredCount ? "" : " (same coordinates as the tree, so nothing is tailored)"}`
              : ` · as tailoring for the ${context.checkedSamples.length} selected file${context.checkedSamples.length === 1 ? "" : "s"} (${tailoredCount} tailored)`)
          : samples.length > 1
            ? mode === "merge"
              ? ` · merged into the tree all ${samples.length} files follow` +
                (tailoringKept ? `; ${tailoringKept === 1 ? "the file" : `the ${tailoringKept} files`} tailored to it keep${tailoringKept === 1 ? "s its" : " their"} tailoring` : "")
              : ` · applied to all ${samples.length} files`
            : "") +
        (tailoredCount !== null ? "" : mode === "merge" ? " · existing strategy retained" : " · current strategy replaced") +
        (comp.target === true
          ? (pendingImport.externalSpillover?.source === "supplied"
              ? ` · compensation enabled with the matrix from ${pendingImport.externalSpillover.label}`
              : pendingImport.missingMatrix?.useFcs
                ? " · compensation enabled with this FCS file's own matrix, chosen in place of the one the gates were drawn under"
                : " · FCS compensation enabled") + layerNote
          : "") +
        (comp.target === false ? ` · compensation disabled${layerNote}` : "") +
        (profileActivated ? " · the compensation profile the gates were drawn on made active" : "") +
        (pendingImport.profileLayer?.action === "absent" ? " · drawn on a compensation profile this file is not compensated with" : "") +
        (siblings.filter((tree) => tree.sampleId && tree.compensation?.target === true).length
          ? ` · compensation applied to ${siblings.filter((tree) => tree.sampleId && tree.compensation?.target === true).length} further file(s)`
          : "") +
        // Files, named as files: this sat under a tree heading, as though they were trees.
        (siblings.length && mode === "merge"
          ? ` · only ${pendingImport.primaryFileName ?? fileName}'s tree was merged; the trees of ${siblings.map((tree) => tree.fileName ?? tree.name).join(", ")} were not imported`
          : notImported.length
            ? ` · the trees of ${notImported.join(", ")} were not imported: ${notImported.length === 1 ? "that file is" : "those files are"} not loaded`
            : "") +
        (res.skipped_channels.length
          ? ` · skipped channels: ${res.skipped_channels.join(", ")}`
          : "") +
        (res.warnings.length ? ` · ${res.warnings.length} population${res.warnings.length === 1 ? "" : "s"} not imported, each named in the warning` : "") +
        cytobankSummary +
        pendingImport.sourceNote,
    );
    // What FlowJo counted, where this import came from a FlowJo workspace; none otherwise, so a
    // later import of another kind does not leave an earlier one's counts to be compared.
    effects.setFlowJoReferences(pendingImport.flowJoReferences ?? []);
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    // Each file is put back on its own: one that cannot be no longer stops the rest, and is
    // named. A throw here used to escape the handler, leaving the files after it unrestored
    // and no message at all.
    const notRestored: string[] = [];
    if (!committed) {
      for (const t0 of touched.reverse()) {
        try {
          // The transforms first: they were set after the compensation, and a cofactor put back
          // can bring back the layer the compensation restore then checks.
          if (t0.transforms) t0.sample.restoreDisplayTransforms(t0.transforms);
          t0.sample.restoreSpillover(t0.snapshot);
        } catch (restoreError) {
          notRestored.push(`${t0.name} could not be put back as it was: ${restoreError instanceof Error ? restoreError.message : String(restoreError)}`);
        }
      }
      if (touched.length) {
        setXRange(null);
        setYRange(null);
      }
    }
    effects.setError([why, ...notRestored].join("\n"));
  }
}
