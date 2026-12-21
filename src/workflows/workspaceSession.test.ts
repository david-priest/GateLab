import { describe, expect, it } from "vitest";
import { DEFAULT_GATING_FONT_SIZES } from "../plots/GatingPlot";
import { DEFAULT_GATE_LABEL_BACKGROUND, DEFAULT_GATE_LINE_WIDTH } from "../plots/gateInk";
import { DEFAULT_DENSITY_COLOR_POWER } from "../engine/pseudocolor";
import { DEFAULT_FIGURE_STYLE } from "../engine/figureStyle";
import { newEmptyWorkspaceCompensationState } from "../engine/workspaceV3";
import { newFigureLayoutWorkspace } from "../ui/figureStyle";
import {
  DEFAULT_POINT_ALPHA,
  DEFAULT_POINT_SIZE,
  applySessionWith,
  emptySession,
  WORKSPACE_VIEW_DEFAULTS,
  type WorkspaceSession,
  type WorkspaceSessionSetters,
} from "./workspaceSession";

/** Every key of WorkspaceSession, written out: the type check below fails if one is missing or extra. */
const SESSION_KEYS = [
  "workspaceId", "wsHandle", "driveTarget", "wsName", "wsStorage",
  "instrumentMode", "mode", "maxEvents", "contourThreshold", "contourLevels", "densityColorPower",
  "branchGatesOnly", "showUnownedGates", "colouredGates", "gateLineWidth", "gateLabelBackground",
  "matrixNumbers", "pointAlpha", "pointSize", "gatingFontSizes", "xIdx", "yIdx", "xRange", "yRange",
  "lockScalesBetweenFiles", "leftWidth", "sideWidth", "autoSizePopulations",
  "illustrationPresets", "layoutWorkspace", "figureStyle",
  "metadata", "metadataColumns", "populationMetadata", "populationMetaColumns", "divisionProfiles",
  "gatingStates", "tailoringReasons", "titrationRecord", "miflowcytAuthor", "minEvents", "workspaceCompensation",
  "transformCopiesNote",
  "activeTab", "poolSelection", "excludedSampleIds", "overlayBy", "overlayChannelKey", "overlayColDataColumn",
  "overlayPalette", "overlayMarkerPalette", "markerColorPower", "controlFileId", "controlAlpha", "sizeByKey", "sizeByClass",
  "gatingPlots", "gatingPlotSide", "histogramView", "chorusSource", "chorusImport", "flowJoReferences",
] as const satisfies readonly (keyof WorkspaceSession)[];
type Missing = Exclude<keyof WorkspaceSession, (typeof SESSION_KEYS)[number]>;
const noneMissing: [Missing] extends [never] ? true : false = true;

/** Setters that record what they were called with, in call order. */
function recordingSetters(calls: [string, unknown][]): WorkspaceSessionSetters {
  return Object.fromEntries(SESSION_KEYS.map((key) => [key, (value: unknown) => { calls.push([key, value]); }])) as unknown as WorkspaceSessionSetters;
}

describe("emptySession", () => {
  it("holds the values startNewWorkspace set before the move", () => {
    // Written out from startNewWorkspace at master baccff87 (src/App.tsx 4002-4061). A new Layout
    // sheet takes a random id, so the Layout is compared apart from it.
    const session = emptySession({ workspaceId: "ws-D1" });
    const withoutSheetIds = (layout: ReturnType<typeof newFigureLayoutWorkspace>) => ({
      ...layout,
      activeSheetId: layout.sheets.findIndex(({ id }) => id === layout.activeSheetId),
      sheets: layout.sheets.map(({ id: _id, ...sheet }) => sheet),
    });
    expect(withoutSheetIds(session.layoutWorkspace)).toEqual(withoutSheetIds(newFigureLayoutWorkspace()));
    expect({ ...session, layoutWorkspace: null }).toEqual({
      workspaceId: "ws-D1",
      minEvents: null,
      gatingStates: [],
      tailoringReasons: {},
      workspaceCompensation: newEmptyWorkspaceCompensationState(),
      matrixNumbers: null,
      wsHandle: null,
      driveTarget: null,
      wsName: "",
      wsStorage: "reference",
      xIdx: 0,
      yIdx: 1,
      xRange: null,
      yRange: null,
      mode: "pseudocolor",
      maxEvents: 50000,
      contourThreshold: 5,
      pointAlpha: DEFAULT_POINT_ALPHA,
      pointSize: DEFAULT_POINT_SIZE,
      densityColorPower: DEFAULT_DENSITY_COLOR_POWER,
      gatingFontSizes: { ...DEFAULT_GATING_FONT_SIZES },
      instrumentMode: "auto",
      lockScalesBetweenFiles: false,
      colouredGates: false,
      gateLineWidth: DEFAULT_GATE_LINE_WIDTH,
      gateLabelBackground: DEFAULT_GATE_LABEL_BACKGROUND,
      illustrationPresets: [],
      layoutWorkspace: null,
      figureStyle: { ...DEFAULT_FIGURE_STYLE },
      metadata: {},
      metadataColumns: [],
      populationMetadata: {},
      populationMetaColumns: [],
      divisionProfiles: {},
      miflowcytAuthor: {},
      titrationRecord: undefined,
      // Added after the move (pattern 4): New Workspace shows no note about gate copies.
      transformCopiesNote: null,
      // Added by the 2026-12-20 fix of U7, U8, U14: the view and the import records start empty.
      ...WORKSPACE_VIEW_DEFAULTS,
      excludedSampleIds: new Set(),
    });
    expect(WORKSPACE_VIEW_DEFAULTS).toMatchObject({ activeTab: "gating", overlayBy: "none", controlFileId: null, sizeByKey: null, chorusSource: null, chorusImport: null, flowJoReferences: [] });
    expect(DEFAULT_POINT_ALPHA).toBe(0.75);
    expect(DEFAULT_POINT_SIZE).toBe(1);
  });

  it("leaves out the fields New Workspace never reset", () => {
    const session = emptySession({ workspaceId: "ws-D1" });
    for (const key of ["contourLevels", "branchGatesOnly", "showUnownedGates", "leftWidth", "sideWidth", "autoSizePopulations"]) {
      expect(key in session).toBe(false);
    }
    // titrationRecord is set, to undefined.
    expect("titrationRecord" in session).toBe(true);
  });

  it("gives fresh objects each time, so no two workspaces share one", () => {
    const a = emptySession({ workspaceId: "ws-D1" });
    const b = emptySession({ workspaceId: "ws-D2" });
    expect(a.gatingFontSizes).not.toBe(b.gatingFontSizes);
    expect(a.figureStyle).not.toBe(b.figureStyle);
    expect(a.layoutWorkspace).not.toBe(b.layoutWorkspace);
    expect(a.gatingFontSizes).not.toBe(DEFAULT_GATING_FONT_SIZES);
    expect(a.excludedSampleIds).not.toBe(b.excludedSampleIds);
  });
});

describe("applySessionWith", () => {
  it("calls the setter of every field the session holds, once, and no other", () => {
    expect(noneMissing).toBe(true);
    const calls: [string, unknown][] = [];
    const session = emptySession({ workspaceId: "ws-D1" });
    applySessionWith(recordingSetters(calls), session);
    expect(calls.map(([key]) => key).sort()).toEqual(Object.keys(session).sort());
    expect(Object.fromEntries(calls)).toEqual(session);
  });

  it("sets a field present as undefined and skips one absent", () => {
    const calls: [string, unknown][] = [];
    applySessionWith(recordingSetters(calls), { titrationRecord: undefined, mode: "contour" });
    expect(calls).toEqual(expect.arrayContaining([["titrationRecord", undefined], ["mode", "contour"]]));
    expect(calls).toHaveLength(2);
  });
});
