// expected.ts — what each round trip does on master, and the tests that hold it there.
//
// pass     every population holds the same events after the round trip;
// noted    pass, or other events where a note of the writer or reader names the gate (an
//          approximation the format makes and says);
// refused  the writer or reader stops, or leaves the populations out, and says which;
// fails    a silent change today, named by its finding: the test is `it.fails` and starts to fail
//          when the change is fixed, so the table is updated with the fix.
//
// A grid row gives one gate kind's expectation on each axis, in the order of AXES:
// P pass, N noted, R refused.

import { describe, expect, it } from "vitest";
import { xfId } from "../expectedFailures/xfId";
import { AXES, COMPENSATIONS, GATE_KINDS, caseName, runCase, type Case, type Format, type GateKind, type Status } from "./harness";

export type Expectation = "pass" | "noted" | "refused" | { fails: string };

/**
 * Silent changes found by this harness that the second review's register does not list. Each is
 * described in the pull request that added the harness.
 */
export const NEW_FINDINGS: Record<string, string> = {
  "RT-1": "FACSChorus export of a file compensated in GateLab writes compensated coordinates with nothing said; the .cef is read back uncompensated",
  "RT-2": "FACSChorus export writes a rectangle as an inclusive raw polygon: events on a half-open upper edge, and on a log axis events at or below 0 beside an open side, change population unsaid",
  "RT-3": "FACSChorus export bounds a quadrant's four rectangles by the axis window [0, $PnR], so events below 0 leave every quadrant unsaid",
  "RT-4": "FACSChorus export writes a gate held to a Gating-ML bound without the bound (as FJE-5 was for FlowJo 11); the events the bound holds inside leave the gate unsaid",
};

type Row = string;
const GRIDS: Partial<Record<Format, Record<GateKind, Row>>> = {
  // axes:         linear log logBound biex logicle arcsinh
  flowjo10: {
    rectangle:     "PPRPPP",
    rectangleOpen: "PPRPPP",
    polygon:       "PPRPPP",
    timePolygon:   "PPRPPP",
    ellipse:       "PPRPPP",
    range:         "PPRPPP",
    quadrant:      "PNRPPP",
    spider:        "PPRPPP",
  },
  flowjo11: {
    rectangle:     "NNRNNN",
    rectangleOpen: "PNRPPP",
    polygon:       "NNRNNN",
    timePolygon:   "NNRNNN",
    ellipse:       "PNRPPN",
    range:         "NNRNNN",
    quadrant:      "NNRPNN",
    spider:        "NRRRRR",
  },
  hierarchyCsv: {
    rectangle:     "PPPPPP",
    rectangleOpen: "PPPPPP",
    polygon:       "PRRRRP",
    timePolygon:   "PRRRRP",
    ellipse:       "RRRRRR",
    range:         "PPPPPP",
    quadrant:      "RRRRRR",
    spider:        "RRRRRR",
  },
  gatingml: {
    rectangle:     "PPPPPP",
    rectangleOpen: "PPPPPP",
    polygon:       "PPPPPP",
    timePolygon:   "PPPPPP",
    ellipse:       "PPPPPP",
    range:         "PPPPPP",
    quadrant:      "PPPPPP",
    spider:        "RRRRRR",
  },
  gatingmlCytobank: {
    rectangle:     "PPRPPP",
    rectangleOpen: "PPRPPP",
    polygon:       "PPRPPP",
    timePolygon:   "PPRPPP",
    ellipse:       "PPRPPP",
    range:         "PPRPPP",
    quadrant:      "PPRPPP",
    spider:        "RRRRRR",
  },
};

/** FACSChorus: no compensation, polygons only, quadrants as rectangles over the axis window. */
function chorus(c: Case): Expectation {
  if (c.comp === "fcs" || c.comp === "workspace") return { fails: "RT-1" };
  const log = c.axis === "log" || c.axis === "logBound";
  if (c.gate === "rectangle" || c.gate === "range" || (c.gate === "rectangleOpen" && log)) return { fails: "RT-2" };
  if (c.gate === "quadrant" && !log) return { fails: "RT-3" };
  if (c.gate === "polygon" && c.axis === "logBound") return { fails: "RT-4" };
  if (c.gate === "spider") return "noted";
  return "pass";
}

export function expected(c: Case): Expectation {
  if (c.format === "chorus") return chorus(c);
  const code = GRIDS[c.format]![c.gate][AXES.indexOf(c.axis)];
  return code === "P" ? "pass" : code === "N" ? "noted" : "refused";
}

/** The register findings a case guards, for the test's name. */
export function guards(c: Case): string[] {
  const out: string[] = [];
  if (c.format === "flowjo11") {
    if ((c.gate === "rectangle" || c.gate === "range") && c.axis !== "logBound") out.push("FJE-1");
    if (c.gate === "spider") out.push("FJE-4");
    if (c.axis === "logBound") out.push("FJE-5");
    if (c.gate === "timePolygon") out.push("FJE-6");
  }
  if (c.format === "hierarchyCsv" && expected(c) === "refused") out.push("CHOR-1");
  if (c.format === "chorus" && c.gate === "rectangleOpen") out.push("CHOR-8");
  if ((c.format === "gatingml" || c.format === "gatingmlCytobank") && c.comp === "workspace") out.push("GML-1");
  return out;
}

const allowed = (e: Exclude<Expectation, { fails: string }>): Status[] =>
  e === "pass" ? ["pass"] : e === "noted" ? ["pass", "noted"] : ["refused"];

/** Every case of one format, as tests. */
export function roundTripSuite(format: Format): void {
  describe(`${format} round trip`, () => {
    for (const gate of GATE_KINDS) for (const axis of AXES) for (const comp of COMPENSATIONS) {
      const c: Case = { format, gate, axis, comp };
      const e = expected(c);
      const ids = guards(c);
      const name = `${caseName(c)}${ids.length ? ` (${ids.join(", ")})` : ""}`;
      if (typeof e === "object") {
        // A silent change on master: this fails until it is fixed.
        it.fails(`${xfId("RT", format, gate, axis, comp)} ${name}: changes silently today (${e.fails})`, () => {
          const o = runCase(c);
          expect(o.status, o.detail).not.toBe("changed");
        });
      } else {
        it(`${name}: ${e}`, () => {
          const o = runCase(c);
          expect(allowed(e), `${o.status}: ${o.detail}`).toContain(o.status);
        });
      }
    }
  });
}
