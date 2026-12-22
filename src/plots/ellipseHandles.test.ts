// An ellipse reshaped by its axis handles is stored as the ellipse the handles show, on axes whose
// display units differ by orders of magnitude (the browser gate-edit check, defect 1: on FSC-A
// linear x CD4 logicle a handle drag stored NaN and the ellipse vanished; on linear x biex the
// minor axis came back at 0.39 of the drag).
import { describe, expect, it } from "vitest";
import { Sample } from "../engine/sample";
import type { FcsFile } from "../engine/fcs";
import type { BiexParams } from "../engine/biex";
import type { EllipseGate } from "../engine/models";
import { covarianceFromAxes, ellipseBoundary } from "../engine/ellipse";
import { coreReducer, initialCoreState, type CoreState } from "../store";
import { ellipseFromDisplayHandles, isFiniteEllipse, type EllipseHandleEdit } from "./ellipseHandles";

const FLOWJO_BIEX: BiexParams = { maxValue: 262144, pos: 4.418539922, neg: 0, widthBasis: -100, channelRange: 256, tableChannels: 4096 };

function sample(): Sample {
  const n = 400;
  const cols = [0, 1, 2, 3].map((c) => Float32Array.from({ length: n }, (_, i) => (c < 2 ? 1000 + ((i * 53 + c * 7) % 400) * 600 : ((i * 71 + c * 13) % 400) * 300 - 2000)));
  const fcs = {
    version: "FCS3.1", nEvents: n, instrument: "flow", keywords: {}, spillover: null,
    channels: [["FSC-A", null], ["SSC-A", null], ["FITC-A", "CD3"], ["PE-A", "CD4"]].map(([name, marker], index) => ({ index, name, marker, bits: 32, range: 262144 })),
    columns: cols,
  } as unknown as FcsFile;
  return new Sample(fcs);
}
const idx = (s: Sample, name: string) => s.channels.findIndex((c) => c.pnn === name);
const key = (s: Sample, name: string) => s.channels[idx(s, name)].key;

interface Setup { name: string; x: string; y: string; configure(s: Sample): void }
const SETUPS: Setup[] = [
  { name: "linear x logicle", x: "FSC-A", y: "PE-A", configure: (s) => { s.setScatterScale(idx(s, "FSC-A"), "linear"); s.setFluorScale(idx(s, "PE-A"), "logicle"); } },
  { name: "logicle x linear", x: "FITC-A", y: "SSC-A", configure: (s) => { s.setFluorScale(idx(s, "FITC-A"), "logicle"); s.setScatterScale(idx(s, "SSC-A"), "linear"); } },
  {
    name: "linear x biex", x: "FSC-A", y: "PE-A",
    configure: (s) => { s.setScatterScale(idx(s, "FSC-A"), "linear"); const i = idx(s, "PE-A"); s.setFluorScale(i, "biex"); if (!s.setFluorBiexParams(i, FLOWJO_BIEX)) throw new Error("biex refused"); },
  },
];

/** A display-space ellipse drawn at fractions of each axis's display span, as the plot would draw it. */
function drawn(s: Sample, setup: Setup): { gate: EllipseGate; span: [number, number]; centre: [number, number] } {
  const xk = key(s, setup.x), yk = key(s, setup.y);
  const xs = s.displayColumn(idx(s, setup.x)), ys = s.displayColumn(idx(s, setup.y));
  const range = (c: Float32Array): [number, number] => [Math.min(...c), Math.max(...c)];
  const [x0, x1] = range(xs), [y0, y1] = range(ys);
  const centre: [number, number] = [x0 + 0.5 * (x1 - x0), y0 + 0.5 * (y1 - y0)];
  const rx = 0.1 * (x1 - x0), ry = 0.1 * (y1 - y0);
  const gate: EllipseGate = {
    gate_id: "e1", name: "Ell_C", gate_type: "ellipse", x_channel: xk, y_channel: yk,
    mean: centre, covariance: [[rx * rx, 0], [0, ry * ry]], distance_square: 1,
    ...s.newGateSpaceFields("display", xk, yk),
  } as EllipseGate;
  return { gate, span: [x1 - x0, y1 - y0], centre };
}

/** The display-space quadratic form of a handle edit, at a display point. */
function formAt(e: EllipseHandleEdit, [x, y]: [number, number]): number {
  const [[a, b], [, d]] = covarianceFromAxes(e.major, e.minor, e.angle, 1);
  const dx = x - e.mean[0], dy = y - e.mean[1], det = a * d - b * b;
  return (d * dx * dx - 2 * b * dx * dy + a * dy * dy) / det;
}

describe("an ellipse reshaped by its axis handles", () => {
  for (const setup of SETUPS) {
    it(`${setup.name}: is stored finite and drawn where the handles left it, the other axis unmoved`, () => {
      const s = sample();
      setup.configure(s);
      const { gate, span, centre } = drawn(s, setup);
      // The major handle (along x) pulled outward by a fifth; the minor axis and the angle as drawn.
      const edits: EllipseHandleEdit[] = [
        { mean: centre, major: 0.12 * span[0], minor: 0.1 * span[1], angle: 0 },
        // Along y as major, and a slight tilt, as the renderer reports after a handle turns it.
        { mean: centre, major: 0.14 * span[1], minor: 0.1 * span[0], angle: Math.PI / 2 + 1e-4 },
      ];
      for (const e of edits) {
        const shaped = ellipseFromDisplayHandles(s, gate, e);
        expect(shaped, `${setup.name}: a finite ellipse`).not.toBeNull();
        expect(isFiniteEllipse(shaped!.mean, shaped!.covariance)).toBe(true);
        const stored: EllipseGate = { ...gate, mean: shaped!.mean, covariance: shaped!.covariance };
        // Every point of the stored ellipse, drawn on the plot, lies on the ellipse the handles show.
        for (const [gx, gy] of ellipseBoundary(stored, 64)) {
          const p: [number, number] = [s.gateToDisplay(stored, stored.x_channel, gx), s.gateToDisplay(stored, stored.y_channel, gy)];
          expect(Math.abs(formAt(e, p) - 1), `${setup.name}: drawn point ${p} off the dragged ellipse`).toBeLessThan(1e-3);
        }
      }
    });
  }

  it("the store refuses a non-finite or degenerate ellipse and keeps the gate as it was", () => {
    const ellipse: EllipseGate = { gate_id: "e1", name: "Ell_C", gate_type: "ellipse", x_channel: "FSC-A", y_channel: "SSC-A", mean: [1, 2], covariance: [[4, 0], [0, 9]], distance_square: 1, color: "#e41a1c", label_offset: null };
    const state: CoreState = { ...initialCoreState(), gates: { e1: ellipse }, gate_order: ["e1"] };
    const quiet = console.error;
    console.error = () => {};
    try {
      for (const covariance of [[[1.05e9, NaN], [NaN, NaN]], [[Infinity, 0], [0, 1]], [[1, 0], [0, 0]], [[1, 2], [2, 1]]] as [[number, number], [number, number]][]) {
        expect(coreReducer(state, { type: "reshapeEllipse", gateId: "e1", mean: [1, 2], covariance })).toBe(state);
      }
      expect(coreReducer(state, { type: "reshapeEllipse", gateId: "e1", mean: [NaN, 2], covariance: [[4, 0], [0, 9]] })).toBe(state);
      expect(coreReducer(state, { type: "moveEllipse", gateId: "e1", mean: [Infinity, 2] })).toBe(state);
    } finally {
      console.error = quiet;
    }
    const moved = coreReducer(state, { type: "reshapeEllipse", gateId: "e1", mean: [1, 2], covariance: [[5, 1], [1, 9]] });
    expect((moved.gates.e1 as EllipseGate).covariance).toEqual([[5, 1], [1, 9]]);
  });
});
