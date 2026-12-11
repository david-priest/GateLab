// @vitest-environment jsdom

// The CyTOF Check view must read the matrix the installed NNLS solve uses. The solve copies
// coefficients only between the profile's included channels; the Check view read every row of the
// profile matrix, so an excluded emitter's spill (C → B) was taken off the receiver and the view
// flagged the correct A → B coefficient (2%) as too high and offered 0.03% to stage.
//
// Synthetic file: A (Nd143Di, CD3) and C (Nd146Di, CD8) rise 0, 3, …, 7497 over 2,500 events; B
// (Nd144Di, CD4) is exactly 2% of A. Profile: A → B 0.02 (correct), C → B 0.02, C excluded.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { validateAndCanonicalizeCompensationMatrix } from "../engine/compensationProfile";
import { createCompensationBaselineProfile, type CompensationProfileRecord } from "../engine/compensationProfileRecord";
import { CYTOF_NNLS_SOLVER_VERSION, DEFAULT_CYTOF_NNLS_SETTINGS } from "../engine/cytofCompensationEngine";
import type { FcsFile } from "../engine/fcs";
import { Sample } from "../engine/sample";
import { CompensationTab } from "./CompensationTab";
import { I18nProvider } from "./i18n";
import { clearPersistedTabState } from "./tabState";

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  clearPersistedTabState();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  clearPersistedTabState();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  vi.unstubAllGlobals();
});

const A = "Nd143Di", B = "Nd144Di", C = "Nd146Di";
const N = 2500;

function sample(): Sample {
  const rising = Float32Array.from({ length: N }, (_, i) => 3 * i);
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: N, instrument: "cytof", keywords: {},
    channels: [
      { index: 0, name: A, marker: "CD3", bits: 32, range: 100_000 },
      { index: 1, name: B, marker: "CD4", bits: 32, range: 100_000 },
      { index: 2, name: C, marker: "CD8", bits: 32, range: 100_000 },
    ],
    columns: [rising, Float32Array.from(rising, (v) => 0.02 * v), Float32Array.from(rising)],
    spillover: null,
  };
  return new Sample(fcs);
}

async function profile(cToB = 0.02, included = [A, B]): Promise<CompensationProfileRecord> {
  const matrix = validateAndCanonicalizeCompensationMatrix({
    sourceChannels: [A, B, C], receiverChannels: [A, B, C],
    matrix: [[1, 0.02, 0], [0, 1, 0], [0, cToB, 1]],
  }, "cytof-spillover");
  if (!matrix.ok) throw new Error("fixture matrix failed");
  return createCompensationBaselineProfile({
    kind: "cytof-spillover", method: "nnls", solverVersion: CYTOF_NNLS_SOLVER_VERSION, solverSettings: DEFAULT_CYTOF_NNLS_SETTINGS,
    matrix: matrix.value, includedChannels: included,
  }, {
    profileId: "abc-profile", name: "ABC matrix", createdAt: "2026-12-10T00:00:00.000Z",
    origin: { type: "uploaded", fileName: "matrix.csv", format: "csv", sourceColumnHeader: "" },
  });
}

function install(s: Sample, p: CompensationProfileRecord): void {
  if (p.scientific.kind !== "cytof-spillover") throw new Error("not a mass-cytometry profile");
  const included = p.scientific.includedChannels;
  s.installCompensatedLayer({
    metadata: {
      profileId: p.profileId, profileHash: p.profileHash, matrixHash: p.matrixHash,
      kind: p.scientific.kind, method: p.scientific.method, includedPnns: included,
      channelBindings: p.scientific.matrix.receiverChannels.map((pnn, receiverIndex) => ({
        pnn, fcsColumnIndex: s.channels.find((c) => c.pnn === pnn)!.columnIndex,
        matrixSourceIndex: p.scientific.matrix.sourceChannels.indexOf(pnn), matrixReceiverIndex: receiverIndex,
        included: included.includes(pnn),
      })),
      transformBinding: { kind: "cytof-asinh", cofactor: 5 },
    },
    columns: included.map((pnn) => {
      const channel = s.channels.find((c) => c.pnn === pnn)!;
      return { pnn, fcsColumnIndex: channel.columnIndex, values: Float32Array.from(s.originalColumnData(s.index(channel.key)!)) };
    }),
  }, { activeLayer: "compensated" });
}

const tab = (name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('.gl-comp-workspace-tabs [role="tab"]')]
    .find((candidate) => candidate.textContent?.trim().startsWith(name))!;
const rows = () => [...host.querySelectorAll<HTMLTableRowElement>(".gl-comp-screen-table tbody tr")].map((r) => r.textContent ?? "");
const settle = async () => {
  for (let turn = 0; turn < 400; turn++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    if (host.querySelector(".gl-comp-screen-scope")?.textContent?.includes("pairs read")) return;
  }
  throw new Error("the screen did not finish");
};

async function readCheck(p: CompensationProfileRecord) {
  const s = sample();
  install(s, p);
  act(() => root.render(
    <I18nProvider>
      <CompensationTab sample={s} compensationOn installedProfile={p} installedBaselineProfile={p}
        onApplyProfile={async () => {}} visible stateKey="workspace-a:i01" />
    </I18nProvider>,
  ));
  act(() => tab("Check").click());
  await settle();
  const attention = { tab: tab("Check").textContent?.trim(), rows: rows() };
  const others = [...host.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.includes("Consistent"));
  if (others) act(() => others.click());
  const all = [...attention.rows, ...rows()];
  const ab = rows().find((r) => r.includes(`${A} → ${B}`)) ?? "";
  return { attention, abConsistent: /Consistent/.test(ab), excludedPairs: all.filter((r) => r.includes(C)) };
}

describe("The CyTOF Check view and an excluded channel", () => {
  it("control: with C included and no C → B coefficient, A → B reads consistent", async () => {
    const read = await readCheck(await profile(0, [A, B, C]));
    expect(read.attention).toEqual({ tab: "Check", rows: [] });
    expect(read.abConsistent).toBe(true);
  });

  it("reads A → B as consistent with the installed solve (C excluded) and lists no pair of the excluded channel", async () => {
    // Read against every row of the profile, A → B and C → B were both "Matrix above the events", each offering 0.03%.
    expect(await readCheck(await profile()))
      .toEqual({ attention: { tab: "Check", rows: [] }, abConsistent: true, excludedPairs: [] });
  });
});
