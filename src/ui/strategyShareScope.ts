// strategyShareScope.ts — mark the Strategy grid's labels whose share is one gate's alone.
//
// The grid labels each gate with the population it makes and the share of the parent inside that
// gate, as GateLabR does. A population made by gates on several channel pairs is drawn on several
// panels, and each panel's label then gives that panel's gate's share, not the population's
// (STRAT-5); one made by several gates on one channel pair has a label per gate on that panel, each
// with its own gate's share. The share is kept; the label says after it that it is the gate's
// ("50.0% in this gate"), and its tooltip says why. A one-gate population's label is left as it was.

import type { MultiStrategyGate, MultiStrategyNode } from "../engine/multiStrategy";

/** What a marked label says after its percentage. */
export const PER_PANEL_SHARE_SCOPE = "in this gate";

/** A gate of the grid with the scope its label's share is given in, read by the patched renderer. */
export type ScopedStrategyGate = MultiStrategyGate & { percent_scope?: string; percent_scope_hint?: string };

interface StrategyPopulation {
  name?: string;
  parent_id: string | null;
  gate_refs?: readonly { gate_id: string }[];
  gate_logic?: string;
}

/** The tooltip of a marked label whose population has gates on several panels. */
export function perPanelShareHint(parentName: string, populationName: string, panels: number): string {
  return `The share of ${parentName} that passes this panel's gate. ${populationName} is made by gates on ${panels} panels, so this need not be its own share of ${parentName}.`;
}

/** The tooltip of a marked label whose population is made by several gates on this one panel. */
export function samePanelShareHint(parentName: string, populationName: string, gates: number, logic: "and" | "or" = "and"): string {
  return `The share of ${parentName} that passes this gate. ${populationName} is the ${logic === "or" ? "union" : "intersection"} of the ${gates} gates on this panel, so this need not be its own share of ${parentName}.`;
}

/**
 * The nodes with each label of a population made by more than one drawn gate marked as giving its
 * gate's share: gates on several panels (perPanelShareHint) or several gates on one panel
 * (samePanelShareHint). Shares, counts and every one-gate label are unchanged; new node and gate
 * objects are returned for the marked nodes, and the rest are passed through.
 */
export function markPerPanelShares(
  nodes: readonly MultiStrategyNode[],
  populations: Readonly<Record<string, StrategyPopulation>>,
): MultiStrategyNode[] {
  const panelCount = new Map<string, number>();
  const gateIdsOf = (pop: StrategyPopulation) => new Set((pop.gate_refs ?? []).map((ref) => ref.gate_id));
  const panelsOf = (popId: string, pop: StrategyPopulation): number => {
    const known = panelCount.get(popId);
    if (known !== undefined) return known;
    const gateIds = gateIdsOf(pop);
    const count = nodes.filter((node) => node.parent_pop_id === pop.parent_id && node.gates.some((gate) => gateIds.has(gate.gate_id))).length;
    panelCount.set(popId, count);
    return count;
  };
  return nodes.map((node) => {
    let changed = false;
    const gates = node.gates.map((gate): ScopedStrategyGate => {
      if (gate.percent_of_parent == null || gate.gate_type === "quadrant") return gate;
      // The population the label names: a child of this panel's population made with this gate.
      for (const [popId, pop] of Object.entries(populations)) {
        if (pop.parent_id !== node.parent_pop_id || (pop.name || popId) !== gate.name) continue;
        if (!(pop.gate_refs ?? []).some((ref) => ref.gate_id === gate.gate_id)) continue;
        const panels = panelsOf(popId, pop);
        const gateIds = gateIdsOf(pop);
        const here = node.gates.filter((drawn) => gateIds.has(drawn.gate_id)).length;
        const hint = panels > 1
          ? perPanelShareHint(node.parent_pop_name, gate.name, panels)
          : here > 1 ? samePanelShareHint(node.parent_pop_name, gate.name, here, pop.gate_logic === "or" ? "or" : "and") : null;
        if (hint === null) return gate;
        changed = true;
        return { ...gate, percent_scope: PER_PANEL_SHARE_SCOPE, percent_scope_hint: hint };
      }
      return gate;
    });
    return changed ? { ...node, gates } : node;
  });
}
