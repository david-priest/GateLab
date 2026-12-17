// @vitest-environment jsdom
// Interchange round trip (harness.ts, expected.ts): Hierarchy CSV: exportHierarchyCsv, rebuilt with resolveBarcodeScheme and buildBarcodeGating as the app's Import hierarchy does.
import { roundTripSuite } from "./expected";

roundTripSuite("hierarchyCsv");
