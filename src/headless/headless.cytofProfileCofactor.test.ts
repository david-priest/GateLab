// @vitest-environment jsdom
// COMP-2. A Gating-ML file GateLab wrote on a CyTOF compensation profile, imported onto a file that
// holds that profile's layer. The import makes the layer active (resolveGatingMLProfile), and then
// used to set the file's arcsinh cofactor to the one the file was written at
// (restoreGatingMLScaleState). A CyTOF profile layer holds only at the cofactor it was applied at,
// so at another cofactor the file went back to Original (Sample.setCytofCofactor) and every
// imported gate was counted on the uncompensated values. Every imported gate carries its own
// transform, so its count does not depend on the file's cofactor, and the import no longer sets it.
//
// Synthetic events only: donors D1 and D2, mass channels Nd142Di, Nd144Di and Sm147Di, plus Time
// and Event_length (gating/cytofGateTransforms.fixture.ts). Every population's membership is
// compared by event index with the drawn gates' on the profile layer.

import { describe, expect, it } from "vitest";
import { getGateMask } from "../engine/gates";
import { exportGatingML } from "../engine/gatingmlExport";
import type { Gate } from "../engine/models";
import type { Sample } from "../engine/sample";
import { countOf, cytofSample, differingEvents, installCytofLayer, legacyTree, masksByPath } from "../gating/cytofGateTransforms.fixture";
import { importGatingOnto, type GatingTree } from "./headless";

/** The fixture's tree, every gate recording the transform it is drawn in on `sample`. */
function drawnTree(sample: Sample): GatingTree {
  const t = legacyTree();
  const gates: Record<string, Gate> = Object.fromEntries(Object.entries(t.gates).map(([id, gate]) =>
    [id, { ...gate, ...sample.newGateSpaceFields("display", gate.x_channel, gate.y_channel) } as Gate]));
  return { ...t, gates };
}

/** A file holding the profile's layer at `cofactor`, on it or not. */
function onProfile(donor: number, cofactor: number, active: boolean): Sample {
  const sample = cytofSample(donor, cofactor);
  installCytofLayer(sample, cofactor, active);
  return sample;
}

/** The gates drawn on D1 shown at `cofactor`, on the profile layer, written as GateLab writes them. */
function writtenAt(cofactor: number): { xml: string; tree: GatingTree } {
  const drawn = onProfile(1, cofactor, true);
  const tree = drawnTree(drawn);
  const xml = exportGatingML({ ...tree, sample: drawn, format: "standard", acknowledgeProfileCompensation: true, timestamp: "2026-12-15T00:00:00Z" });
  return { xml, tree };
}

function expectSameMemberships(was: Map<string, Uint8Array>, now: Map<string, Uint8Array>, label: string): void {
  expect([...now.keys()], label).toEqual([...was.keys()]);
  for (const [path, mask] of was) expect(differingEvents(mask, now.get(path)), `${label} ${path}`).toEqual([]);
}

const counts = (masks: Map<string, Uint8Array>) => Object.fromEntries([...masks].map(([path, mask]) => [path, countOf(mask)]));

describe("COMP-2: a CyTOF Gating-ML import drawn on a compensation profile", () => {
  for (const written of [10, 5]) {
    for (const donor of [1, 2]) {
      for (const activeBefore of [false, true]) {
        const label = `written at cofactor ${written}, imported onto D${donor} at 5, ${activeBefore ? "on" : "off"} its profile layer before`;
        it(`keeps the profile layer active and counts as drawn: ${label}`, () => {
          const { xml, tree } = writtenAt(written);
          const target = onProfile(donor, 5, activeBefore);
          const gated = importGatingOnto(target, `D${donor}.fcs`, xml, "gates.xml");

          expect(gated.notes).toContain(
            'The gates were drawn on the values of compensation profile "profile-D", whose layer this file holds; that layer was made active.');
          expect(target.activeLayer).toBe("compensated");
          expect(target.activeCompensatedLayerMetadata?.runtimeIdentity).toBe("profile");
          // The file stays at its own cofactor, the one its layer was applied at.
          expect(target.arcsinhCofactor).toBe(5);
          // Each imported gate holds the transform it was drawn in.
          for (const gate of Object.values(gated.tree.gates)) {
            for (const spec of Object.values(gate.transforms ?? {})) {
              if (spec.kind === "asinh") expect(spec.cofactor, gate.name).toBe(written);
            }
          }

          // As drawn: the drawn gates on the same donor's file, on the profile layer.
          const drawnOnTarget = masksByPath(onProfile(donor, written, true), tree);
          const imported = masksByPath(target, gated.tree);
          expectSameMemberships(drawnOnTarget, imported, label);

          // Written again from the imported file (at its own cofactor 5) and imported onto a fresh
          // copy: each gate goes out at the cofactor it was drawn at, and counts as drawn again.
          const again = exportGatingML({ ...gated.tree, sample: target, format: "standard", acknowledgeProfileCompensation: true, timestamp: "2026-12-15T00:00:00Z" });
          const fresh = onProfile(donor, 5, false);
          const reimported = importGatingOnto(fresh, `D${donor}.fcs`, again, "again.xml");
          expect(fresh.activeLayer).toBe("compensated");
          expect(fresh.arcsinhCofactor).toBe(5);
          for (const gate of Object.values(reimported.tree.gates)) {
            for (const spec of Object.values(gate.transforms ?? {})) {
              if (spec.kind === "asinh") expect(spec.cofactor, gate.name).toBe(written);
            }
          }
          expectSameMemberships(drawnOnTarget, masksByPath(fresh, reimported.tree), `${label}, written again`);
        });
      }
    }
  }

  it("draws the imported gates where they count, on axes at the file's own cofactor", () => {
    for (const donor of [1, 2]) {
      const { xml } = writtenAt(10);
      const target = onProfile(donor, 5, true);
      const gated = importGatingOnto(target, `D${donor}.fcs`, xml, "gates.xml");
      expect(target.transformSpec("Nd142Di")).toEqual({ kind: "asinh", cofactor: 5 });
      const gates = Object.values(gated.tree.gates);
      // A rectangle and a quadrant are axis-aligned on any arcsinh axis: drawn on the plot at the
      // file's cofactor (each coordinate through gateToDisplay, as the plot draws it), they hold
      // exactly the events the gate counts.
      const asShown = (gate: Gate): Gate => {
        const x = (v: number) => target.gateToDisplay(gate, gate.x_channel, v);
        const y = (v: number) => target.gateToDisplay(gate, gate.y_channel, v);
        const { space: _space, transforms: _transforms, ...legacy } = gate;
        if (legacy.gate_type === "quadrant") return { ...legacy, center: [x(legacy.center[0]), y(legacy.center[1])] } as Gate;
        if (legacy.gate_type === "rectangle") return { ...legacy, vertices: legacy.vertices.map(([a, b]) => [x(a), y(b)]) } as Gate;
        throw new Error(legacy.gate_type);
      };
      const aligned = gates.filter((g) => g.gate_type === "rectangle" || g.gate_type === "quadrant");
      expect(aligned.map((g) => g.name).sort()).toEqual(["Cells", "Mixed", "Quad"]);
      for (const gate of aligned) {
        for (const quadrant of gate.gate_type === "quadrant" ? [1, 2, 3, 4] : [undefined]) {
          const counted = getGateMask(gate, target.gatingDataFor(gate), quadrant);
          const drawn = getGateMask(asShown(gate), target.gatingData(), quadrant);
          expect(countOf(counted), `${gate.name} ${quadrant ?? ""}`).toBeGreaterThan(0);
          expect(differingEvents(counted, drawn), `D${donor} ${gate.name} ${quadrant ?? ""}`).toEqual([]);
        }
      }
      // A polygon's vertices are drawn on the raw values they were written at; its edges, straight
      // at cofactor 10, bow on the axes at 5, which the gate-edge control draws (plots/gatePayload).
      const live = gates.find((g) => g.name === "Live")!;
      if (live.gate_type !== "polygon") throw new Error("Live is a polygon");
      for (const [vx, vy] of live.vertices) {
        expect(target.displayToRaw("Nd142Di", target.gateToDisplay(live, "Nd142Di", vx))).toBeCloseTo(10 * Math.sinh(vx), 6);
        expect(target.displayToRaw("Nd144Di", target.gateToDisplay(live, "Nd144Di", vy))).toBeCloseTo(10 * Math.sinh(vy), 6);
      }
    }
  });

  it("counted on Original before the fix where the cofactors differ, and as drawn where they agree", () => {
    // Master's order of steps, applied here by hand: the layer made active, then the cofactor set
    // to the written one. At another cofactor the layer is stale and the file returns to Original.
    const masterImport = (written: number, donor: number) => {
      const { xml } = writtenAt(written);
      const sample = onProfile(donor, 5, false);
      const gated = importGatingOnto(sample, `D${donor}.fcs`, xml, "gates.xml");
      sample.setCytofCofactor(written);
      return { sample, tree: gated.tree };
    };
    for (const donor of [1, 2]) {
      const other = masterImport(10, donor);
      expect(other.sample.activeLayer).toBe("original");
      const onOriginal = masksByPath(other.sample, other.tree);
      const { xml, tree } = writtenAt(10);
      const fixed = onProfile(donor, 5, false);
      const fixedTree = importGatingOnto(fixed, `D${donor}.fcs`, xml, "gates.xml").tree;
      const now = masksByPath(fixed, fixedTree);
      // Master's counts are the drawn gates on the original values of the file.
      const originalRef = cytofSample(donor, 10);
      expectSameMemberships(masksByPath(originalRef, tree), onOriginal, `D${donor} master`);
      // and differ from the counts on the profile layer the gates were drawn on.
      const moved = [...now].filter(([path, mask]) => differingEvents(mask, onOriginal.get(path)).length > 0).map(([path]) => path);
      expect(moved.length, `D${donor}`).toBeGreaterThan(0);
      if (process.env.COMP2_COUNTS) console.log(`D${donor} written at 10:`, JSON.stringify({ fixed: counts(now), master: counts(onOriginal) }));

      const same = masterImport(5, donor);
      expect(same.sample.activeLayer).toBe("compensated");
      const { xml: xml5 } = writtenAt(5);
      const fixed5 = onProfile(donor, 5, false);
      const now5 = masksByPath(fixed5, importGatingOnto(fixed5, `D${donor}.fcs`, xml5, "gates.xml").tree);
      expectSameMemberships(masksByPath(same.sample, same.tree), now5, `D${donor} same cofactor`);
      if (process.env.COMP2_COUNTS) console.log(`D${donor} written at 5:`, JSON.stringify({ fixed: counts(now5), master: counts(masksByPath(same.sample, same.tree)) }));
    }
  });
});
