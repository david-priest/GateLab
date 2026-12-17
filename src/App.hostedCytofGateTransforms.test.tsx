// @vitest-environment jsdom
// The hosted restore of a workspace of legacy CyTOF gates gives each gate the transform its
// samples read it in (gating/cytofGateTransforms.ts), and the memberships the next Save to SCE
// sends GateLabR are the ones the legacy gates gave, event by event. The restore reads each sample
// at the cofactor the workspace saved for it (H-D1), so a file at another cofactor gets its copy
// here too, as in workflows/sessionFromWorkspace.cytofTransforms.test.ts. Synthetic samples D1/D2/D3.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GATELAB_DATASET_CONTRACT_VERSION, type GateLabHostDatasetDescriptor } from "./host/datasetContract";
import { GATELAB_HOST_CONTRACT_VERSION, type GateLabHostAdapter } from "./host/contracts";
import type { GateLabHostWorkspaceEnvelope } from "./host/workspaceContract";
import { CYTOF_CHANNELS, cytofColumns, cytofSample, legacyTree, masksByPath } from "./gating/cytofGateTransforms.fixture";
import { packMembership } from "./headless/headless";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
vi.mock("./plots/loadPlots", () => ({
  loadMiniPlots: () => ({ renderStrategyGrid: vi.fn(), renderMultiStrategyGrid: vi.fn(), renderIllustrationGrid: vi.fn(), renderMiniPlot: vi.fn() }),
  loadPlots: () => ({ CytofD3: {}, bus: { on: vi.fn(), off: vi.fn(), emit: vi.fn() } }),
}));

import App from "./App";
import { GateLabHostProvider } from "./host/HostContext";

const N = 200;
const DONORS = [1, 2, 3];
const COFACTORS = [5, 10, 5];
/** A sample of donor `d`'s N events at `cofactor`, as the host sends them. */
const sampleOf = (d: number, cofactor: number) => cytofSample(d, cofactor, N);

function bufferOf(values: Float32Array | Uint32Array): ArrayBuffer {
  return values.buffer.slice(values.byteOffset, values.byteOffset + values.byteLength) as ArrayBuffer;
}

function dataset(): GateLabHostDatasetDescriptor {
  return {
    contractVersion: GATELAB_DATASET_CONTRACT_VERSION,
    id: "sce-cytof",
    label: "Synthetic SCE",
    instrument: "cytof",
    eventCount: N * DONORS.length,
    channels: CYTOF_CHANNELS.map((name) => ({ id: name, label: name, pnn: name })),
    assays: [{ id: "counts", label: "counts", role: "counts", coordinateSpace: "linear", revision: 0, encoding: "channel-major-float32-le" }],
    defaultAssayId: "counts",
    samples: DONORS.map((d, i) => ({
      id: `sample-${i}`, label: `D${d}`, eventCount: N, metadata: { condition: d === 1 ? "treated" : "control" },
      assayByteLength: N * CYTOF_CHANNELS.length * 4, eventIndexEncoding: "uint32-le", eventIndexByteLength: N * 4,
    })),
  } as GateLabHostDatasetDescriptor;
}

function workspaceJson(): string {
  const t = legacyTree();
  return JSON.stringify({
    format: "gatelab-workspace",
    version: 2,
    workspaceId: "ws-hosted-cytof",
    savedAt: "2026-12-15T00:00:00.000Z",
    app: "GateLab",
    samples: DONORS.map((d, i) => ({
      sampleId: `sce-cytof:sample-${i}`, fileName: `D${d}`, dataPath: `data/${i}_D${d}.fcs`, logicleW: {}, compensationOn: false,
      instrumentMode: "cytof", cytofCofactor: COFACTORS[i],
    })),
    activeSample: 0,
    gating: { ...t, active_population_id: t.root_population_id, selected_gate_id: null },
    scales: { globalScales: {} },
    display: { xChannel: "Nd142Di", yChannel: "Nd144Di", mode: "pseudocolor", maxEvents: 50000, contourThreshold: 5 },
  });
}

interface Write { reason: string; workspaceJson: string; expectedRevision: number; memberships?: unknown }

function hostWith(envelope: GateLabHostWorkspaceEnvelope): { host: GateLabHostAdapter; writes: Write[] } {
  const writes: Write[] = [];
  const host: GateLabHostAdapter = {
    contractVersion: GATELAB_HOST_CONTRACT_VERSION,
    id: "test-r-host",
    kind: "r-sce",
    label: "Test R host",
    capabilities: {
      dataSources: { fcsFiles: false, singleCellExperiment: true },
      dataModel: { multipleAssays: true, sampleMetadata: true, writeBackColumns: true },
      persistence: { workspaceFiles: false, hostObject: true, fileSystemAccess: false, directoryAccess: false },
      compute: { location: "host" },
    },
    datasets: {
      async listDatasets() { return [dataset()]; },
      async readAssay(_datasetId, sampleId) {
        const i = Number(sampleId.split("-")[1]);
        const columns = cytofColumns(DONORS[i], N);
        const out = new Float32Array(N * columns.length);
        columns.forEach((column, c) => out.set(column, c * N));
        return bufferOf(out);
      },
      async readEventIndex(_datasetId, sampleId) {
        const i = Number(sampleId.split("-")[1]);
        return bufferOf(Uint32Array.from({ length: N }, (_, e) => i * N + e));
      },
    },
    workspaces: {
      async readWorkspace() { return envelope; },
      async writeWorkspace(request: Write & { clientRevision: number }) {
        writes.push(request);
        return { revision: request.expectedRevision + 1, clientRevision: request.clientRevision, savedAt: "2026-12-15T00:00:00Z" };
      },
    },
  } as GateLabHostAdapter;
  return { host, writes };
}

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function settle(ms = 30): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, ms)); });
}
const button = (label: string) => [...container.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim().startsWith(label))!;

describe("the hosted restore of legacy CyTOF gates", () => {
  it("records the transform the samples read them in, and the memberships saved to the SCE are the ones the legacy gates gave", async () => {
    // The workspace records another cofactor for D2, as a workspace file would. The hosted restore
    // reads each sample at the cofactor saved for it, as the file open does (H-D1; before, every
    // sample at the assay's default), so D2 gets its own copy of the tree read at 10.
    const { host, writes } = hostWith({ contractVersion: 1, datasetId: "sce-cytof", sourceFormat: "gatelab-workspace", revision: 1, workspaceJson: workspaceJson() });
    await act(async () => {
      root.render(<GateLabHostProvider host={host}><App /></GateLabHostProvider>);
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await settle();
    await settle();
    expect(container.textContent).toContain("Restored 5 gates");
    expect(container.querySelector(".gl-transform-copies-line")?.textContent).toContain("D2 is shown at another arcsinh cofactor than the other files");

    await act(async () => { button("Save to SCE").click(); });
    await settle();
    const explicit = writes.filter((w) => w.reason === "explicit");
    expect(explicit.length).toBeGreaterThan(0);
    const last = explicit.at(-1)!;
    const saved = JSON.parse(last.workspaceJson) as {
      samples: { cytofCofactor?: number }[];
      gating: { gates: Record<string, { transforms?: unknown }>; hierarchies: { id: string }[] };
    };
    const cofactor = 5;
    expect(saved.samples.map((s) => s.cytofCofactor)).toEqual(COFACTORS);
    const copy = (saved.gating.hierarchies as { id: string; owner_sample_id?: string }[]).find((h) => h.owner_sample_id === "sce-cytof:sample-1")!;
    expect(saved.gating.hierarchies.map((h) => h.id)).toEqual(["main", copy.id]);
    expect(saved.gating.gates["g-live"].transforms).toEqual({ Nd142Di: { kind: "asinh", cofactor }, Nd144Di: { kind: "asinh", cofactor } });
    expect(saved.gating.gates["g-cells"].transforms).toEqual({ Time: { kind: "identity" }, Event_length: { kind: "identity" } });

    // The memberships sent with the save, against the legacy tree on each sample's events at the
    // cofactor saved for it: D2's from its copy.
    const memberships = last.memberships as { populations: { hierarchyId: string; populationName: string; sampleMasks: { membershipBitsBase64: string }[] }[] };
    const tree = legacyTree();
    DONORS.forEach((d, i) => {
      const legacy = masksByPath(sampleOf(d, COFACTORS[i]), tree);
      const hierarchyId = i === 1 ? copy.id : "main";
      for (const [path, mask] of legacy) {
        const name = path.split(" > ").at(-1)!;
        const sent = memberships.populations.find((p) => p.hierarchyId === hierarchyId && p.populationName === name)!;
        expect(sent.sampleMasks[i].membershipBitsBase64, `D${d} ${path}`).toBe(packMembership(mask));
      }
    });
  });
});
