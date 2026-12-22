// gateFitPoints.ts — the points of a gate that "Fit data + gates" on the Strategy and Illustration
// tabs (App.fitChannels) keeps inside the fitted frame, in the gate's own space.
//
// An ellipse gives its boundary at the plot's own sampling (ellipseBoundary's default, 64 points,
// as the plot payload draws it): fitted to 16 points while 64 are drawn, the curve between two of
// the 16 reached past the frame by up to about 2 % of the semi-axis, so a tip could be cut off.
import { ellipseBoundary } from "../engine/ellipse";
import type { Gate } from "../engine/models";

export function gateFitPoints(gate: Gate): ([number, number] | undefined)[] {
  // A spider quadrant reaches its arms' ends, where its handles are.
  if (gate.gate_type === "quadrant") return gate.arms ? [gate.center, gate.arms.down, gate.arms.right, gate.arms.up, gate.arms.left] : [gate.center];
  if (gate.gate_type === "ellipse") return ellipseBoundary(gate);
  return gate.vertices as [number, number][];
}
