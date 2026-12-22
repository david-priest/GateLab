// @vitest-environment jsdom
// The headless API takes FCS and workspace bytes as Uint8Array, and a Node Buffer is one. A view
// that starts part-way into its ArrayBuffer (a subarray, or a small Buffer Node hands out of its
// shared pool) holds the same bytes as a plain array, so every entry point gives the same answer
// for the three. Buffer.prototype.slice is a view, not a copy, so `bytes.slice().buffer` on a
// Buffer is the whole pool (E08).
import { describe, expect, it } from "vitest";
import { Buffer } from "node:buffer";
import { findPopulation, importGatingOnto, openFcs, populationCounts } from "../headless/headless";
import { savedFcs, saveWorkspace } from "../headless/saveWorkspace";
import { openWorkspace } from "../headless/workspace";
import { fixtureFcs, fixtureGatingMl } from "../headless/__fixtures__/syntheticCytobank";
import { forSeeds } from "./seeded";

type View = "plain" | "subarray" | "buffer";

/** The same bytes as a plain array, a subarray at `offset` and a Buffer at `offset` of a larger allocation filled with junk. */
function asView(bytes: Uint8Array, view: View, offset: number): Uint8Array {
  if (view === "plain") return Uint8Array.from(bytes);
  const backing = new Uint8Array(offset + bytes.length + 17).fill(0x46);
  backing.set(bytes, offset);
  const sub = backing.subarray(offset, offset + bytes.length);
  return view === "subarray" ? sub : Buffer.from(backing.buffer, offset, bytes.length);
}

function summary(sample: ReturnType<typeof openFcs>) {
  return {
    events: sample.fcs.nEvents,
    channels: sample.channels.map((c) => c.pnn),
    first: sample.channels.map((_, i) => Array.from(sample.originalColumnData(i).slice(0, 5))),
  };
}

describe("headless entry points read a byte view as its bytes, seeded offsets", () => {
  it("openFcs: a subarray view", () => {
    const bytes = fixtureFcs("D1.fcs");
    const expected = summary(openFcs(asView(bytes, "plain", 0), "D1.fcs"));
    forSeeds(10, (g, label) => {
      expect(summary(openFcs(asView(bytes, "subarray", g.int(1, 256)), "D1.fcs")), label).toEqual(expected);
    });
  });

  it.fails("[XF:E08.openFcs-offset] E08: openFcs reads a Node Buffer that starts part-way into its allocation from the allocation's first byte", () => {
    // headless.ts ownBuffer: `bytes.slice().buffer` is the whole backing store for a Buffer.
    const bytes = fixtureFcs("D1.fcs");
    const expected = summary(openFcs(asView(bytes, "plain", 0), "D1.fcs"));
    expect(summary(openFcs(asView(bytes, "buffer", 64), "D1.fcs"))).toEqual(expected);
  });

  it.fails("[XF:E08.savedFcs-offset] E08: savedFcs of one data set reads a Node Buffer view from its allocation's first byte", () => {
    // saveWorkspace.ts savedFcs: `bytes.slice().buffer` again; listFcsDataSets then meets the junk.
    const bytes = fixtureFcs("D1.fcs");
    const plain = savedFcs(asView(bytes, "plain", 0), "D1.fcs", 0);
    const viewed = savedFcs(asView(bytes, "buffer", 64), "D1.fcs", 0);
    expect(viewed.name).toBe(plain.name);
    expect(Array.from(viewed.bytes)).toEqual(Array.from(plain.bytes));
  });

  describe("a linked workspace evaluated over FCS bytes given as views", () => {
    const names = ["D1.fcs", "D2.fcs"];
    const gated = names.map((n) => importGatingOnto(openFcs(fixtureFcs(n), n), n, fixtureGatingMl({ tailorFor: "D2.fcs" }), "tree.xml"));
    const ws = saveWorkspace(gated.map((g, i) => ({ gated: g, bytes: fixtureFcs(names[i]) })), { portable: false, renames: [], app: "GateLab test" });
    const countsOf = async (view: View, offset: number, wsView: View = "plain") => {
      const files = await openWorkspace(
        asView(ws.bytes, wsView, offset),
        "linked.gatelab",
        names.map((n) => ({ name: n, path: `/synthetic/${n}`, bytes: asView(fixtureFcs(n), view, offset) })),
      );
      return files.map((f) => populationCounts(f).map((c) => `${f.file}|${c.path.join(" > ")}|${c.events}`)).flat();
    };

    it("subarray views give the counts plain arrays give", async () => {
      const expected = await countsOf("plain", 0);
      expect(expected.length).toBeGreaterThan(2);
      expect(findPopulation(gated[0].tree, "B1")).toBeTruthy();
      for (const offset of [1, 64, 255]) expect(await countsOf("subarray", offset, "subarray"), `offset ${offset}`).toEqual(expected);
    });

    it.fails("[XF:E08.files-offset-64] E08: Node Buffer views of the FCS files at offset 64 fail where plain arrays give counts", async () => {
      // workspace.ts readSample: `bytes.slice()).buffer` is the Buffer's whole allocation.
      expect(await countsOf("buffer", 64)).toEqual(await countsOf("plain", 0));
    });
  });
});
