// categorySources.ts — categories a proportion chart draws from a source other than the tree (its
// settings' `categorySource`), provided by a module that registers here under the source's kind:
// each file's composition by the categories, each category's colour and the value axis's title.
// The Plotting tab and a Layout block take a chart from the same provider, so a block draws what
// the tab drew. A chart naming a source nothing provides, or one the provider no longer holds,
// draws nothing and says so.

import { useSyncExternalStore } from "react";
import type { ProportionsModel, ProportionsSampleRef } from "../../engine/proportionsModel";
import type { CategorySource, ProportionsSettings } from "../../engine/proportionsSettings";

/** A source's categories as a chart draws them. */
export interface CategorySourceChart {
  model: ProportionsModel;
  /** Each category's colour, in the model's order. */
  colours: string[];
  /** The value axis's title. */
  valueTitle: string;
  /** The categories stacked in their own order, the first at the top. */
  stackFirstOnTop?: boolean;
  /** Each category's other names, as a table of tests may name it. */
  categoryKeys?: string[][];
}

export interface CategorySourceProvider {
  /** The chart of the source's categories over the files, or null when the provider does not hold the source. */
  chart(
    source: CategorySource,
    settings: ProportionsSettings,
    files: readonly ProportionsSampleRef[],
    metadata: Readonly<Record<string, Readonly<Record<string, string>> | undefined>>,
  ): CategorySourceChart | null;
}

const providers = new Map<string, CategorySourceProvider>();
let revision = 0;
const listeners = new Set<() => void>();

/** Register the provider of a kind of source; the returned function removes it. */
export function registerCategorySource(kind: string, provider: CategorySourceProvider): () => void {
  providers.set(kind, provider);
  categorySourcesChanged();
  return () => {
    if (providers.get(kind) !== provider) return;
    providers.delete(kind);
    categorySourcesChanged();
  };
}

/** Say that what a provider holds has changed, so charts drawn from it are drawn again. */
export function categorySourcesChanged(): void {
  revision++;
  for (const listener of listeners) listener();
}

/** A number that changes whenever a provider or what it holds changes, for caching charts drawn from sources. */
export function categorySourcesRevision(): number {
  return revision;
}

/** The revision as a React hook: a component drawing a chart from a source draws again when it changes. */
export function useCategorySourcesRevision(): number {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    categorySourcesRevision,
    categorySourcesRevision,
  );
}

/**
 * The chart a proportion chart's settings draw from their category source: undefined when they name
 * none, null when no provider holds it.
 */
export function categorySourceChart(
  settings: ProportionsSettings,
  files: readonly ProportionsSampleRef[],
  metadata: Readonly<Record<string, Readonly<Record<string, string>> | undefined>>,
): CategorySourceChart | null | undefined {
  const source = settings.valueKind === "proportion" ? settings.categorySource : null;
  if (!source) return undefined;
  return providers.get(source.kind)?.chart(source, settings, files, metadata) ?? null;
}
