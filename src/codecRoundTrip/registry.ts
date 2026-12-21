// The codec round-trip registry: every function that writes a file format GateLab also reads, with
// the reader and the test that takes the one's output through the other. registry.test.ts finds
// every exported function named write…, export… or serialize… in src/ that returns something, and
// fails on one that is neither here nor in NOT_ROUND_TRIPPED, so a new writer comes with its round
// trip or with the reason it has none.
//
// Each entry names a module path from the repository root and an export, "src/x.ts#name".

export interface RoundTripCase {
  /** The writer: an exported function, or a component whose download writes the format. */
  writer: string;
  /** The reader its output is read back with. */
  reader: string;
  /** A test file importing both and taking the writer's output through the reader. */
  test: string;
}

export const ROUND_TRIPS: readonly RoundTripCase[] = [
  { writer: "src/engine/fcsExport.ts#writeFcs", reader: "src/engine/fcs.ts#parseFcs", test: "src/codecRoundTrip/fcsText.roundTrip.test.ts" },
  { writer: "src/engine/fcsExport.ts#exportPopulationFcs", reader: "src/engine/fcs.ts#parseFcs", test: "src/codecRoundTrip/fcsCompensation.roundTrip.test.ts" },
  { writer: "src/engine/barcodeScheme.ts#exportHierarchyCsv", reader: "src/engine/barcodeScheme.ts#parseBarcodeTable", test: "src/codecRoundTrip/hierarchyCsv.roundTrip.test.ts" },
  { writer: "src/engine/barcodeScheme.ts#exportBarcodeScheme", reader: "src/engine/barcodeScheme.ts#parseBarcodeTable", test: "src/engine/hierarchyCsvRoundTrip.test.ts" },
  { writer: "src/ui/EditableMetaTable.tsx#EditableMetaTable", reader: "src/engine/metadata.ts#parseMetadataTable", test: "src/codecRoundTrip/metadataCsv.roundTrip.test.tsx" },
  { writer: "src/engine/gatingmlExport.ts#exportGatingML", reader: "src/engine/gatingml.ts#importGatingML", test: "src/codecRoundTrip/xmlText.roundTrip.test.ts" },
  { writer: "src/engine/flowjoExport.ts#exportFlowJoWorkspace", reader: "src/engine/flowjoWorkspace.ts#flowJoWorkspaceToGatingML", test: "src/codecRoundTrip/xmlText.roundTrip.test.ts" },
  { writer: "src/engine/flowjo11Export.ts#exportFlowJo11Workbench", reader: "src/engine/flowjo11Workbench.ts#readFlowJo11Workbench", test: "src/codecRoundTrip/xmlText.roundTrip.test.ts" },
  { writer: "src/headless/saveWorkspace.ts#saveWorkspace", reader: "src/headless/workspace.ts#openWorkspace", test: "src/codecRoundTrip/byteViews.test.ts" },
];

/**
 * Writers with no round trip registered, each with the reason. "no case yet" is a format GateLab
 * reads back whose round trip is still to be written here; the others write something GateLab
 * never reads back, or are not a format's writer at all.
 */
export const NOT_ROUND_TRIPPED: readonly { writer: string; why: string }[] = [
  { writer: "src/engine/fcsExport.ts#exportPopulationFcsCombined", why: "no case yet: the pooled FCS export, read by parseFcs" },
  { writer: "src/engine/compensationProfile.ts#serializeCanonicalCompensationMatrix", why: "no case yet: the canonical matrix text a profile's digest is taken over" },
  { writer: "src/engine/compensationMatrixExport.ts#serializeCompensationMatrixCsv", why: "no case yet: the compensation matrix CSV, read by compensationMatrixImport.ts#parseCompensationMatrixTable" },
  { writer: "src/engine/chorusExport.ts#exportChorusExperiment", why: "no case yet here: the FACSChorus .cef, whose membership round trip is src/interchangeRoundTrip/roundTrip.chorus.test.ts" },
  { writer: "src/reports/membershipExport.ts#exportMemberships", why: "no case yet: the membership CSV (whether GateLab reads it back was not checked)" },
  { writer: "src/engine/populationTable.ts#serializePopulationEditTemplate", why: "no case yet: the population edit template CSV, read by populationTable.ts#parsePopulationEditTable" },
  { writer: "src/engine/panelTable.ts#serializePanelTemplate", why: "no case yet: the panel template CSV, read by panelTable.ts#parsePanelImport" },
  { writer: "src/gatingTemplate.ts#serializeGatingTemplate", why: "no case yet: the gating template JSON, read by gatingTemplate.ts#parseGatingTemplate" },
  { writer: "src/imaging/tiff.ts#writeTiffPages", why: "no case yet: TIFF pages, read by tiff.ts#readTiffPages" },
  { writer: "src/ui/layout/richText.ts#serializeRichText", why: "no case yet: Layout rich text (whether GateLab reads it back was not checked)" },
  { writer: "src/engine/flowjoExportFolder.ts#writeFlowJoFolder", why: "not a format: writes exportFlowJoWorkspace's files into a folder" },
  { writer: "src/engine/compensationCache.ts#writeCachedCompensatedAssay", why: "not a format: an in-browser cache entry" },
  { writer: "src/plots/exportSvg.ts#exportId", why: "not a writer: an element id for an SVG export" },
  { writer: "src/plots/layoutRotationExport.ts#exportTurn", why: "not a writer: a rotation for an SVG export" },
  { writer: "src/plots/layoutShapeExport.ts#writeLayoutShape", why: "write-only: SVG figure output, never read back" },
  { writer: "src/plots/layoutImageExport.ts#writeLayoutImage", why: "write-only: SVG figure output, never read back" },
  { writer: "src/plots/layoutCanvasExport.ts#writeLayoutCanvas", why: "write-only: SVG figure output, never read back" },
  { writer: "src/plots/layoutExport.ts#writeComposedPages", why: "write-only: SVG and PDF figure pages, never read back" },
  { writer: "src/ui/layoutLegend.ts#writeLegend", why: "write-only: SVG figure legend, never read back" },
  { writer: "src/ui/layout/layoutExportAll.ts#writeAllSheets", why: "write-only: SVG and PDF figure pages, never read back" },
];
