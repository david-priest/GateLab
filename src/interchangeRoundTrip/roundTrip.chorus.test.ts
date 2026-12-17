// @vitest-environment jsdom
// Interchange round trip (harness.ts, expected.ts): FACSChorus experiment (.cef): exportChorusExperiment into a synthetic experiment, read back with chorusToGatingML and the headless import.
import { roundTripSuite } from "./expected";

roundTripSuite("chorus");
