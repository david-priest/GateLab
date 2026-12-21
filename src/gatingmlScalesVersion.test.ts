// @vitest-environment jsdom
// gatelabrScalesVersion (src/engine/gatingml.ts:404-416) gives 0 for a gatelabr_scales definition
// that does not say a version as a number, the same as a file of GateLabR's older versions. A
// GateLab-written Gating-ML file without its gatelab_format mark is then read on flowCore's logicle
// scale: a gate GateLab wrote on Gating-ML's own scale (version 4) lands 4.5 times too low, and
// nothing is said. Checked on master ebdfaad5:
// - a definition that is not readable JSON reaches the catch's `return 0`, but the same import then
//   refuses it in parseGatelabrState ("Invalid embedded GateLab scale or compensation metadata");
// - a definition whose version is there but not a number ("4", null), or that is not an object
//   (4, "4", [4]), reaches the `: 0` after the parse, and nothing refuses it.
//
// The engine is frozen (AGENTS.md), so the fix is left to its own PR. Until then the first test
// records today's reading and the second, which states the behaviour wanted (a refusal), fails by
// design. When the engine refuses it, the second passes and must become `it`, and the first fails
// and is changed. Synthetic channels CD19 and CD14 only. tools/silent-fallback lists the catch.

import { describe, expect, it } from "vitest";
import { importGatingML } from "./engine/gatingml";

const T = 846653.2;
/** A logicle rectangle from 0 to `hi` on both axes, with `header` inside the root (as gatingml.test.ts builds it). */
const logicleFile = (hi: string, header: string) => `<?xml version="1.0"?>
  <gating:Gating-ML xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating"
    xmlns:transforms="http://www.isac-net.org/std/Gating-ML/v2.0/transformations"
    xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes">${header}
    <transforms:transformation transforms:id="Tr_L">
      <transforms:logicle transforms:T="${T}" transforms:W="1.5" transforms:M="4.5" transforms:A="0"/>
    </transforms:transformation>
    <gating:RectangleGate gating:id="g1">
      <gating:dimension gating:min="0" gating:max="${hi}" gating:transformation-ref="Tr_L"><data-type:fcs-dimension data-type:name="CD19"/></gating:dimension>
      <gating:dimension gating:min="0" gating:max="${hi}" gating:transformation-ref="Tr_L"><data-type:fcs-dimension data-type:name="CD14"/></gating:dimension>
    </gating:RectangleGate>
  </gating:Gating-ML>`;

const scales = (definition: string) =>
  `<data-type:custom_info><gatelabr_scales><definition>${definition}</definition></gatelabr_scales></data-type:custom_info>`;

/** The top of the imported gate on CD19, in GateLab's logicle units (T at 1). */
const top = (xml: string) => {
  const g = Object.values(importGatingML(xml, ["CD19", "CD14"]).gates)[0];
  if (!g || !("vertices" in g)) throw new Error("no polygon or rectangle gate imported");
  return Math.max(...g.vertices.map((v) => v[0]));
};

// Version 4 is GateLab's own, on Gating-ML's scale.
const VERSION_4 = `{"version":4,"channels":{}}`;
const VERSION_AS_TEXT = `{"version":"4","channels":{}}`;

describe("a GateLab Gating-ML file whose gatelabr_scales definition does not say its version as a number", () => {
  it("is read today as version 0, on flowCore's scale: the gate lands 4.5 times too low, unsaid", () => {
    expect(top(logicleFile("1", scales(VERSION_4)))).toBeCloseTo(1, 9);
    expect(top(logicleFile("1", scales(`{"version":3,"channels":{}}`)))).toBeCloseTo(1 / 4.5, 9);
    for (const definition of [VERSION_AS_TEXT, `{"version":null,"channels":{}}`, "4", `"4"`, "[4]"]) {
      expect(top(logicleFile("1", scales(definition))), definition).toBeCloseTo(1 / 4.5, 9);
    }
    // Not readable JSON at all: the catch gives 0, but the import refuses the file anyway.
    expect(() => top(logicleFile("1", scales(`{"version":4,"channels":{`)))).toThrow(/Invalid embedded GateLab scale/);
  });

  it.fails("[XF:GML-SCALES-1] is refused, as a definition that is not readable JSON is", () => {
    expect(() => importGatingML(logicleFile("1", scales(VERSION_AS_TEXT)), ["CD19", "CD14"])).toThrow(/Invalid embedded GateLab scale/);
  });
});
