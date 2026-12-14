// @vitest-environment jsdom
//
// A lab Drive Save queued behind another Drive save does not count an edit made while it waited as
// saved (review finding PERS-6, 2026-12-12, a gap in U1). The queued save builds the workspace from
// the state of the render in which Save was pressed; it used to record the edit revision current
// when it finally ran, so an edit made in the wait was marked saved though Drive did not hold it.
// Synthetic D1_treated/D2_control, population CD4_positive renamed FIRST (Save 1, held in Drive),
// SECOND (Save 2, queued) and THIRD (while Save 2 waits).

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_CONFIG, FakeDrive, FakePicker, fakeAuth, syntheticFcs } from "./drive/testFakeDrive";

vi.mock("./plots/GatingPlot", () => ({
  DEFAULT_GATING_FONT_SIZES: { tick: 9, axis: 12, title: 12, gate: 10 },
  GatingPlot: () => <div data-testid="gating-plot" />,
}));
vi.mock("./engine/workspaceHistory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./engine/workspaceHistory")>();
  return {
    ...actual,
    listWorkspaceCheckpoints: vi.fn(async () => []),
    saveWorkspaceCheckpoint: vi.fn(async () => "saved"),
    requestPersistentWorkspaceHistory: vi.fn(async () => null),
  };
});

const FOLDER = "EXPERIMENT_FOLDER_1";
const drive = new FakeDrive();
const picker = new FakePicker();
const auth = fakeAuth();
vi.mock("./drive", async () => {
  const actual = await vi.importActual<typeof import("./drive")>("./drive");
  return {
    ...actual,
    get DRIVE_AUTOSAVE_MS() { return 3600_000; },
    readDriveConfig: () => FAKE_CONFIG,
    createDriveSession: (config: typeof FAKE_CONFIG) => actual.createDriveSession(config, { auth, api: drive, picker, writerId: "tab-1" }),
  };
});
vi.mock("./labPreload", () => ({ preloadLabChunksSoon: vi.fn() }));

import App from "./App";

const gatingMl = (name: string) => `<?xml version="1.0"?>
<gating:Gating-ML xmlns:gating="http://www.isac-net.org/std/Gating-ML/v2.0/gating"
  xmlns:data-type="http://www.isac-net.org/std/Gating-ML/v2.0/datatypes">
  <gating:RectangleGate gating:id="g-${name}" gating:name="${name}">
    <gating:dimension gating:min="0" gating:max="100000"><data-type:fcs-dimension data-type:name="FL1-A"/></gating:dimension>
    <gating:dimension gating:min="0" gating:max="100000"><data-type:fcs-dimension data-type:name="FL2-A"/></gating:dimension>
  </gating:RectangleGate>
</gating:Gating-ML>`;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__GATELAB_DRIVE__", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

async function settle(times = 3): Promise<void> {
  for (let i = 0; i < times; i++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
}
async function until(reached: () => boolean, what: string): Promise<void> {
  for (let waited = 0; !reached(); waited += 60) {
    if (waited > 10_000) throw new Error(`Timed out waiting for ${what}`);
    await settle();
  }
}
const shows = (text: string) => () => (document.body.textContent ?? "").includes(text);
async function click(selector: string): Promise<void> {
  const button = host.querySelector<HTMLButtonElement>(selector) ?? document.querySelector<HTMLButtonElement>(selector);
  if (!button) throw new Error(`No ${selector} on the page`);
  await act(async () => { button.click(); });
  await settle();
}
async function importGates(name: string): Promise<void> {
  const input = host.querySelector<HTMLInputElement>('input[accept=".xml,.wsp,.flowjo,.cef"]')!;
  const file = new File([gatingMl(name)], `${name}.xml`);
  Object.defineProperty(file, "text", { value: async () => gatingMl(name) });
  Object.defineProperty(input, "files", { configurable: true, value: [file] });
  await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await settle();
  const importButton = [...host.querySelectorAll<HTMLButtonElement>(".gl-modal button")].find((b) => /^Import/.test(b.textContent ?? ""));
  if (importButton) { await act(async () => { importButton.click(); }); await settle(); }
}
async function rename(popId: string, name: string): Promise<void> {
  const label = host.querySelector<HTMLElement>(`.pop-row[data-pop-id="${popId}"] .pop-row-name`)!;
  await act(async () => { label.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })); });
  const input = host.querySelector<HTMLInputElement>(".pop-row-name-input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, name);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
}

describe("PERS-6: a lab Drive Save queued behind another", () => {
  it("does not mark an edit made while it waited as saved", async () => {
    drive.addFolder(FOLDER, FAKE_CONFIG.rootFolderId, "Experiment 1", { reachable: true });
    const d1 = drive.addOutside(FOLDER, "D1_treated.fcs", syntheticFcs({ btim: "10:00:00" }));
    const d2 = drive.addOutside(FOLDER, "D2_control.fcs", syntheticFcs({ btim: "11:00:00" }));
    drive.writableFolders.add(FOLDER);

    act(() => root.render(<App />));
    await until(() => host.querySelector(".gl-drive-menu") !== null, "the Lab Drive menu");
    picker.queue.push(() => drive.pick(d1, d2));
    await click(".gl-drive-open");
    await until(() => document.querySelector(".gl-drive-name-ok") !== null, "the new-workspace name");
    const nameField = document.querySelector<HTMLInputElement>(".gl-modal-field input")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(nameField, "Experiment 1");
      nameField.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(".gl-drive-name-ok");
    await until(shows("D2_control.fcs"), "the FCS opened from Drive");
    await importGates("CD4_positive");
    await until(() => host.querySelector('.pop-row .pop-row-name') !== null && shows("CD4_positive")(), "the imported population");
    const popId = [...host.querySelectorAll<HTMLElement>(".pop-row")].find((row) => row.querySelector(".pop-row-name")?.textContent === "CD4_positive")!.dataset.popId!;

    // The first Save creates the workspace file.
    await click(".gl-side-save");
    await until(shows("Saved to the lab Drive"), "the first save");
    const [saved] = drive.byName("Experiment 1.gatelab");

    // The next write to Drive is held, as a slow upload is.
    const update = drive.updateMedia.bind(drive);
    let release: (() => void) | null = null;
    let held = false;
    drive.updateMedia = (async (...args: Parameters<FakeDrive["updateMedia"]>) => {
      if (!held) {
        held = true;
        await new Promise<void>((resolve) => { release = resolve; });
      }
      return update(...args);
    }) as FakeDrive["updateMedia"];

    await rename(popId, "FIRST");
    await click(".gl-side-save");                 // Save 1: held in Drive
    await until(() => release !== null, "the held write");
    await rename(popId, "SECOND");
    await click(".gl-side-save");                 // Save 2: queued behind Save 1
    await rename(popId, "THIRD");                 // an edit while Save 2 waits
    await act(async () => { release!(); });
    await settle(10);

    const onDrive = (JSON.parse(drive.text(saved.id)) as { gating: { populations: Record<string, { name: string }> } }).gating.populations[popId].name;
    const shownUnsaved = (host.textContent ?? "").includes("Experiment 1.gatelab (unsaved)");
    expect(host.querySelector(`.pop-row[data-pop-id="${popId}"] .pop-row-name`)!.textContent).toBe("THIRD");
    // Save 2 wrote what it was pressed on; THIRD is on screen only, so the workspace says unsaved.
    expect(onDrive).toBe("SECOND");
    expect(shownUnsaved).toBe(true);

    // A further Save writes THIRD and marks it saved.
    await click(".gl-side-save");
    const after = (JSON.parse(drive.text(saved.id)) as { gating: { populations: Record<string, { name: string }> } }).gating.populations[popId].name;
    expect(after).toBe("THIRD");
    expect(host.textContent ?? "").not.toContain("Experiment 1.gatelab (unsaved)");
  }, 30_000);
});
