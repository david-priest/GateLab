// compositionChart.ts — whether a proportion chart draws each group's composition, its categories'
// shares of the parent summing to 100% (a stacked bar or a donut), rather than one value per
// replicate unit (a boxplot, bars, points or lines).

import type { ProportionsSettings } from "../../engine/proportionsSettings";

export function isCompositionChart(plotType: ProportionsSettings["plotType"] | undefined): boolean {
  return plotType === "stacked" || plotType === "donut";
}
