// @vitest-environment jsdom
// A gate drawn on mass cytometry records the transform it was drawn in (App passes "display" as
// the new gate's space on CyTOF), so it holds one raw region on every file, whatever each file's
// arcsinh cofactor. Drawn and counted (AGENTS.md, core engine freeze): the gate is made through the
// dialog the app shows, added through the store, and counted on files at cofactors 5 and 10.
// Synthetic files D1/D2.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GateModals } from "./GateModals";
import { I18nProvider } from "./i18n";
import { newRootPopulation } from "../engine/models";
import { coreReducer, initialCoreState, type Action } from "../store";
import type { NewGate } from "../plots/GatingPlot";
import type { Sample } from "../engine/sample";
import { countOf, cytofSample, differingEvents, masksByPath } from "../gating/cytofGateTransforms.fixture";

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function drawn(s: Sample, pending: NewGate, rootId: string): Action {
  const root0 = { ...newRootPopulation(), population_id: rootId };
  const onConfirm = vi.fn();
  act(() => {
    root.render(
      <I18nProvider>
        <GateModals
          pending={pending}
          sample={s}
          populations={{ [rootId]: root0 }}
          activePopId={rootId}
          rootPopId={rootId}
          nGates={0}
          gateSpace={s.instrument === "cytof" ? "display" : "raw"}
          onCancel={() => {}}
          onConfirm={onConfirm}
        />
      </I18nProvider>,
    );
  });
  const create = Array.from(host.querySelectorAll("button")).find((b) => b.textContent === "Create")!;
  act(() => create.click());
  expect(onConfirm).toHaveBeenCalledTimes(1);
  return onConfirm.mock.calls[0][0];
}

describe("a gate drawn on mass cytometry", () => {
  for (const [label, pending] of [
    ["polygon", { gate_type: "polygon", x_channel: "Nd142Di", y_channel: "Nd144Di", vertices: [[1, 1], [6, 1.5], [6.5, 6], [1.5, 5.5]] }],
    ["rectangle on Time and a metal", { gate_type: "rectangle", x_channel: "Time", y_channel: "Sm147Di", vertices: [[200, 2], [800, 6]] }],
    ["ellipse", { gate_type: "ellipse", x_channel: "Sm147Di", y_channel: "Nd142Di", vertices: [[2, 2], [5, 5]] }],
  ] as [string, NewGate][]) {
    it(`${label}: records the drawing file's transform and holds one raw region on files at other cofactors`, () => {
      const d1at5 = cytofSample(1, 5);
      const start = coreReducer(initialCoreState(), { type: "loadSample", nEvents: d1at5.fcs.nEvents });
      const action = drawn(d1at5, pending, start.root_population_id!);
      expect(action).toMatchObject({ space: "display" });
      const transforms = (action as { transforms: Record<string, unknown> }).transforms;
      for (const ch of [pending.x_channel, pending.y_channel]) {
        expect(transforms[ch]).toEqual(ch === "Time" ? { kind: "identity" } : { kind: "asinh", cofactor: 5 });
      }
      const added = coreReducer(start, action);
      const gateId = added.gate_order[0];
      const state = coreReducer(added, { type: "addPopulation", name: "Drawn", parentId: start.root_population_id!, gateRefs: [{ gate_id: gateId, include: true }] });
      const tree = { gates: state.gates, gate_order: state.gate_order, populations: state.populations, root_population_id: state.root_population_id! };
      const drawnOn = masksByPath(d1at5, tree);
      const path = [...drawnOn.keys()][0];
      expect(countOf(drawnOn.get(path))).toBeGreaterThan(0);
      expect(countOf(drawnOn.get(path))).toBeLessThan(d1at5.fcs.nEvents);
      // The same file shown at cofactor 10: the gate holds the same events.
      const d1at10 = cytofSample(1, 10);
      expect(differingEvents(masksByPath(d1at10, tree).get(path), drawnOn.get(path))).toEqual([]);
      // A legacy gate (no transforms) would follow the display, and hold other events at 10.
      const { space: _s, transforms: _t, ...legacy } = Object.values(state.gates)[0] as unknown as Record<string, unknown>;
      void _s; void _t;
      const legacyTree = { ...tree, gates: { [legacy.gate_id as string]: legacy as never } };
      expect(differingEvents(masksByPath(d1at10, legacyTree).get(path), drawnOn.get(path)).length).toBeGreaterThan(0);
    });
  }
});
