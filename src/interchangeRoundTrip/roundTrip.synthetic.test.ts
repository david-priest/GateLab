// @vitest-environment jsdom
// The synthetic workspace the round trips start from: every population holds some events and not
// all of its parent's, so a round trip that moves events has events to move.
import { describe, expect, it } from "vitest";
import { AXES, COMPENSATIONS, FILES, GATE_KINDS, eventsByPath, openForCase, treeFor } from "./harness";

describe("interchange round trip: the synthetic workspace", () => {
  for (const gate of GATE_KINDS) for (const axis of AXES) {
    it(`${gate} / ${axis}: every population holds events, and fewer than its parent`, () => {
      for (const comp of COMPENSATIONS) for (const file of FILES) {
        const s = openForCase(file, comp);
        const tree = treeFor(gate, axis, (pnn) => s.channels.find((c) => c.pnn === pnn)!.key);
        const events = eventsByPath(s, tree);
        for (const [path, held] of events) {
          const parent = path.includes(" > ") ? events.get(path.slice(0, path.lastIndexOf(" > ")))! : null;
          const of = parent ? parent.length : s.fcs.nEvents;
          expect(held.length, `${file.name} ${comp} ${path}`).toBeGreaterThan(0);
          expect(held.length, `${file.name} ${comp} ${path}`).toBeLessThan(of);
        }
      }
    });
  }

  it("compensation changes what the gates hold", () => {
    const counts = COMPENSATIONS.map((comp) => {
      const s = openForCase(FILES[0], comp);
      const tree = treeFor("polygon", "linear", (pnn) => s.channels.find((c) => c.pnn === pnn)!.key);
      return [...eventsByPath(s, tree).values()].map((e) => e.length).join();
    });
    // none and off gate the same values; the file's matrix and the installed one each change them.
    expect(counts[0]).toBe(counts[1]);
    expect(new Set([counts[1], counts[2], counts[3]]).size).toBe(3);
  });
});
