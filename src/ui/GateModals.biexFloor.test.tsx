// @vitest-environment jsdom
// The "Name this gate" dialog stores a rectangle, a range or a raw polygon drawn from below the
// floor of a biex axis so that it holds the events drawn on the floor (second code review, GATE-1).
//
// Synthetic flow file D1: CD4 on FITC-A on FlowJo's commonest biex, whose 4096-channel table
// starts near raw -1,636; FSC-A linear.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GateModals } from "./GateModals";
import { I18nProvider } from "./i18n";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import { getGateMask } from "../engine/gates";
import { newGate, newRootPopulation } from "../engine/models";
import type { Action } from "../store";
import type { NewGate } from "../plots/GatingPlot";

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

// Events 0-2 lie below the table, 3-5 between it and display 80, 6-7 above display 80.
const CD4 = [-9000, -5000, -2500, -800, 0, 100, 60000, 200000];

function d1(): Sample {
  const channels = [
    { index: 0, name: "FITC-A", marker: "CD4", bits: 32, range: 262144 },
    { index: 1, name: "FSC-A", marker: null, bits: 32, range: 262144 },
  ];
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: CD4.length, instrument: "flow", keywords: {}, spillover: null, channels,
    columns: [Float32Array.from(CD4), Float32Array.from(CD4.map(() => 50000))],
  };
  const s = new Sample(fcs);
  const idx = s.index("CD4")!;
  s.setFluorScale(idx, "biex");
  s.setFluorBiexParams(idx, { maxValue: 262144, pos: 4.418539922, neg: 0, widthBasis: -100, channelRange: 256, tableChannels: 4096 });
  return s;
}

function confirmDrawn(s: Sample, pending: NewGate): Extract<Action, { type: "addGate" }> {
  const root0 = newRootPopulation();
  const onConfirm = vi.fn();
  act(() => {
    root.render(
      <I18nProvider>
        <GateModals
          pending={pending}
          sample={s}
          populations={{ [root0.population_id]: root0 }}
          activePopId={root0.population_id}
          rootPopId={root0.population_id}
          nGates={0}
          gateSpace="raw"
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

describe("GateModals: a rectangle drawn from below a biex floor", () => {
  it("holds the events drawn on the floor", () => {
    const s = d1();
    // Drawn on the plot from display -5 (below the floor) to 80 on CD4, over every FSC-A value.
    const action = confirmDrawn(s, {
      gate_type: "rectangle", vertices: [[-5, 0], [80, 100000]], x_channel: "CD4", y_channel: "FSC-A", label_offset: [0, 0],
    } as NewGate);
    expect(action.type).toBe("addGate");
    expect(action.space).toBe("raw");
    const gate = { ...newGate("CD4_negative", "rectangle", "CD4", "FSC-A", action.vertices), space: "raw" as const };
    expect(Array.from(getGateMask(gate, s.gatingDataFor(gate)))).toEqual([1, 1, 1, 1, 1, 1, 0, 0]);
  });

  it("does the same for a range drawn on the histogram", () => {
    const s = d1();
    const action = confirmDrawn(s, {
      gate_type: "rectangle", vertices: [[-5, -5], [80, -5], [80, 80], [-5, 80]], x_channel: "CD4", y_channel: "CD4", label_offset: [0, 0],
    } as NewGate);
    const gate = { ...newGate("CD4_negative", "rectangle", "CD4", "CD4", action.vertices), space: "raw" as const };
    expect(Array.from(getGateMask(gate, s.gatingDataFor(gate)))).toEqual([1, 1, 1, 1, 1, 1, 0, 0]);
  });

  it("and a polygon drawn with an edge on the floor, through the slab under that edge", () => {
    const s = d1();
    // A quadrilateral from display -5 (below the floor) to 80 on CD4, over every FSC-A value.
    const action = confirmDrawn(s, {
      gate_type: "polygon", vertices: [[-5, 0], [80, 0], [80, 100000], [-5, 100000]], x_channel: "CD4", y_channel: "FSC-A", label_offset: [0, 0],
    } as NewGate);
    expect(action.vertices).toHaveLength(6);
    const gate = { ...newGate("CD4_negative", "polygon", "CD4", "FSC-A", action.vertices), space: "raw" as const };
    expect(Array.from(getGateMask(gate, s.gatingDataFor(gate)))).toEqual([1, 1, 1, 1, 1, 1, 0, 0]);
  });
});
