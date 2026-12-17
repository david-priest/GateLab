import { describe, expect, it } from "vitest";
import { DEFAULT_GATING_FONT_SIZES } from "../plots/GatingPlot";
import { DEFAULT_GATE_LABEL_BACKGROUND, DEFAULT_GATE_LINE_WIDTH } from "../plots/gateInk";
import { normalizeLayoutWorkspace } from "../engine/layout";
import { newEmptyWorkspaceCompensationState, WORKSPACE_VERSION_3 } from "../engine/workspaceV3";
import type { WorkspaceCompensationState } from "../engine/workspaceCompensation";
import {
  DEFAULT_POINT_ALPHA,
  DEFAULT_POINT_SIZE,
  restoreStoredHierarchy,
  sessionFromWorkspace,
  type OpenedWorkspace,
  type SessionEntry,
  type SessionSample,
  type SessionSource,
  type WorkspaceSession,
} from "./workspaceSession";

// Synthetic workspaces and samples only: D1/D2 files, treated/control metadata.

function fakeSample(channels: readonly string[], instrumentMode: "auto" | "flow" | "cytof" = "flow"): SessionSample {
  return {
    instrumentMode,
    index: (key: string) => {
      const i = channels.indexOf(key);
      return i < 0 ? undefined : i;
    },
    defaultChannelIndices: () => [2, 3],
    displayCoordinateBindingKey: (key: string) => `display:${key}`,
  } as SessionSample;
}

const CHANNELS = ["FSC-A", "SSC-A", "CD4", "CD8", "CD3"];
function entries(): SessionEntry[] {
  return [
    { id: "file-D1", name: "D1.fcs", sample: fakeSample(CHANNELS, "flow") },
    { id: "file-D2", name: "D2.fcs", sample: fakeSample(CHANNELS, "cytof") },
  ];
}

const GATING = {
  gates: {
    g1: { id: "g1", name: "Lymphocytes" },
    g2: { id: "g2", name: "T cells" },
  },
  gate_order: ["g1", "g2"],
  populations: {
    root: { id: "root", gate_refs: [] },
    lymph: { id: "lymph", gate_refs: [{ gate_id: "g1" }] },
  },
  root_population_id: "root",
  active_population_id: "lymph",
  selected_gate_id: "g1",
  hierarchies: [{ id: "h1", name: "Tree 1" }, { id: "h2", name: "Tree 2" }],
  active_hierarchy_id: "h1",
  stored_hierarchies: [{ id: "h2", name: "Tree 2", populations: { p: { id: "p", gate_refs: [{ gate_id: "g2" }] } } }],
  perFileHierarchies: true,
  groups: [{ id: "grp-treated", name: "treated" }],
};

/** A version 2 workspace with every display setting the session reads set to a non-default value. */
function v2Workspace(overrides: Record<string, unknown> = {}): OpenedWorkspace {
  return {
    version: 2,
    workspaceId: "ws-D",
    activeSample: 1,
    savedAt: "2026-12-15T00:00:00.000Z",
    samples: [
      {
        dataPath: "D1.fcs",
        metadata: { condition: "treated" },
        hierarchyId: "h2",
        groupId: "grp-treated",
        division: { channelKey: "CD4", boundaries: [1, 2], n: 3, colName: "div" },
      },
      {
        dataPath: "D2.fcs",
        metadata: { condition: "control" },
        division: { channelKey: "missing", boundaries: [1], n: 2, colName: "div", coordinateBindingKey: "saved:CD8" },
      },
    ],
    scales: { lockBetweenFiles: false },
    display: {
      mode: "contour",
      maxEvents: 1234,
      contourThreshold: 3,
      contourLevels: 7,
      densityColorPower: 2,
      xChannel: "CD3",
      yChannel: "old-CD8",
      fontSizes: { tick: 9 },
      paneWidths: { left: 1200, right: 400 },
      pointAlpha: 0.5,
      pointSize: 1.5,
      colouredGates: true,
      gateLineWidth: 2,
      gateLabelBackground: 0.5,
      branchGatesOnly: false,
      showUnownedGates: false,
      matrixNumbers: null,
    },
    gating: GATING,
    metadataColumns: [{ name: "condition" }],
    populationMetadata: { lymph: { note: "treated" } },
    populationMetaColumns: [{ name: "note" }],
    illustrationPresets: [],
    ...overrides,
  } as unknown as OpenedWorkspace;
}

function v3Workspace(compensation: WorkspaceCompensationState, boundProfiles: readonly (string | null)[]): OpenedWorkspace {
  const v2 = v2Workspace() as unknown as { samples: Record<string, unknown>[] };
  return {
    ...v2,
    version: WORKSPACE_VERSION_3,
    compensation,
    samples: v2.samples.map((sample, index) => ({
      ...sample,
      assay: { compensatedLayer: boundProfiles[index] === null ? null : { profileId: boundProfiles[index] } },
    })),
  } as unknown as OpenedWorkspace;
}

const IDENTITY = { workspaceId: "ws-D", wsHandle: null, driveTarget: null, wsName: "D.gatelab", wsStorage: "reference" as const };
const remap = (key: string) => (key === "old-CD8" ? "CD8" : key);
function fileSource(overrides: Partial<Extract<SessionSource, { kind: "file" }>> = {}): SessionSource {
  return {
    kind: "file",
    metadata: { "file-D1": { condition: "treated" } },
    divisionProfiles: {},
    fileHierarchies: { "file-D1": "h2" },
    fileGroups: { "file-D1": "grp-treated" },
    currentKey: remap,
    ...overrides,
  };
}

describe("sessionFromWorkspace, a version 2 workspace file", () => {
  it("reads every display setting, the panes and the identity it is given", () => {
    const { session } = sessionFromWorkspace(v2Workspace(), entries(), { activeIdx: 1, identity: IDENTITY, from: fileSource() });
    expect(session).toMatchObject({
      ...IDENTITY,
      instrumentMode: "cytof",
      mode: "contour",
      maxEvents: 1234,
      contourThreshold: 3,
      contourLevels: 7,
      densityColorPower: 2,
      branchGatesOnly: false,
      showUnownedGates: false,
      colouredGates: true,
      gateLineWidth: 2,
      gateLabelBackground: 0.5,
      matrixNumbers: null,
      pointAlpha: 0.5,
      pointSize: 1.5,
      gatingFontSizes: { ...DEFAULT_GATING_FONT_SIZES, tick: 9 },
      xIdx: 4,
      // A saved channel key is read as GateLab names it now.
      yIdx: 3,
      xRange: null,
      yRange: null,
      lockScalesBetweenFiles: false,
      // Clamped to 900.
      leftWidth: 900,
      autoSizePopulations: false,
      metadata: { "file-D1": { condition: "treated" } },
      metadataColumns: [{ name: "condition" }],
      populationMetadata: { lymph: { note: "treated" } },
      populationMetaColumns: [{ name: "note" }],
      divisionProfiles: {},
      workspaceCompensation: newEmptyWorkspaceCompensationState(),
    });
    expect(typeof session.sideWidth).toBe("number");
    // The fields read beside the workspace are the caller's.
    for (const key of ["titrationRecord", "miflowcytAuthor", "minEvents", "gatingStates", "tailoringReasons"]) {
      expect(key in session).toBe(false);
    }
  });

  it("falls back to the defaults for settings an older workspace did not save, and leaves the panes alone", () => {
    const ws = v2Workspace({
      display: { mode: "dots", maxEvents: 0, contourThreshold: 5, xChannel: "nope", yChannel: "nope" },
      scales: {},
    });
    const { session } = sessionFromWorkspace(ws, entries(), { activeIdx: 0, identity: IDENTITY, from: fileSource() });
    expect(session).toMatchObject({
      mode: "dots",
      maxEvents: 0,
      contourLevels: 10,
      branchGatesOnly: true,
      showUnownedGates: true,
      colouredGates: false,
      gateLineWidth: DEFAULT_GATE_LINE_WIDTH,
      gateLabelBackground: DEFAULT_GATE_LABEL_BACKGROUND,
      pointAlpha: DEFAULT_POINT_ALPHA,
      pointSize: DEFAULT_POINT_SIZE,
      gatingFontSizes: DEFAULT_GATING_FONT_SIZES,
      xIdx: 2,
      yIdx: 3,
      lockScalesBetweenFiles: true,
      instrumentMode: "flow",
    });
    expect("leftWidth" in session).toBe(false);
    expect("sideWidth" in session).toBe(false);
    expect("autoSizePopulations" in session).toBe(false);
  });

  it("loads the gating with parked hierarchies restored and the per-file trees it was given", () => {
    const { load } = sessionFromWorkspace(v2Workspace(), entries(), { activeIdx: 0, identity: IDENTITY, from: fileSource() });
    expect(load).toMatchObject({
      type: "loadWorkspace",
      gates: GATING.gates,
      gate_order: ["g1", "g2"],
      root_population_id: "root",
      active_population_id: "lymph",
      selected_gate_id: "g1",
      hierarchies: GATING.hierarchies,
      active_hierarchy_id: "h1",
      file_hierarchies: { "file-D1": "h2" },
      groups: GATING.groups,
      file_groups: { "file-D1": "grp-treated" },
    });
    expect(load.stored_hierarchies?.[0].gate_order).toEqual(["g2"]);
  });

  it("puts every file on the first tree when per-file hierarchies were off", () => {
    const ws = v2Workspace({ gating: { ...GATING, perFileHierarchies: false } });
    const { load } = sessionFromWorkspace(ws, entries(), { activeIdx: 0, identity: IDENTITY, from: fileSource() });
    expect(load.file_hierarchies).toEqual({});
    expect(load.file_groups).toEqual({ "file-D1": "grp-treated" });
  });

  it("restores a workspace saved without a Layout to the default Layout", () => {
    const { session } = sessionFromWorkspace(v2Workspace(), entries(), { activeIdx: 0, identity: IDENTITY, from: fileSource() });
    expect(session.layoutWorkspace.sheets).toHaveLength(normalizeLayoutWorkspace(undefined).sheets.length);
    expect(session.layoutWorkspace.sheets[0].followFigureStyle).not.toBe(true);
  });
});

describe("sessionFromWorkspace, a version 3 workspace", () => {
  it("derives the active compensation profile from the samples' bindings", () => {
    const compensation = {
      ...newEmptyWorkspaceCompensationState(),
      lineages: [{ records: [{ profileId: "profile-A" }] }],
    } as unknown as WorkspaceCompensationState;
    const { session } = sessionFromWorkspace(v3Workspace(compensation, ["profile-A", null]), entries(), { activeIdx: 0, identity: IDENTITY, from: fileSource() });
    expect(session.workspaceCompensation.activeProfileId).toBe("profile-A");
  });

  it("keeps an active profile the workspace states", () => {
    const compensation = { ...newEmptyWorkspaceCompensationState(), activeProfileId: null } as unknown as WorkspaceCompensationState;
    const { session } = sessionFromWorkspace(v3Workspace(compensation, ["profile-A", "profile-A"]), entries(), { activeIdx: 0, identity: IDENTITY, from: fileSource() });
    expect(session.workspaceCompensation).toBe(compensation);
  });
});

describe("sessionFromWorkspace, the hosted restore", () => {
  const hosted: SessionSource = {
    kind: "hosted",
    hostMetadata: { "file-D1": { batch: "1" }, "file-D2": { batch: "2" } },
    hostColumns: ["batch"],
  };

  it("restates division bindings on the loaded samples and merges the SCE's colData with saved columns", () => {
    const { session, load } = sessionFromWorkspace(v2Workspace(), entries(), { activeIdx: 0, identity: IDENTITY, from: hosted });
    expect(session.divisionProfiles).toEqual({
      "file-D1": { channelKey: "CD4", boundaries: [1, 2], n: 3, colName: "div", coordinateBindingKey: "display:CD4" },
      "file-D2": { channelKey: "missing", boundaries: [1], n: 2, colName: "div", coordinateBindingKey: "saved:CD8" },
    });
    expect(session.metadata).toEqual({
      "file-D1": { batch: "1", condition: "treated" },
      "file-D2": { batch: "2", condition: "control" },
    });
    expect(session.metadataColumns.map(({ name }) => name)).toEqual(["batch", "condition"]);
    expect(load.file_hierarchies).toEqual({ "file-D1": "h2" });
    expect(load.file_groups).toEqual({ "file-D1": "grp-treated" });
  });

  it("marks a division channel the sample lacks as unavailable", () => {
    const ws = v2Workspace();
    (ws.samples[1] as { division?: { coordinateBindingKey?: string } }).division!.coordinateBindingKey = undefined;
    const { session } = sessionFromWorkspace(ws, entries(), { activeIdx: 0, identity: IDENTITY, from: hosted });
    expect(session.divisionProfiles["file-D2"].coordinateBindingKey).toBe("unavailable:missing");
  });

  it("assigns no per-sample record when the SCE's sample count differs from the workspace's", () => {
    const one = entries().slice(0, 1);
    const { session, load } = sessionFromWorkspace(v2Workspace(), one, { activeIdx: 0, identity: IDENTITY, from: hosted });
    expect(session.divisionProfiles).toEqual({});
    expect(session.metadata).toEqual({ "file-D1": { batch: "1" } });
    expect(load.file_hierarchies).toEqual({});
    expect(load.file_groups).toEqual({});
  });

  it("keeps the new sheet the app opened with for a workspace saved without a Layout", () => {
    const { session } = sessionFromWorkspace(v2Workspace(), entries(), { activeIdx: 0, identity: IDENTITY, from: hosted });
    expect(session.layoutWorkspace.sheets.every((sheet) => sheet.followFigureStyle === true)).toBe(true);
  });

  it("reads saved channel keys as they are, with no remapping", () => {
    const { session } = sessionFromWorkspace(v2Workspace(), entries(), { activeIdx: 0, identity: IDENTITY, from: hosted });
    // "old-CD8" is not a channel of the object's samples: the default y channel.
    expect(session.yIdx).toBe(3);
    expect(session.xIdx).toBe(4);
  });
});

describe("sessionFromWorkspace, the file and hosted paths", () => {
  // Fields that differ by design: which workspace it is and where it is kept, the metadata (the
  // SCE's colData merged in), the division bindings (a file open restates them before its commit)
  // and the Layout of a workspace saved without one.
  const BY_DESIGN = new Set<keyof WorkspaceSession>(["workspaceId", "wsHandle", "driveTarget", "wsName", "wsStorage", "metadata", "metadataColumns", "divisionProfiles", "layoutWorkspace"]);
  const rest = (session: Partial<WorkspaceSession>) =>
    Object.fromEntries(Object.entries(session).filter(([key]) => !BY_DESIGN.has(key as keyof WorkspaceSession)));

  for (const [label, ws] of [
    ["version 2", () => v2Workspace({ display: { ...(v2Workspace() as { display: object }).display, yChannel: "CD8" } })],
    ["version 3", () => v3Workspace(newEmptyWorkspaceCompensationState(), [null, null])],
  ] as const) {
    it(`give the same session for one ${label} workspace apart from the fields that differ by design`, () => {
      const file = sessionFromWorkspace(ws(), entries(), { activeIdx: 1, identity: IDENTITY, from: fileSource({ currentKey: (key) => key }) });
      const hostedOpen = sessionFromWorkspace(ws(), entries(), {
        activeIdx: 1,
        identity: { ...IDENTITY, wsName: "SCE D", wsHandle: null },
        from: { kind: "hosted", hostMetadata: {}, hostColumns: [] },
      });
      expect(rest(hostedOpen.session)).toEqual(rest(file.session));
      expect(hostedOpen.load).toEqual(file.load);
    });
  }

  it("give the same Layout when the workspace saved one", () => {
    const layout = normalizeLayoutWorkspace(undefined);
    const file = sessionFromWorkspace(v2Workspace({ layout }), entries(), { activeIdx: 0, identity: IDENTITY, from: fileSource() });
    const hostedOpen = sessionFromWorkspace(v2Workspace({ layout }), entries(), { activeIdx: 0, identity: IDENTITY, from: { kind: "hosted", hostMetadata: {}, hostColumns: [] } });
    expect(hostedOpen.session.layoutWorkspace).toEqual(file.session.layoutWorkspace);
  });
});

describe("restoreStoredHierarchy", () => {
  it("lifts the gates a parked tree uses out of the shared table when it has none of its own", () => {
    const restored = restoreStoredHierarchy(GATING.stored_hierarchies[0] as never, GATING.gates as never);
    expect(Object.keys(restored.gates)).toEqual(["g2"]);
    expect(restored.gate_order).toEqual(["g2"]);
    expect(restored.selected_pop_ids).toEqual([]);
  });

  it("keeps a parked tree's own gates", () => {
    const own = { ...GATING.stored_hierarchies[0], gates: { g9: { id: "g9" } } };
    const restored = restoreStoredHierarchy(own as never, GATING.gates as never);
    expect(restored.gates).toEqual({ g9: { id: "g9" } });
    expect(restored.gate_order).toEqual(["g9"]);
  });
});
