// @vitest-environment jsdom

// H-D4, GateLab's side (David, 2026-12-16, decision 3): GateLabR refuses Apply on counts that
// CATALYST may have compensated in place (compCytof(overwrite = TRUE), the matrix kept in
// metadata(sce)$spillover). Its refusal is the error response every failed Apply sends, in place of
// the first progress message and before any chunk:
//   "gatelabr-host-response": { requestId, ok: false, result: null, error: "Compensation Apply refused: ..." }
// GateLab shows the text as it comes, applies nothing, changes no layer, and does not fall back to
// its own NNLS. The host here is GateLab's Shiny adapter over a fake Shiny that sends exactly that.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { GateLabHostProvider } from "./host/HostContext";
import { createShinySceHost, type GateLabShinyManifest } from "./host/shinySceHost";
import { CompensationManager } from "./engine/compensationManager";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));

const dataset = {
  contractVersion: 1,
  id: "sce",
  label: "Hosted SCE",
  instrument: "cytof",
  eventCount: 3,
  channels: [
    { id: "CD45", label: "CD45", pnn: "Y89Di", pns: "CD45" },
    { id: "Barcode", label: "Barcode", pnn: "In113Di", pns: "Barcode" },
  ],
  assays: [{ id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 0, encoding: "channel-major-float32-le" }],
  defaultAssayId: "counts",
  compensationMatrix: {
    kind: "cytof-spillover",
    name: "metadata(sce)$spillover",
    sourceChannels: ["Y89Di", "In113Di"],
    receiverChannels: ["Y89Di", "In113Di"],
    matrix: [[1, 0.1], [0.05, 1]],
  },
  samples: [{
    id: "sample-0", label: "D1", eventCount: 3, metadata: { donor: "D1" },
    assayByteLength: 24, eventIndexEncoding: "uint32-le", eventIndexByteLength: 12,
  }],
} as const;

// Channel-major: Y89Di then In113Di.
const counts = new Float32Array([100, 200, 300, 1000, 2000, 3000]);

// The GateLabR message, as its session confirmed it (assay name and metadata entry vary).
const REFUSAL =
  "Compensation Apply refused: the source assay 'counts' is taken as uncompensated from its name alone, and metadata(sce)$spillover " +
  "holds a spillover matrix. In mass cytometry data that is what CATALYST::compCytof(overwrite = TRUE) leaves after compensating " +
  "'counts' in place, so its values may be compensated already, and an Apply would compensate them twice. State what it is with " +
  "metadata(sce)$gatelabr_assay_roles <- list(`counts` = \"counts\") for uncompensated values, or \"compensated\". " +
  "Then apply again if it is uncompensated.";

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  delete (window as { Shiny?: unknown }).Shiny;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle(ms = 30): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}

/** App on GateLab's Shiny adapter; the fake Shiny answers an Apply with GateLabR's refusal. */
function mountRefusingHost() {
  const handlers = new Map<string, (message: unknown) => void>();
  const applyRequests: string[] = [];
  const setInputValue = vi.fn((name: string, value: unknown) => {
    if (name !== "gatelabr_host_request") return;
    const request = value as { requestId: string; operation: string };
    if (request.operation !== "apply-compensation") return;
    applyRequests.push(request.requestId);
    // In place of the first progress message, before any chunk; nothing is written to the SCE.
    queueMicrotask(() => handlers.get("gatelabr-host-response")!({
      requestId: request.requestId, ok: false, result: null, error: REFUSAL,
    }));
  });
  window.Shiny = {
    addCustomMessageHandler(type, handler) { handlers.set(type, handler); },
    setInputValue,
    shinyapp: { isConnected: () => true },
  };
  const fetchImpl = vi.fn(async (url: string) => new Response(
    url.includes("events") ? new Uint32Array([0, 1, 2]) : counts.slice(),
    { status: 200 },
  ));
  const host = createShinySceHost({ fetchImpl: fetchImpl as unknown as typeof fetch });
  handlers.get("gatelabr-host-manifest")!({
    contractVersion: 1,
    datasets: [dataset],
    resources: [{ datasetId: "sce", sampleId: "sample-0", eventIndexUrl: "session/events", assayUrls: { counts: "session/counts" } }],
  } as unknown as GateLabShinyManifest);
  act(() => root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>));
  return { applyRequests, fetchImpl };
}

async function applyOfferedMatrix(): Promise<void> {
  const tab = [...container.querySelectorAll<HTMLButtonElement>('[role="tab"]')]
    .find((candidate) => candidate.textContent?.trim() === "Compensation")!;
  await act(async () => { tab.click(); });
  for (let attempt = 0; attempt < 100 && !container.querySelector('input[aria-label="Choose CyTOF spillover matrix"]'); attempt++) await settle(50);
  const matrixText = ["channel,Y89Di,In113Di", "Y89Di,1,0.1", "In113Di,0.05,1"].join("\n");
  const input = container.querySelector<HTMLInputElement>('input[aria-label="Choose CyTOF spillover matrix"]')!;
  const file = new File([matrixText], "spillover.csv", { type: "text/csv" });
  if (typeof file.text !== "function") Object.defineProperty(file, "text", { value: async () => matrixText });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const apply = [...container.querySelectorAll<HTMLButtonElement>("button")]
    .find((button) => button.textContent === "Apply NNLS compensation")!;
  expect(apply.disabled).toBe(false);
  await act(async () => { apply.click(); });
  await settle(60);
}

describe("GateLabR's refusal of Apply (H-D4)", () => {
  it("is shown as it comes; nothing is applied, no layer changes, and GateLab's own NNLS is not run", async () => {
    const localApply = vi.spyOn(CompensationManager.prototype, "apply");
    const { applyRequests, fetchImpl } = mountRefusingHost();
    for (let attempt = 0; attempt < 100 && !container.querySelector('[role="tab"]'); attempt++) await settle(50);
    await settle();
    const assayReads = fetchImpl.mock.calls.length;
    await applyOfferedMatrix();
    expect(applyRequests).toHaveLength(1);
    // The text as GateLabR sent it, whole.
    expect(container.textContent).toContain(REFUSAL);
    // Applied nothing: no compensated layer, no "Applied" result, no assay read after the refusal.
    expect(container.textContent).not.toMatch(/Applied/);
    expect(container.textContent).not.toContain("gatelab_compensated");
    expect(fetchImpl.mock.calls.length).toBe(assayReads);
    // No fallback to GateLab's own NNLS.
    expect(localApply).not.toHaveBeenCalled();
    // The status line no longer says the Apply is running in R.
    const status = container.querySelector(".gl-status-line")?.textContent ?? "";
    expect(status).not.toMatch(/Applying/);
    expect(status).toContain("Compensation not applied in R · previous assay unchanged");
  });
});
