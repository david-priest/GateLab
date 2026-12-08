// @vitest-environment jsdom
// What the rows of the gate list and the population tree keep alive from earlier renders. A parent
// passes handlers that are new closures in every render, each over an object made in that render;
// a row is added in every render. Once a later render has committed, the rows must not keep an
// earlier render's object: in the app that object is the whole gating of the render that added the
// row, so a tree of G gates kept G earlier gatings (storeCurrentProps.ts). The first render mounts
// the panel with no rows; the panel's own frame keeps that render's props in the same way, once,
// which does not grow with the rows, so the renders checked are those that add rows.

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coreReducer, initialCoreState, type Action, type CoreState, type Derived } from "../store";
import { GateList } from "./GateList";
import { MenuButton } from "./MenuButton";
import { PopulationTree } from "./PopulationTree";

setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;

/** Renders after the first, each adding a row. */
const RENDERS = 6;
/** The renders after the first whose objects must be gone after the last; the last two may still be held by React's two fiber trees. */
const EARLY = 3;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

/** A WeakRef keeps its object until the job that made or read it ends, so collection runs in later tasks. */
async function collect(): Promise<void> {
  for (let i = 0; i < 3; i++) {
    await new Promise((done) => setTimeout(done, 0));
    gc();
  }
}

/** The states with 0 to RENDERS gates, each made from the one before, so a row keeps its gate's id. */
function trees(): CoreState[] {
  const states = [coreReducer(initialCoreState(), { type: "loadSample", nEvents: 4 })];
  for (let i = 1; i <= RENDERS; i++) {
    const state = states[i - 1];
    states.push(coreReducer(state, { type: "addGate", gateType: "rectangle", name: `G${i}`, xChannel: "A", yChannel: "B", vertices: [[0, 0], [1, 1]],
      createPop: { name: `P${i}`, parentId: state.root_population_id! } }));
  }
  return states;
}

function derivedOf(state: CoreState): Derived {
  const counts = Object.fromEntries(Object.keys(state.populations).map((id) => [id, 4]));
  return {
    masks: {},
    stats: { event_count: counts, percent_of_parent: { ...counts }, percent_of_total: { ...counts } },
    gateCounts: {},
    activeMask: null,
    displayMask: null,
    displayPopCount: 0,
    populations: state.populations,
  };
}

/**
 * Renders `view(rows, handler)` for rows 0 to RENDERS, the handler a new closure over a new object
 * each time, and returns weak references to those objects and the renders whose handler ran.
 */
function renderRows(view: (rows: number, handler: () => void) => React.ReactNode) {
  const made: WeakRef<object>[] = [];
  const ran: number[] = [];
  for (let rows = 0; rows <= RENDERS; rows++) {
    // Made in a function of its own, so this loop's scope holds neither the object nor the handler.
    ((): void => {
      const token = { rows };
      made.push(new WeakRef(token));
      act(() => root.render(view(rows, () => ran.push(token.rows))));
    })();
  }
  return { made, ran };
}

/** For each of the renders 1 to EARLY, whether its object is still alive. */
const kept = (made: WeakRef<object>[]) => made.slice(1, EARLY + 1).map((ref) => ref.deref() !== undefined);

describe("rows keep no earlier render's handlers", () => {
  it("gate list: the row's ⋯ menu and its tailoring column", async () => {
    const states = trees();
    const { made, ran } = renderRows((rows, handler) => (
      <GateList state={states[rows]} derived={{ gateCounts: {} } as never} dispatch={(_: Action) => handler()}
        rowMenuOf={() => [{ label: "Rename…", className: "gate-row-rename", onClick: handler }]}
        tailorSwitchOf={() => ({ on: false, label: null, title: "Tailor" })}
        onTailorSwitch={() => handler()} />
    ));
    await collect();
    expect(kept(made)).toEqual(Array(EARLY).fill(false));
    // The first row's menu, mounted in the second render, runs the last render's handler.
    act(() => host.querySelector<HTMLButtonElement>(".gate-card .gate-row-rename")!.click());
    expect(ran).toEqual([RENDERS]);
  });

  it("population tree: the row's name and gate columns", async () => {
    const states = trees();
    const { made, ran } = renderRows((rows, handler) => (
      <PopulationTree state={states[rows]} derived={derivedOf(states[rows])} dispatch={() => handler()} />
    ));
    await collect();
    expect(kept(made)).toEqual(Array(EARLY).fill(false));
    // A click on the first population's gate pill, mounted in the second render, dispatches through the last render's handler.
    act(() => host.querySelector<HTMLElement>(".pop-tree-gate-badge")!.click());
    expect(ran.length).toBeGreaterThan(0);
    expect(new Set(ran)).toEqual(new Set([RENDERS]));
  });

  it("menu button: the closed menu and its frame", async () => {
    const { made, ran } = renderRows((rows, handler) => (
      <>{Array.from({ length: rows }, (_, i) => <MenuButton key={i} label={`Row ${i + 1}`} items={[{ label: "Act", onClick: handler }]} />)}</>
    ));
    await collect();
    expect(kept(made)).toEqual(Array(EARLY).fill(false));
    act(() => host.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click());
    expect(ran).toEqual([RENDERS]);
  });
});
