// @vitest-environment jsdom

// The Check view reads an included receiver-only channel as an identity emitter, as the NNLS solve
// does (#906). A pair whose source is such a channel can be read "below the floor", and was
// offered "Stage …", but the matrix has no row for that source, so the click staged nothing and
// said nothing. Such a pair is now offered no Stage, and the row says why.
//
// Synthetic CyTOF file, 2,500 events: R (Nd144Di, a receiver-only channel of the matrix) rises
// 0, 3, …, 7497; D (Nd145Di, CD8) is exactly 3% of R (an M+1 spill the matrix does not hold).
// Profile: sources [Nd145Di], receivers [Nd144Di, Nd145Di], every off-diagonal 0; both included.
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

const R = "Nd144Di", D = "Nd145Di";
const N = 2500;

function sample(): Sample {
  const rising = Float32Array.from({ length: N }, (_, i) => 3 * i);
  const fcs: FcsFile = {
    version: "FCS3.1", nEvents: N, instrument: "cytof", keywords: {},
    channels: [
      { index: 0, name: R, marker: "Barcode", bits: 32, range: 100_000 },
      { index: 1, name: D, marker: "CD8", bits: 32, range: 100_000 },
    ],
    columns: [rising, Float32Array.from(rising, (v) => 0.03 * v)],
    spillover: null,
  };
  return new Sample(fcs);
}

async function profile(): Promise<CompensationProfileRecord> {
  const matrix = validateAndCanonicalizeCompensationMatrix({
    sourceChannels: [D], receiverChannels: [R, D], matrix: [[0, 1]],
  }, "cytof-spillover");
  if (!matrix.ok) throw new Error("fixture matrix failed: " + JSON.stringify(matrix.errors));
  return createCompensationBaselineProfile({
    kind: "cytof-spillover", method: "nnls", solverVersion: CYTOF_NNLS_SOLVER_VERSION, solverSettings: DEFAULT_CYTOF_NNLS_SETTINGS,
    matrix: matrix.value, includedChannels: [R, D],
  }, {
    profileId: "rd-profile", name: "RD matrix", createdAt: "2026-12-10T00:00:00.000Z",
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
        matrixSourceIndex: p.scientific.matrix.sourceChannels.indexOf(pnn) < 0 ? null : p.scientific.matrix.sourceChannels.indexOf(pnn), matrixReceiverIndex: receiverIndex,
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
const rowFor = (source: string, receiver: string) =>
  [...host.querySelectorAll<HTMLTableRowElement>(".gl-comp-screen-table tbody tr")]
    .find((r) => r.textContent?.includes(`${source} → ${receiver}`)) ?? null;
const settle = async () => {
  for (let turn = 0; turn < 400; turn++) {
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    if (host.querySelector(".gl-comp-screen-scope")?.textContent?.includes("pairs read")) return;
  }
  throw new Error("the screen did not finish");
};

describe("the Check view on a pair whose source is a receiver-only channel", () => {
  it("offers no Stage the matrix cannot hold, and says why", async () => {
    const s = sample();
    const p = await profile();
    install(s, p);
    act(() => root.render(
      <I18nProvider>
        <CompensationTab sample={s} compensationOn installedProfile={p} installedBaselineProfile={p}
          onApplyProfile={async () => {}} visible stateKey="w:screen-receiver-only" />
      </I18nProvider>,
    ));
    act(() => tab("Check").click());
    await settle();
    const row = rowFor(R, D);
    expect(row, "R → D is listed under Needs a look").not.toBeNull();
    expect(row!.textContent).toContain("Possible missing coefficient");
    expect([...row!.querySelectorAll<HTMLButtonElement>("button")].some((b) => b.textContent?.startsWith("Stage"))).toBe(false);
    expect(row!.textContent).toContain(`The matrix has no ${R} row to stage 3.00% in.`);
  });
});
