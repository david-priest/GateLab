// hostedRestore.ts — what the reopened object and its saved workspace each decide when GateLab
// opens on an SCE again: which sample ids the saved views meant, which sample metadata the object
// supplies and which only the workspace held, and which channel names are the object's.

import type { WorkspaceFile } from "./engine/workspace";
import type { WorkspaceFileV3 } from "./engine/workspaceV3";
import { SAMPLE_ID_FIELD, type MetadataColumn } from "./engine/metadata";

interface HostedSampleRef {
  readonly id: string;
  readonly label: string;
}

/**
 * The saved sample ids that now have other ids, each to the id its sample has in the reopened
 * object. The pairing is the hosted restore's own (src/host/hostedWorkspace.ts, hostedSamples):
 * the saved sample with the new id, else one with the sample's label, else the saved sample at
 * the same place when it has no id. An object reopened under another R name has another dataset
 * id, so every saved id differs from the new one; a saved id that pairs with nothing is absent.
 */
export function savedSampleIdMap(
  savedWorkspace: unknown,
  dataset: { readonly id: string; readonly samples: readonly HostedSampleRef[] },
): Map<string, string> {
  const out = new Map<string, string>();
  const rawSamples = savedWorkspace && typeof savedWorkspace === "object" && !Array.isArray(savedWorkspace)
    ? (savedWorkspace as { samples?: unknown }).samples
    : undefined;
  if (!Array.isArray(rawSamples)) return out;
  const saved = rawSamples.map((candidate) => {
    const record = candidate && typeof candidate === "object" ? candidate as Record<string, unknown> : {};
    return {
      sampleId: typeof record.sampleId === "string" && record.sampleId ? record.sampleId : undefined,
      fileName: typeof record.fileName === "string" ? record.fileName : undefined,
    };
  });
  dataset.samples.forEach((sample, index) => {
    const next = `${dataset.id}:${sample.id}`;
    const positional = saved[index];
    const prior =
      saved.find((candidate) => candidate.sampleId === next) ??
      saved.find((candidate) => candidate.fileName === sample.label) ??
      (positional && !positional.sampleId ? positional : undefined);
    if (prior?.sampleId && prior.sampleId !== next && !out.has(prior.sampleId)) out.set(prior.sampleId, next);
  });
  return out;
}

/** `value` with every string, and every object key, that is a saved sample id in `ids` replaced by its new id. */
export function remapSampleIds<T>(value: T, ids: ReadonlyMap<string, string>): T {
  if (ids.size === 0) return value;
  const walk = (item: unknown): unknown => {
    if (typeof item === "string") return ids.get(item) ?? item;
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === "object") {
      return Object.fromEntries(Object.entries(item).map(([key, child]) => [ids.get(key) ?? key, walk(child)]));
    }
    return item;
  };
  return walk(value) as T;
}

/**
 * A restored workspace whose views and trees name the reopened object's samples: the Layout, the
 * Illustration and Strategy configs and presets, the Plotting charts, and the hierarchies (a
 * tailored copy names the sample that owns it). The workspace itself when no id changed.
 */
export function withSavedSampleIds<T extends WorkspaceFile | WorkspaceFileV3>(workspace: T, ids: ReadonlyMap<string, string>): T {
  if (ids.size === 0) return workspace;
  const remap = <V>(value: V): V => remapSampleIds(value, ids);
  return {
    ...workspace,
    layout: remap(workspace.layout),
    illustration: remap(workspace.illustration),
    illustrationPresets: remap(workspace.illustrationPresets),
    strategy: remap(workspace.strategy),
    plotting: remap(workspace.plotting),
    plottingCharts: remap(workspace.plottingCharts),
    gating: {
      ...workspace.gating,
      hierarchies: remap(workspace.gating.hierarchies),
      stored_hierarchies: remap(workspace.gating.stored_hierarchies),
    },
  };
}

/**
 * The sample metadata of a reopened object: a column the object's colData holds takes the
 * object's values, which R may have changed since the save; a column only the saved workspace
 * held (typed in the Metadata tab and not written to colData) is restored from it. The columns
 * keep the level order saved for them. `sample_id` is restored only where a value was typed,
 * since every save writes it and its default is the sample's name.
 */
export function hostedMetadataWithSaved(input: {
  readonly entryIds: readonly string[];
  readonly entryNames: readonly string[];
  readonly hostMetadata: Readonly<Record<string, Record<string, string>>>;
  readonly hostColumns: readonly string[];
  readonly savedMetadata: readonly (Readonly<Record<string, unknown>> | undefined)[];
  readonly savedColumns: unknown;
}): { metadata: Record<string, Record<string, string>>; columns: MetadataColumn[] } {
  const hostColumns = new Set(input.hostColumns);
  const savedColumns = (Array.isArray(input.savedColumns) ? input.savedColumns : []).flatMap((column): MetadataColumn[] => {
    if (!column || typeof column !== "object" || typeof (column as { name?: unknown }).name !== "string") return [];
    const { name, levels } = column as { name: string; levels?: unknown };
    return [{
      name,
      ...(Array.isArray(levels) && levels.every((level) => typeof level === "string") ? { levels: [...levels as string[]] } : {}),
    }];
  });
  const savedValue = (index: number, field: string): string | undefined => {
    const value = input.savedMetadata[index]?.[field];
    return typeof value === "string" && value.length > 0 ? value : undefined;
  };
  const typedSampleId = input.entryIds.some((_, index) => {
    const value = savedValue(index, SAMPLE_ID_FIELD);
    return value !== undefined && value !== input.entryNames[index];
  });
  const savedOnly = [...new Set([
    ...savedColumns.map(({ name }) => name),
    ...input.savedMetadata.flatMap((fields) => Object.keys(fields ?? {})),
  ])].filter((name) => !hostColumns.has(name) && (name !== SAMPLE_ID_FIELD || typedSampleId));
  const metadata = Object.fromEntries(input.entryIds.map((id, index) => {
    const fields: Record<string, string> = { ...(input.hostMetadata[id] ?? {}) };
    for (const name of savedOnly) {
      const value = savedValue(index, name);
      if (value !== undefined) fields[name] = value;
    }
    return [id, fields];
  }));
  const definition = (name: string): MetadataColumn => savedColumns.find((column) => column.name === name) ?? { name };
  return {
    metadata,
    columns: [...input.hostColumns.map(definition), ...savedOnly.map(definition)],
  };
}

/**
 * The saved channel names the reopened object does not name itself: a channel whose rowData
 * carries a display name (written from the Panel tab, or set in R) keeps the object's, so a
 * name changed in R since the save is not put back; elsewhere the saved name is restored.
 */
export function hostedLabelOverrides(
  saved: unknown,
  channels: readonly { readonly id: string; readonly displayLabel?: string }[],
): Record<string, string> {
  if (!saved || typeof saved !== "object" || Array.isArray(saved)) return {};
  return Object.fromEntries(Object.entries(saved).filter(([key, label]) =>
    typeof label === "string" && !channels.find((channel) => channel.id === key)?.displayLabel?.trim()));
}
