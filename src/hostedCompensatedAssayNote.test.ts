import { describe, expect, it } from "vitest";
import type { GateLabHostAssayDescriptor } from "./host/datasetContract";
import { hostedCompensatedAssayNote } from "./hostedCompensatedAssayNote";

const t = (source: string, values: Record<string, string | number> = {}) =>
  source.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
const assay = (id: string, role: GateLabHostAssayDescriptor["role"], coordinateSpace: "linear" | "display" = "linear"): GateLabHostAssayDescriptor =>
  ({ id, label: id, role, coordinateSpace, revision: 0, encoding: "channel-major-float32-le", ...(coordinateSpace === "display" ? { displayCofactor: 5 } : {}) });
const afterApply = { assays: [assay("counts", "counts"), assay("gatelab_compensated", "compensated"), assay("exprs", "transformed", "display")] };

describe("hostedCompensatedAssayNote (H-D3)", () => {
  it("names the drawn assay and the compensated one when the drawn assay is not compensated", () => {
    expect(hostedCompensatedAssayNote(afterApply, "exprs", false, t))
      .toBe("exprs is not compensated; the SCE also holds the compensated assay gatelab_compensated.");
    expect(hostedCompensatedAssayNote(afterApply, "counts", false, t))
      .toBe("counts is not compensated; the SCE also holds the compensated assay gatelab_compensated.");
    const two = { assays: [...afterApply.assays, assay("compcounts", "compensated")] };
    expect(hostedCompensatedAssayNote(two, "exprs", false, t))
      .toBe("exprs is not compensated; the SCE also holds the compensated assays gatelab_compensated, compcounts.");
  });

  it("names the source the host gives for a compensated assay (sourceAssayId)", () => {
    const withSource = { assays: [assay("counts", "counts"), { ...assay("gatelab_compensated", "compensated"), sourceAssayId: "counts" }, assay("exprs", "transformed", "display")] };
    expect(hostedCompensatedAssayNote(withSource, "exprs", false, t))
      .toBe("exprs is not compensated; the SCE also holds the compensated assay gatelab_compensated, computed from counts.");
    const two = { assays: [...withSource.assays, assay("compcounts", "compensated")] };
    expect(hostedCompensatedAssayNote(two, "exprs", false, t))
      .toBe("exprs is not compensated; the SCE also holds the compensated assays gatelab_compensated (from counts), compcounts.");
    // A blank source is no source.
    const blank = { assays: [assay("counts", "counts"), { ...assay("gatelab_compensated", "compensated"), sourceAssayId: " " }] };
    expect(hostedCompensatedAssayNote(blank, "counts", false, t))
      .toBe("counts is not compensated; the SCE also holds the compensated assay gatelab_compensated.");
  });

  it("says nothing when the drawn assay is compensated, a compensated layer is in use, or there is no compensated assay", () => {
    expect(hostedCompensatedAssayNote(afterApply, "gatelab_compensated", false, t)).toBeNull();
    expect(hostedCompensatedAssayNote(afterApply, "counts", true, t)).toBeNull();
    expect(hostedCompensatedAssayNote({ assays: [assay("counts", "counts"), assay("exprs", "transformed", "display")] }, "exprs", false, t)).toBeNull();
    expect(hostedCompensatedAssayNote(afterApply, null, false, t)).toBeNull();
  });
});
