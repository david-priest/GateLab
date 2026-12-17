import { describe, expect, it } from "vitest";
import { hostedSourceAssayMatches, hostedSourceAssayNotice, hostedSourceAssayRefusal } from "./hostedSourceAssay";

const t = (source: string, values: Record<string, string | number> = {}) =>
  source.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key]));
const mismatch = (file: string) => ({ file, profile: "N1 NNLS", outputAssayId: "gatelab_compensated", sourceAssayId: "counts", drawnAssayId: "compcounts" });

describe("hostedSourceAssay (H-D2)", () => {
  it("matches only the assay the application was computed from; one recording no source is not judged", () => {
    expect(hostedSourceAssayMatches("counts", "counts")).toBe(true);
    expect(hostedSourceAssayMatches("counts", "compcounts")).toBe(false);
    expect(hostedSourceAssayMatches("", "compcounts")).toBe(true);
    expect(hostedSourceAssayMatches(undefined, "compcounts")).toBe(true);
  });

  it("names the output, its source and the drawn assay, one sentence per profile and source, every file in it", () => {
    expect(hostedSourceAssayNotice([mismatch("D1"), mismatch("D2")], t)).toBe(
      "The compensated assay gatelab_compensated of N1 NNLS was computed from counts, not from compcounts: it is not installed beside compcounts, and D1, D2 are on Original. It is kept, and comes back when counts is drawn again.",
    );
    expect(hostedSourceAssayRefusal(mismatch("D1"), t)).toBe(
      "The compensated assay gatelab_compensated of N1 NNLS for 'D1' was computed from counts, not from compcounts, the assay drawn: it is not installed beside compcounts.",
    );
  });
});
