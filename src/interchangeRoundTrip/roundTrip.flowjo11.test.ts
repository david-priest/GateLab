// @vitest-environment jsdom
// Interchange round trip (harness.ts, expected.ts): FlowJo 11 workbench (.flowjo): exportFlowJo11Workbench, read back with readFlowJo11Workbench and the headless import.
import { roundTripSuite } from "./expected";

roundTripSuite("flowjo11");
