// @vitest-environment jsdom
// Interchange round trip (harness.ts, expected.ts): Gating-ML 2.0, Cytobank-compatible format: exportGatingML, read back with the headless import.
import { roundTripSuite } from "./expected";

roundTripSuite("gatingmlCytobank");
