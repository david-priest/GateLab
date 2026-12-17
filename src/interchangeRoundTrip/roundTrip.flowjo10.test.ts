// @vitest-environment jsdom
// Interchange round trip (harness.ts, expected.ts): FlowJo 10 workspace (.wsp): exportFlowJoWorkspace, read back with the headless import.
import { roundTripSuite } from "./expected";

roundTripSuite("flowjo10");
