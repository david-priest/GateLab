// @vitest-environment jsdom
// The tab tells the relay "changed" when the agent revision moves. The revision follows each
// file's display transform (agent/handler.ts), and the Scales control changes a cofactor without
// a new reducer state, so the app's notice must fire on that change too, and only on changes.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentLink } from "./agent/agentLink";
import type { FcsFile } from "./engine/fcs";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
vi.mock("./engine/fcs", async (original) => ({
  ...await original<typeof import("./engine/fcs")>(),
  parseFcs: (bytes: ArrayBuffer): FcsFile => ({
    version: "FCS3.1", nEvents: 4, instrument: "flow", keywords: {}, spillover: null,
    channels: ["FSC-A", "SSC-A", "FL1-A"].map((name, index) => ({ index, name, marker: name === "FL1-A" ? "CD4" : null, bits: 32, range: 262144 })),
    columns: [0, 1, 2].map((axis) => Float32Array.from([1, 2, 3, 4], (v) => 100 * (axis + new Uint8Array(bytes)[0]) + v)),
  }),
}));
import App from "./App";

/** The relay's end of the socket, as the browser's WebSocket stands in for it. */
class FakeSocket {
  static last: FakeSocket | null = null;
  readyState = 0;
  sent: string[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  constructor(readonly url: string) { FakeSocket.last = this; }
  send(data: string) { this.sent.push(data); }
  close() { this.readyState = 3; }
  open() { this.readyState = 1; this.onopen?.({}); }
  receive(message: unknown) { this.onmessage?.({ data: JSON.stringify(message) }); }
  changed() { return this.sent.map((s) => JSON.parse(s)).filter((m) => m.kind === "event" && m.event === "changed"); }
}

let root: Root;
let container: HTMLDivElement;
let uuid = 0;
const settle = async () => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); }); };
const socket = () => FakeSocket.last!;
const setValue = (el: HTMLInputElement | HTMLSelectElement, value: string, event: "input" | "change") => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event(event, { bubbles: true }));
};
async function request(method: string, params: unknown = {}) {
  const before = socket().sent.length;
  act(() => socket().receive({ kind: "request", id: method, method, params }));
  for (let i = 0; i < 6 && !socket().sent.slice(before).some((s) => JSON.parse(s).id === method); i++) await settle();
  const response = socket().sent.slice(before).map((s) => JSON.parse(s)).find((m) => m.id === method);
  expect(response?.error).toBeUndefined();
  return response.result;
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("crypto", { randomUUID: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}` });
  vi.stubGlobal("WebSocket", FakeSocket);
  // The page opens connected to a relay named on its URL, as GateLabR launches it.
  window.history.replaceState(null, "", `/?agent=${encodeURIComponent("ws://127.0.0.1:48123/?token=t")}`);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<App />));
  act(() => socket().open());
  const input = [...container.querySelectorAll<HTMLInputElement>('input[type="file"][accept=".fcs"]')].find((el) => !el.hasAttribute("webkitdirectory"))!;
  const files = [1, 2].map((n) => {
    const bytes = Uint8Array.of(n);
    const file = new File([bytes], `D${n}.fcs`);
    Object.defineProperty(file, "arrayBuffer", { value: async () => bytes.buffer.slice(0) });
    return file;
  });
  Object.defineProperty(input, "files", { value: files });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle(); await settle();
  // CD4 on X, drawn in arcsinh, so the Scales control offers its cofactor.
  await request("view", { x: "CD4", y: "SSC-A" });
  const scale = container.querySelector<HTMLSelectElement>('select[aria-label="X signal scale"]')!;
  act(() => setValue(scale, "arcsinh", "change"));
  await settle(); await settle();
});
afterEach(() => {
  act(() => root.unmount()); container.remove();
  window.history.replaceState(null, "", "/");
  vi.restoreAllMocks(); vi.unstubAllGlobals(); FakeSocket.last = null; uuid = 0;
});

describe("the tab's changed notice", () => {
  it("is sent once for a cofactor change alone, at the revision describe reports", async () => {
    const rev = (await request("describe")).revision;
    const before = socket().changed().length;
    const slider = container.querySelector<HTMLInputElement>('input[aria-label="X arcsinh cofactor"]')!;
    expect(slider).not.toBeNull();
    // The slider takes log10 of the cofactor: 10 to 1000, committed on the next frame.
    act(() => setValue(slider, "3", "input"));
    await settle(); await settle(); await settle();
    const sent = socket().changed().slice(before);
    expect(sent).toHaveLength(1);
    expect(sent[0].revision).not.toBe(rev);
    expect((await request("describe")).revision).toBe(sent[0].revision);
  });

  it("is not sent, nor looked for, on a render that changes nothing the revision follows", async () => {
    await settle();
    const before = socket().changed().length;
    const notify = vi.spyOn(AgentLink.prototype, "notifyChanged");
    // The point size is drawing only: no gating, file data or transform moves.
    const size = container.querySelector<HTMLInputElement>('input[aria-label="Point size"]');
    expect(size).not.toBeNull();
    act(() => setValue(size!, "1.5", "input"));
    await settle(); await settle();
    expect(socket().changed().slice(before)).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });
});
