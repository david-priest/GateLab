// The compensation step of the FACSChorus recordings import (C-D2): a file on a Compensation-tab
// profile layer is refused, never taken off it; every file changed is named; all or nothing.
import { describe, expect, it } from "vitest";
import {
  applyChorusRecordingCompensation, chorusRecordingCompensationNote, chorusRecordingCompensationRefusal,
} from "./chorusRecordingCompensation";
import { applyProfile, flowFcsBytes, flowProfile, openBytes, stateOf } from "./invariants/compTransformFixtures";

const openFlow = (spillover = true) => openBytes(spillover ? flowFcsBytes() : flowFcsBytes({ spillover: null }));

describe("FACSChorus recordings import: compensation step", () => {
  it("turns a file's own-matrix compensation off for gates drawn uncompensated, and names the file", () => {
    const s = openFlow();
    s.setCompensation(true);
    const { changed } = applyChorusRecordingCompensation([{ sample: s, name: "D1.fcs", target: false }]);
    expect(s.compensationEnabled).toBe(false);
    expect(changed).toEqual([{ name: "D1.fcs", compensated: false }]);
    expect(chorusRecordingCompensationNote(changed)).toBe(
      "D1.fcs was compensated and now shows its uncompensated values, as the recordings' gates are drawn on uncompensated values.",
    );
  });

  it("refuses a file compensated on a profile layer, naming it, and changes nothing", async () => {
    const s = openFlow();
    await applyProfile(await flowProfile(), [s]);
    const before = stateOf(s);
    const steps = [{ sample: s, name: "D1.fcs", target: false }];
    expect(chorusRecordingCompensationRefusal(steps)).toMatch(/^D1\.fcs is compensated with a matrix applied in the Compensation tab/);
    expect(() => applyChorusRecordingCompensation(steps)).toThrow(/D1\.fcs.*no recording was imported/);
    expect(stateOf(s)).toEqual(before);
    expect(before.layer).toBe("profile");
  });

  it("leaves a file alone when its gates need what it already has, or say nothing (CyTOF)", async () => {
    const onProfile = openFlow();
    await applyProfile(await flowProfile(), [onProfile]);
    onProfile.setCompensation(false); // on Original, the profile layer installed beside it
    const plain = openFlow();
    const { changed } = applyChorusRecordingCompensation([
      { sample: onProfile, name: "D1.fcs", target: false },
      { sample: plain, name: "D2.fcs", target: null },
    ]);
    expect(changed).toEqual([]);
    expect(chorusRecordingCompensationNote(changed)).toBe("");
    expect(onProfile.compensationEnabled).toBe(false);
    expect(plain.compensationEnabled).toBe(false);
  });

  it("puts every file back when one cannot take the change", () => {
    const first = openFlow();
    first.setCompensation(true);
    const bare = openFlow(false); // no matrix: compensation cannot be turned on
    expect(() => applyChorusRecordingCompensation([
      { sample: first, name: "D1.fcs", target: false },
      { sample: bare, name: "D2.fcs", target: true },
    ])).toThrow(/D2\.fcs could not be compensated/);
    expect(first.compensationEnabled).toBe(true);
    expect(bare.compensationEnabled).toBe(false);
  });

  it("rollback puts the files back after a later failure", () => {
    const s = openFlow();
    s.setCompensation(true);
    const { rollback } = applyChorusRecordingCompensation([{ sample: s, name: "D1.fcs", target: false }]);
    expect(s.compensationEnabled).toBe(false);
    rollback();
    expect(s.compensationEnabled).toBe(true);
  });
});
