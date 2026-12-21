import { describe, expect, it } from "vitest";
import { storedCompensatedOpenWarning } from "./storedCompensatedOpen";

describe("storedCompensatedOpenWarning", () => {
  it("names the file, the keyword and its value", () => {
    expect(storedCompensatedOpenWarning("D1.fcs", { kind: "fcs-keyword", keyword: "GATELAB_ASSAY", value: "compensated" })).toBe(
      'D1.fcs was saved with compensation on, but its values are already compensated (its FCS keyword GATELAB_ASSAY is "compensated"): ' +
        "it opens on its values as stored, not compensated again, and compensating them is refused.");
  });
  it("names a hosted assay and its role", () => {
    expect(storedCompensatedOpenWarning("D2.fcs", { kind: "hosted-assay", assayId: "compcounts", role: "compensated" }))
      .toContain('(the drawn assay compcounts has the role "compensated")');
  });
});
