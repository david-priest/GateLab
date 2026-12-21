// ellipseHandles.ts — an ellipse reshaped by its handles on the plot, back into the gate's space.
//
// The handles work in DISPLAY coordinates; the gate stores its covariance in its own space.
// Handles are only offered when the gate→display map is affine (the payload checks numerically),
// so the mean maps pointwise and the covariance maps as K·Σ·K with the per-axis slopes, computed
// from the same displayToGate the mean uses, so the two can never disagree.
//
// Each slope is a central difference over a step in that axis's OWN display units: a tenth of the
// ellipse's half-extent along the axis. The step was once a hundredth of the major axis on both
// axes, which is in the units of whichever axis the major axis lies along: on FSC-A (linear, tens
// of thousands) x CD4 (logicle, 0 to 1) the y step left the transform's domain and the stored
// covariance was NaN; on biex the table clamped it and the minor axis came back at 0.39 of the
// drag.

import { covarianceFromAxes } from "../engine/ellipse";
import type { EllipseGate } from "../engine/models";
import type { GateSpaceRef } from "../engine/sample";

export interface EllipseHandleEdit {
  mean: [number, number];
  major: number;
  minor: number;
  angle: number;
}

interface DisplayToGate {
  displayToGate(gate: GateSpaceRef, channel: string, v: number): number;
}

/** Whether a mean and covariance describe an ellipse: finite, with a positive-definite covariance. */
export function isFiniteEllipse(mean: readonly number[], covariance: readonly (readonly number[])[]): boolean {
  if (mean.length !== 2 || covariance.length !== 2 || covariance.some((row) => row.length !== 2)) return false;
  if (![...mean, ...covariance.flat()].every(Number.isFinite)) return false;
  const [[a, b], [c, d]] = covariance;
  return a > 0 && d > 0 && a * d - b * c > 0;
}

/** The ellipse a handle drag describes, in the gate's own space; null when it does not come out finite. */
export function ellipseFromDisplayHandles(
  sample: DisplayToGate,
  gate: EllipseGate,
  e: EllipseHandleEdit,
): { mean: [number, number]; covariance: [[number, number], [number, number]] } | null {
  const mean: [number, number] = [
    sample.displayToGate(gate, gate.x_channel, e.mean[0]),
    sample.displayToGate(gate, gate.y_channel, e.mean[1]),
  ];
  // The ellipse's half-extent along each display axis.
  const c = Math.cos(e.angle), s = Math.sin(e.angle);
  const extentX = Math.hypot(e.major * c, e.minor * s);
  const extentY = Math.hypot(e.major * s, e.minor * c);
  const slope = (ch: string, at: number, extent: number): number => {
    const h = Math.max(Math.abs(extent) * 0.1, Math.abs(at) * 1e-9, 1e-12);
    return (sample.displayToGate(gate, ch, at + h) - sample.displayToGate(gate, ch, at - h)) / (2 * h);
  };
  const kx = slope(gate.x_channel, e.mean[0], extentX);
  const ky = slope(gate.y_channel, e.mean[1], extentY);
  const covD = covarianceFromAxes(e.major, e.minor, e.angle, gate.distance_square);
  const covariance: [[number, number], [number, number]] = [
    [covD[0][0] * kx * kx, covD[0][1] * kx * ky],
    [covD[1][0] * ky * kx, covD[1][1] * ky * ky],
  ];
  return isFiniteEllipse(mean, covariance) ? { mean, covariance } : null;
}
