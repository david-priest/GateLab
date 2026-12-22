import { describe, expect, it } from "vitest";
import { newEmptyWorkspaceCompensationState } from "../engine/workspaceV3";
import {
  SESSION_FIELDS_NOT_MARKING_CHANGED,
  emptySession,
  savedSettingsDeps,
  sessionFromWorkspace,
  type OpenedWorkspace,
  type SavedSettingKey,
  type SavedSettings,
  type SessionSample,
  type WorkspaceSession,
} from "./workspaceSession";

/** The saved settings, written out: the type checks below fail if one is missing or extra. */
const SAVED_SETTING_KEYS = [
  "instrumentMode", "mode", "maxEvents", "contourThreshold", "contourLevels", "densityColorPower",
  "branchGatesOnly", "showUnownedGates", "colouredGates", "gateLineWidth", "gateLabelBackground",
  "pointAlpha", "pointSize", "gatingFontSizes", "xIdx", "yIdx", "lockScalesBetweenFiles",
  "illustrationPresets", "layoutWorkspace", "figureStyle",
  "metadata", "metadataColumns", "populationMetadata", "populationMetaColumns", "divisionProfiles",
  "gatingStates", "tailoringReasons", "titrationRecord", "miflowcytAuthor", "minEvents", "workspaceCompensation",
] as const satisfies readonly SavedSettingKey[];
type MissingSetting = Exclude<SavedSettingKey, (typeof SAVED_SETTING_KEYS)[number]>;
const noSettingMissing: [MissingSetting] extends [never] ? true : false = true;

/** Saved settings as a new workspace has them. */
function settings(): SavedSettings {
  const session = emptySession({ workspaceId: "ws-D1" });
  return {
    ...Object.fromEntries(SAVED_SETTING_KEYS.map((key) => [key, (session as Partial<WorkspaceSession>)[key]])),
    contourLevels: 10,
    branchGatesOnly: true,
    showUnownedGates: true,
  } as SavedSettings;
}

/** A value other than `value`, of a kind the setting holds. */
function changed(value: unknown): unknown {
  if (typeof value === "number") return value + 1;
  if (typeof value === "boolean") return !value;
  if (typeof value === "string") return `${value}-changed`;
  if (value === null || value === undefined) return { set: true };
  if (Array.isArray(value)) return [...value];
  return { ...(value as object) };
}

describe("dirty marking follows the session record", () => {
  it("classifies every session field as a saved setting or as not marking, with a reason", () => {
    expect(noSettingMissing).toBe(true);
    const notMarking = Object.keys(SESSION_FIELDS_NOT_MARKING_CHANGED);
    const all = new Set<string>([...SAVED_SETTING_KEYS, ...notMarking]);
    // emptySession plus the fields it leaves out is every field of WorkspaceSession.
    const everyField = [...Object.keys(emptySession({ workspaceId: "ws-D1" })), "contourLevels", "branchGatesOnly", "showUnownedGates", "leftWidth", "sideWidth", "autoSizePopulations"];
    expect([...all].sort()).toEqual([...new Set(everyField)].sort());
    expect(SAVED_SETTING_KEYS.filter((key) => notMarking.includes(key))).toEqual([]);
    for (const reason of Object.values(SESSION_FIELDS_NOT_MARKING_CHANGED)) expect(reason.length).toBeGreaterThan(10);
  });

  it("lists the fields that do not mark the workspace changed", () => {
    expect(Object.keys(SESSION_FIELDS_NOT_MARKING_CHANGED).sort()).toEqual([
      "activeTab", "autoSizePopulations", "chorusImport", "chorusSource", "controlAlpha", "controlFileId", "driveTarget",
      "excludedSampleIds", "flowJoReferences", "gatingPlotSide", "gatingPlots", "histogramView", "leftWidth",
      "markerColorPower", "matrixNumbers", "overlayBy", "overlayChannelKey", "overlayColDataColumn",
      "overlayMarkerPalette", "overlayPalette", "poolSelection", "sideWidth", "sizeByClass", "sizeByKey",
      "transformCopiesNote", "workspaceId", "wsHandle", "wsName", "wsStorage", "xRange", "yRange",
    ]);
  });

  it("marks the workspace changed when any saved setting changes", () => {
    const before = settings();
    const depsBefore = savedSettingsDeps(before);
    for (const key of SAVED_SETTING_KEYS) {
      const after = { ...before, [key]: changed(before[key]) } as SavedSettings;
      const depsAfter = savedSettingsDeps(after);
      expect(depsAfter).toHaveLength(depsBefore.length);
      const differ = depsAfter.filter((dep, index) => !Object.is(dep, depsBefore[index]));
      expect({ key, differ: differ.length }).toEqual({ key, differ: 1 });
    }
  });

  it("does not mark it when nothing changed", () => {
    const before = settings();
    const again = { ...before };
    const a = savedSettingsDeps(before);
    const b = savedSettingsDeps(again);
    expect(b.every((dep, index) => Object.is(dep, a[index]))).toBe(true);
  });

  it("gives the dependencies in the same order whatever order the record was written in", () => {
    const before = settings();
    const reversed = Object.fromEntries(Object.entries(before).reverse()) as unknown as SavedSettings;
    expect(savedSettingsDeps(reversed)).toEqual(savedSettingsDeps(before));
  });

  it("counts as saved settings exactly the fields a workspace open restores, apart from those listed", () => {
    const sample = {
      instrumentMode: "flow",
      index: () => 0,
      defaultChannelIndices: () => [0, 1],
      displayCoordinateBindingKey: (key: string) => key,
    } as unknown as SessionSample;
    const ws = {
      version: 2,
      activeSample: 0,
      samples: [{ dataPath: "D1.fcs" }],
      scales: {},
      display: { mode: "dots", maxEvents: 0, contourThreshold: 5, xChannel: "A", yChannel: "B", paneWidths: { left: 300, right: 300 } },
      gating: { gates: {}, gate_order: [], populations: {}, root_population_id: null, active_population_id: null, selected_gate_id: null },
    } as unknown as OpenedWorkspace;
    const { session } = sessionFromWorkspace(ws, [{ id: "file-D1", name: "D1.fcs", sample }], {
      activeIdx: 0,
      identity: { workspaceId: "ws-D1", wsHandle: null, driveTarget: null, wsName: "", wsStorage: "reference" },
      from: { kind: "file", metadata: {}, divisionProfiles: {}, fileHierarchies: {}, fileGroups: {}, currentKey: (key) => key },
    });
    expect(session.workspaceCompensation).toEqual(newEmptyWorkspaceCompensationState());
    const readBeside = ["titrationRecord", "miflowcytAuthor", "minEvents", "gatingStates", "tailoringReasons"];
    const restored = new Set([...Object.keys(session), ...readBeside]);
    const notMarking = new Set(Object.keys(SESSION_FIELDS_NOT_MARKING_CHANGED));
    expect(SAVED_SETTING_KEYS.filter((key) => !restored.has(key))).toEqual([]);
    expect([...restored].filter((key) => !notMarking.has(key) && !(SAVED_SETTING_KEYS as readonly string[]).includes(key))).toEqual([]);
  });
});
