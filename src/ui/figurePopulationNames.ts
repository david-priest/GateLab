// figurePopulationNames.ts — a figure names each population it holds as its tree names it now. The
// figure keeps a population's name (`label`) from when it was added; a rename on the Gating tab
// would otherwise leave the headings, overlay legends and lists under the old name, and a swap
// of two names would head each panel with the other population's name. A population no tree holds
// any more keeps the name it was saved with, so the figure can still say which one is missing.

import type { FigurePopulation, FigureSpec } from "../engine/figure";
import type { StoredHierarchy } from "../engine/hierarchies";

function currentName(ref: FigurePopulation, trees: Record<string, StoredHierarchy>): string {
  return trees[ref.hierarchyId]?.populations[ref.populationId]?.name ?? ref.label;
}

function named(refs: FigurePopulation[], trees: Record<string, StoredHierarchy>): FigurePopulation[] {
  return refs.some((ref) => currentName(ref, trees) !== ref.label)
    ? refs.map((ref) => ({ ...ref, label: currentName(ref, trees) }))
    : refs;
}

/** Every population name the figure holds, as its tree names it now: the key on which a renamed figure is rebuilt. */
export function figurePopulationNamesKey(figure: FigureSpec | undefined, trees: Record<string, StoredHierarchy>): string {
  if (!figure) return "";
  const refs = [
    ...figure.populations,
    ...figure.plots.flatMap((plot) => [...(plot.population ? [plot.population] : []), ...(plot.populations ?? [])]),
    ...Object.values(figure.samplePopulations ?? {}).flat(),
  ];
  return JSON.stringify(refs.map((ref) => currentName(ref, trees)));
}

/**
 * The figure with each population named as its tree names it now; the figure itself when every
 * name is current. Ids, order and everything else are as they were.
 */
export function withCurrentPopulationNames<T extends FigureSpec | undefined>(figure: T, trees: Record<string, StoredHierarchy>): T {
  if (!figure) return figure;
  const populations = named(figure.populations, trees);
  let plotsChanged = false;
  const plots = figure.plots.map((plot) => {
    const population = plot.population && currentName(plot.population, trees) !== plot.population.label
      ? { ...plot.population, label: currentName(plot.population, trees) }
      : plot.population;
    const overlaid = plot.populations ? named(plot.populations, trees) : plot.populations;
    if (population === plot.population && overlaid === plot.populations) return plot;
    plotsChanged = true;
    return { ...plot, ...(population ? { population } : {}), ...(overlaid ? { populations: overlaid } : {}) };
  });
  let limitsChanged = false;
  const samplePopulations = figure.samplePopulations
    ? Object.fromEntries(Object.entries(figure.samplePopulations).map(([id, refs]) => {
        const next = named(refs, trees);
        if (next !== refs) limitsChanged = true;
        return [id, next];
      }))
    : undefined;
  if (populations === figure.populations && !plotsChanged && !limitsChanged) return figure;
  return {
    ...figure,
    populations,
    plots: plotsChanged ? plots : figure.plots,
    ...(limitsChanged ? { samplePopulations } : {}),
  };
}
