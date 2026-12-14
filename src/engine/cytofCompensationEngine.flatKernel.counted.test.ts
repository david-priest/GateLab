import { describe, expect, it } from "vitest";
import {
  CytofCompensationError,
  compensateCytofRange,
  createCytofNnlsExecutionStats,
  prepareCytofNnls,
  solveCytofNnlsEvent,
  type CytofNnlsEventDiagnostics,
  type CytofNnlsExecutionStats,
  type CytofNnlsPlan,
  type CytofRangeOptions,
} from "./cytofCompensationEngine";
import { getGateMask, type AssayData } from "./gates";
import type { PolyRectGate } from "./models";

// The coordinate kernel reads A and AᵀA from flat typed arrays holding their non-zero entries
// (David, 2026-12-14: a speed change with bit-identical output). These tests hold the new kernel
// to the implementation it replaced, byte for byte, in Float64 and Float32 output, on synthetic
// CyTOF-like data with a standard and a dense spillover matrix, including events that reach the
// QR polish and the Lawson-Hanson fallback; and they draw a gate on compensated events and count it.

// ---------------------------------------------------------------------------------------------
// Synthetic data. Channel names are made up; every event is generated from its own seed.
// ---------------------------------------------------------------------------------------------

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashSeed(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  return h >>> 0;
}

function gaussian(rand: () => number): number {
  let u = 0;
  while (u === 0) u = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rand());
}

/** 89, 141-176 and 191, 193, 209: 40 channels. */
const MASSES = [89, ...Array.from({ length: 36 }, (_, index) => 141 + index), 191, 193, 209];
const CHANNELS = MASSES.map((mass) => `Ch${String(mass).padStart(3, "0")}`);

/**
 * Source-row/receiver-column spillover with diagonal 1: M+1 (1-3 %), M-1 (0.3-1 %), M+16 oxide
 * for lanthanides (0.5-3 %), occasional M±2 (0.1-0.3 %). The dense matrix adds isotopic impurity
 * across every isotope of the same element that is a channel.
 */
function spilloverMatrix(dense: boolean): number[][] {
  const rand = mulberry32(20261214);
  const n = MASSES.length;
  const matrix = Array.from({ length: n }, (_, row) =>
    Array.from({ length: n }, (__, column): number => (row === column ? 1 : 0)));
  const uniform = (lo: number, hi: number) => lo + (hi - lo) * rand();
  for (let source = 0; source < n; source++) {
    for (let receiver = 0; receiver < n; receiver++) {
      if (source === receiver) continue;
      const difference = MASSES[receiver] - MASSES[source];
      const lanthanide = MASSES[source] >= 139 && MASSES[source] <= 176;
      if (difference === 1) matrix[source][receiver] = uniform(0.01, 0.03);
      else if (difference === -1) matrix[source][receiver] = uniform(0.003, 0.01);
      else if (difference === 16 && lanthanide) matrix[source][receiver] = uniform(0.005, 0.03);
      else if (Math.abs(difference) === 2 && rand() < 0.4) matrix[source][receiver] = uniform(0.001, 0.003);
    }
  }
  if (dense) {
    const channelsOf: Record<string, number[]> = {
      Nd: [142, 143, 144, 145, 146, 148, 150], Sm: [147, 149, 152, 154], Eu: [151, 153],
      Gd: [155, 156, 157, 158, 160], Dy: [161, 162, 163, 164], Er: [166, 167, 168, 170],
      Yb: [171, 172, 173, 174, 176],
    };
    const isotopesOf: Record<string, number[]> = {
      Nd: [142, 143, 144, 145, 146, 148, 150], Sm: [144, 147, 148, 149, 150, 152, 154],
      Eu: [151, 153], Gd: [152, 154, 155, 156, 157, 158, 160], Dy: [156, 158, 160, 161, 162, 163, 164],
      Er: [162, 164, 166, 167, 168, 170], Yb: [168, 170, 171, 172, 173, 174, 176],
    };
    const elementOf = new Map<number, string>();
    for (const [element, masses] of Object.entries(channelsOf)) for (const mass of masses) elementOf.set(mass, element);
    for (let source = 0; source < n; source++) {
      const element = elementOf.get(MASSES[source]);
      if (!element) continue;
      for (let receiver = 0; receiver < n; receiver++) {
        if (receiver === source || !isotopesOf[element].includes(MASSES[receiver])) continue;
        matrix[source][receiver] = Math.max(matrix[source][receiver], uniform(0.001, 0.01));
      }
    }
  }
  return matrix;
}

function receiverValues(matrix: readonly (readonly number[])[], truth: Float64Array): Float64Array {
  const n = truth.length;
  const measured = new Float64Array(n);
  for (let receiver = 0; receiver < n; receiver++) {
    let value = 0;
    for (let source = 0; source < n; source++) value += matrix[source][receiver] * truth[source];
    measured[receiver] = value;
  }
  return measured;
}

/**
 * Measured receiver columns, one Float64Array per channel. Most events: a zero-inflated
 * lognormal truth, spilled, with Poisson-like noise and the (-1, 0] randomisation. Every 40th
 * event (offset 7) has one source at 0.5e-10 of the event's scale, which the coordinate sweeps
 * zero but never settle: the QR polish takes it. Every 40th (offset 27) also has a second source
 * within 1e-8 (relative) of the zero threshold, where the polish and the sweeps can disagree on
 * the support: some of these reach the Lawson-Hanson solver.
 */
function syntheticEvents(matrix: readonly (readonly number[])[], eventCount: number): Float64Array[] {
  const n = matrix.length;
  const parameters = (() => {
    const rand = mulberry32(777);
    return Array.from({ length: n }, () => ({ positive: 0.1 + 0.5 * rand(), logMean: 3 + 4 * rand() }));
  })();
  const columns = Array.from({ length: n }, () => new Float64Array(eventCount));
  const truth = new Float64Array(n);
  for (let event = 0; event < eventCount; event++) {
    const rand = mulberry32(hashSeed(event, 1));
    const kind = event % 40;
    if (kind === 7 || kind === 27) {
      for (let source = 0; source < n; source++) truth[source] = rand() < 0.5 ? 0 : 10 + 1000 * rand();
      const tiny = Math.floor(rand() * n);
      let edge = Math.floor(rand() * n);
      if (edge === tiny) edge = (edge + 1) % n;
      truth[tiny] = 0;
      truth[edge] = 0;
      const scale = Math.max(1, ...Array.from(receiverValues(matrix, truth), Math.abs));
      truth[tiny] = 0.5e-10 * scale;
      if (kind === 27) truth[edge] = 1e-10 * scale * (1 + 1e-8 * (2 * rand() - 1));
      const measured = receiverValues(matrix, truth);
      for (let receiver = 0; receiver < n; receiver++) columns[receiver][event] = measured[receiver];
      continue;
    }
    for (let source = 0; source < n; source++) {
      const parameter = parameters[source];
      truth[source] = rand() < parameter.positive
        ? Math.exp(parameter.logMean + 0.8 * gaussian(rand))
        : (rand() < 0.3 ? 2 * rand() : 0);
    }
    const spilled = receiverValues(matrix, truth);
    for (let receiver = 0; receiver < n; receiver++) {
      const value = spilled[receiver];
      columns[receiver][event] = Math.max(0, Math.round(value + Math.sqrt(value) * gaussian(rand))) - rand();
    }
  }
  return columns;
}

/** Solve in 8,192-event chunks of 2,048-event ranges, as the compensation workers do. */
function solveInChunks(
  solve: (
    measured: readonly Float64Array[],
    plan: CytofNnlsPlan,
    output: readonly (Float64Array | Float32Array)[],
    options: CytofRangeOptions,
  ) => void,
  plan: CytofNnlsPlan,
  columns: readonly Float64Array[],
  OutputArray: Float64ArrayConstructor | Float32ArrayConstructor,
  stats: CytofNnlsExecutionStats,
): (Float64Array | Float32Array)[] {
  const eventCount = columns[0].length;
  const output = columns.map(() => new OutputArray(eventCount));
  for (let chunk = 0; chunk < eventCount; chunk += 8192) {
    const chunkEnd = Math.min(eventCount, chunk + 8192);
    const measured = columns.map((column) => column.subarray(chunk, chunkEnd));
    const chunkOutput = output.map((column) => column.subarray(chunk, chunkEnd));
    for (let start = 0; start < chunkEnd - chunk; start += 2048) {
      solve(measured, plan, chunkOutput, {
        inputStart: start,
        inputEnd: Math.min(chunkEnd - chunk, start + 2048),
        outputStart: start,
        validateMeasuredValues: false,
        validateOutputValues: false,
        executionStats: stats,
      });
    }
  }
  return output;
}

function bytesOf(columns: readonly (Float64Array | Float32Array)[]): Uint8Array[] {
  return columns.map((column) => new Uint8Array(column.buffer, column.byteOffset, column.byteLength));
}

/** Number of columns whose bytes differ, and the first differing (channel, event). */
function byteDifferences(
  left: readonly (Float64Array | Float32Array)[],
  right: readonly (Float64Array | Float32Array)[],
): { columns: number; first: [number, number] | null } {
  const leftBytes = bytesOf(left);
  const rightBytes = bytesOf(right);
  let columns = 0;
  let first: [number, number] | null = null;
  for (let channel = 0; channel < leftBytes.length; channel++) {
    const a = leftBytes[channel];
    const b = rightBytes[channel];
    for (let byte = 0; byte < a.length; byte++) {
      if (a[byte] !== b[byte]) {
        columns++;
        first ??= [channel, Math.floor(byte / left[channel].BYTES_PER_ELEMENT)];
        break;
      }
    }
  }
  return { columns, first };
}

function assay(names: readonly string[], columns: readonly ArrayLike<number>[]): AssayData {
  return {
    n: columns[0].length,
    column: (channel) => columns[names.indexOf(channel)],
  };
}

function rectangle(name: string, x: string, y: string, [x0, x1]: [number, number], [y0, y1]: [number, number]): PolyRectGate {
  return {
    gate_id: name, name, gate_type: "rectangle", x_channel: x, y_channel: y, space: "raw", bounds: "closed",
    vertices: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], color: "#000", label_offset: null,
  };
}

const count = (mask: Uint8Array) => mask.reduce((sum, value) => sum + value, 0);

/** The previous implementation reads the plan's arrays unfrozen (same values) to keep this test quick. */
function thawed(plan: CytofNnlsPlan): CytofNnlsPlan {
  return structuredClone(plan) as CytofNnlsPlan;
}

describe("CyTOF NNLS flat coordinate kernel against the previous implementation", () => {
  for (const dense of [false, true]) {
    const label = dense ? "dense" : "standard";
    it(`matches it byte for byte on 100,000 events with the ${label} matrix, fallbacks included`, () => {
      const matrix = spilloverMatrix(dense);
      const plan = prepareCytofNnls(CHANNELS, matrix);
      const previousPlan = thawed(plan);
      const columns = syntheticEvents(matrix, 100_000);
      const singlePrecision: (Float64Array | Float32Array)[][] = [];
      for (const OutputArray of [Float64Array, Float32Array]) {
        const previousStats = createCytofNnlsExecutionStats();
        const currentStats = createCytofNnlsExecutionStats();
        const previous = solveInChunks(previousCompensateCytofRange, previousPlan, columns, OutputArray, previousStats);
        const current = solveInChunks(compensateCytofRange, plan, columns, OutputArray, currentStats);
        expect(byteDifferences(previous, current)).toEqual({ columns: 0, first: null });
        expect(currentStats).toEqual(previousStats);
        expect(currentStats.activeSetPolishedEvents).toBeGreaterThan(100);
        expect(currentStats.qrFallbackEvents).toBeGreaterThan(0);
        expect(
          currentStats.coordinateConvergedEvents + currentStats.activeSetPolishedEvents + currentStats.qrFallbackEvents,
        ).toBe(100_000);
        if (OutputArray === Float32Array) singlePrecision.push(previous, current);
      }

      // A gate drawn on two compensated channels holds the same events.
      const [previous, current] = singlePrecision;
      const gate = rectangle("CD4_positive", "Ch142", "Ch158", [100, 1e6], [0, 300]);
      const previousMask = getGateMask(gate, assay(CHANNELS, previous));
      const currentMask = getGateMask(gate, assay(CHANNELS, current));
      expect(count(currentMask)).toBe(count(previousMask));
      expect(count(currentMask)).toBeGreaterThan(1_000);
      expect(count(currentMask)).toBeLessThan(99_000);
      expect(currentMask).toEqual(previousMask);
    }, 120_000);
  }

  it("returns the same outputs and diagnostics per event, through each path", () => {
    for (const dense of [false, true]) {
      const matrix = spilloverMatrix(dense);
      const plan = prepareCytofNnls(CHANNELS, matrix);
      const columns = syntheticEvents(matrix, 4_000);
      const seen = { coordinate: 0, polished: 0, fallback: 0 };
      for (let event = 0; event < 4_000; event++) {
        const measured = Float64Array.from(columns, (column) => column[event]);
        const previousOutput = new Float64Array(CHANNELS.length);
        const currentOutput = new Float64Array(CHANNELS.length);
        const previousDiagnostics = previousSolveCytofNnlsEvent(plan, measured, previousOutput);
        const currentDiagnostics = solveCytofNnlsEvent(plan, measured, currentOutput);
        expect(new Uint8Array(currentOutput.buffer)).toEqual(new Uint8Array(previousOutput.buffer));
        expect(currentDiagnostics).toEqual(previousDiagnostics);
        const stats = createCytofNnlsExecutionStats();
        compensateCytofRange(columns, plan, columns.map(() => new Float64Array(1)), {
          inputStart: event, inputEnd: event + 1, executionStats: stats,
        });
        if (stats.coordinateConvergedEvents) seen.coordinate++;
        if (stats.activeSetPolishedEvents) seen.polished++;
        if (stats.qrFallbackEvents) seen.fallback++;
      }
      expect(seen.coordinate).toBeGreaterThan(3_000);
      expect(seen.polished).toBeGreaterThan(50);
      expect(seen.fallback).toBeGreaterThan(0);
    }
  }, 120_000);

  it("keeps the previous result, or error, where a step overflows", () => {
    const plan = prepareCytofNnls(CHANNELS, spilloverMatrix(true));
    type Outcome =
      | { kind: "solved"; output: number[]; diagnostics: CytofNnlsEventDiagnostics }
      | { kind: "error"; code: string; message: string };
    const outcome = (solve: typeof solveCytofNnlsEvent, measured: Float64Array): Outcome => {
      const output = new Float64Array(CHANNELS.length);
      try {
        const diagnostics = solve(plan, measured, output);
        return { kind: "solved", output: Array.from(new Uint8Array(output.buffer)), diagnostics };
      } catch (error) {
        if (!(error instanceof CytofCompensationError)) throw error;
        return { kind: "error", code: error.code, message: error.message };
      }
    };
    // Values near the largest double overflow the linear term and the coordinate steps: some
    // events still solve, the rest stop on a non-finite output, and each does so as before.
    const rand = mulberry32(31);
    const outcomes = new Map<string, number>();
    for (let trial = 0; trial < 400; trial++) {
      const share = rand();
      const measured = Float64Array.from(CHANNELS, () =>
        rand() < share ? Number.MAX_VALUE * 10 ** (-3 * rand()) : rand() < 0.5 ? 0 : 1000 * rand());
      const previous = outcome(previousSolveCytofNnlsEvent, measured);
      const current = outcome(solveCytofNnlsEvent, measured);
      expect(current).toEqual(previous);
      const key = previous.kind === "error" ? previous.code : "solved";
      outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
    }
    expect(outcomes.get("solved")).toBeGreaterThan(0);
    expect(outcomes.get("non-finite-output")).toBeGreaterThan(0);
  });
});

describe("a gate drawn on CyTOF NNLS output", () => {
  it("counts the events whose compensated values fall inside it, clamped ones included", () => {
    // Source rows, receiver columns: Ch141 spills 25 % into Ch142, Ch142 10 % into Ch141.
    const matrix = [[1, 0.25], [0.1, 1]];
    const plan = prepareCytofNnls(["Ch141", "Ch142"], matrix);
    // Truth (Ch141, Ch142) → measured u = Sᵀx. The last two events are measured directly:
    // (100, 5) solves unconstrained to (102.05, -20.51); NNLS clamps Ch142 to 0 and gives
    // Ch141 = (100 + 0.25 × 5) / (1 + 0.25²) = 95.294..., outside x >= 100.
    // (130, 20) solves unconstrained to (131.28, -12.82); clamped: (130 + 5) / 1.0625 = 127.06, inside.
    const truths: [number, number][] = [[150, 20], [250, 40], [90, 20], [150, 80], [400, 10], [120, 0], [0, 30]];
    const measured: [number, number][] = truths.map(([a, b]) => [a + 0.1 * b, 0.25 * a + b]);
    measured.push([100, 5], [130, 20]);
    const columns = [Float64Array.from(measured, (m) => m[0]), Float64Array.from(measured, (m) => m[1])];
    const gate = rectangle("CD4_positive", "Ch141", "Ch142", [100, 300], [0, 50]);
    // Inside: (150, 20), (250, 40), (120, 0) and the clamped (127.06, 0). Outside: Ch141 90 or 0,
    // Ch142 80, Ch141 400, and the clamped (95.29, 0).
    const expected = [1, 1, 0, 0, 0, 1, 0, 0, 1];
    for (const OutputArray of [Float64Array, Float32Array]) {
      const current = columns.map(() => new OutputArray(measured.length));
      const previous = columns.map(() => new OutputArray(measured.length));
      compensateCytofRange(columns, plan, current);
      previousCompensateCytofRange(columns, plan, previous);
      expect(current[0][7]).toBeCloseTo(101.25 / 1.0625, OutputArray === Float64Array ? 10 : 4);
      expect(current[1][7]).toBe(0);
      expect(current[0][8]).toBeCloseTo(135 / 1.0625, OutputArray === Float64Array ? 10 : 4);
      expect(current[1][8]).toBe(0);
      const mask = getGateMask(gate, assay(["Ch141", "Ch142"], current));
      expect(Array.from(mask)).toEqual(expected);
      expect(count(mask)).toBe(4);
      expect(getGateMask(gate, assay(["Ch141", "Ch142"], previous))).toEqual(mask);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// The previous implementation, copied from src/engine/cytofCompensationEngine.ts at 9027efce
// (lines 271-860) with only its two exported names changed. Test-only: never import it.
// ---------------------------------------------------------------------------------------------

const CYTOF_COORDINATE_SWEEP_LIMIT = 8;

function dotColumn(
  matrix: readonly (readonly number[])[],
  column: number,
  vector: ArrayLike<number>,
): number {
  let sum = 0;
  for (let row = 0; row < matrix.length; row++) sum += matrix[row][column] * vector[row];
  return sum;
}

/** Householder QR solve for the current active columns; avoids normal equations. */
function solveActiveLeastSquares(
  design: readonly (readonly number[])[],
  measured: ArrayLike<number>,
  activeIndices: readonly number[],
  rankTolerance: number,
): Float64Array {
  const rows = design.length;
  const columns = activeIndices.length;
  const work = Array.from({ length: rows }, (_, row) =>
    Float64Array.from(activeIndices, (source) => design[row][source]),
  );
  const transformed = Float64Array.from(measured);

  for (let column = 0; column < columns; column++) {
    let norm = 0;
    for (let row = column; row < rows; row++) norm = Math.hypot(norm, work[row][column]);
    if (!Number.isFinite(norm) || norm <= rankTolerance) {
      throw new CytofCompensationError(
        "rank-deficient-active-set",
        "The CyTOF NNLS active set is rank deficient at the configured tolerance.",
      );
    }
    const alpha = work[column][column] >= 0 ? -norm : norm;
    const reflector = new Float64Array(rows - column);
    for (let row = column; row < rows; row++) reflector[row - column] = work[row][column];
    reflector[0] -= alpha;
    let reflectorNormSquared = 0;
    for (const value of reflector) reflectorNormSquared += value * value;
    if (!Number.isFinite(reflectorNormSquared) || reflectorNormSquared === 0) {
      throw new CytofCompensationError(
        "rank-deficient-active-set",
        "The CyTOF NNLS QR factorisation could not form a stable reflector.",
      );
    }
    const beta = 2 / reflectorNormSquared;
    for (let targetColumn = column; targetColumn < columns; targetColumn++) {
      let projection = 0;
      for (let row = column; row < rows; row++) {
        projection += reflector[row - column] * work[row][targetColumn];
      }
      projection *= beta;
      for (let row = column; row < rows; row++) {
        work[row][targetColumn] -= projection * reflector[row - column];
      }
    }
    let projectedMeasured = 0;
    for (let row = column; row < rows; row++) {
      projectedMeasured += reflector[row - column] * transformed[row];
    }
    projectedMeasured *= beta;
    for (let row = column; row < rows; row++) {
      transformed[row] -= projectedMeasured * reflector[row - column];
    }
  }

  const solution = new Float64Array(columns);
  for (let row = columns - 1; row >= 0; row--) {
    let rhs = transformed[row];
    for (let column = row + 1; column < columns; column++) {
      rhs -= work[row][column] * solution[column];
    }
    const diagonal = work[row][row];
    if (!Number.isFinite(diagonal) || Math.abs(diagonal) <= rankTolerance) {
      throw new CytofCompensationError(
        "rank-deficient-active-set",
        "The CyTOF NNLS active-set triangular solve is rank deficient.",
      );
    }
    solution[row] = rhs / diagonal;
  }
  return solution;
}

function solveCytofNnlsEventQr(
  plan: CytofNnlsPlan,
  measured: ArrayLike<number>,
  output: Float64Array = new Float64Array(plan.channels.length),
): CytofNnlsEventDiagnostics {
  const count = plan.channels.length;
  if (measured.length !== count || output.length !== count) {
    throw new CytofCompensationError(
      "dimension-mismatch",
      "CyTOF NNLS measured and output vectors must match the plan channel count.",
    );
  }
  for (let index = 0; index < count; index++) {
    if (!Number.isFinite(measured[index])) {
      throw new CytofCompensationError(
        "non-finite-input",
        `CyTOF NNLS input channel ${index + 1} is non-finite.`,
      );
    }
    output[index] = 0;
  }

  const active = new Uint8Array(count);
  const gradient = new Float64Array(count);
  const residual = new Float64Array(count);
  const candidate = new Float64Array(count);
  let measuredScale = 1;
  for (let receiver = 0; receiver < count; receiver++) {
    residual[receiver] = measured[receiver];
    measuredScale = Math.max(measuredScale, Math.abs(measured[receiver]));
  }
  for (let source = 0; source < count; source++) {
    gradient[source] = dotColumn(plan.design, source, residual);
  }
  const kktThreshold = plan.settings.kktTolerance * measuredScale;
  const zeroThreshold = plan.settings.tolerance * measuredScale;
  const rankTolerance = plan.settings.tolerance * Math.max(1, count);
  let iterations = 0;

  while (true) {
    let entering = -1;
    let largestGradient = kktThreshold;
    for (let source = 0; source < count; source++) {
      if (!active[source] && gradient[source] > largestGradient) {
        largestGradient = gradient[source];
        entering = source;
      }
    }
    if (entering < 0) break;
    active[entering] = 1;

    while (true) {
      if (++iterations > plan.settings.maxIterations) {
        throw new CytofCompensationError(
          "non-convergence",
          `CyTOF NNLS exceeded ${plan.settings.maxIterations} active-set iterations.`,
        );
      }
      const activeIndices: number[] = [];
      for (let source = 0; source < count; source++) {
        if (active[source]) activeIndices.push(source);
        candidate[source] = 0;
      }
      const activeSolution = solveActiveLeastSquares(
        plan.design,
        measured,
        activeIndices,
        rankTolerance,
      );
      for (let index = 0; index < activeIndices.length; index++) {
        candidate[activeIndices[index]] = activeSolution[index];
      }

      let allPositive = true;
      for (const source of activeIndices) {
        if (candidate[source] <= zeroThreshold) {
          allPositive = false;
          break;
        }
      }
      if (allPositive) {
        output.set(candidate);
        break;
      }

      let alpha = Number.POSITIVE_INFINITY;
      for (const source of activeIndices) {
        if (candidate[source] <= zeroThreshold) {
          const denominator = output[source] - candidate[source];
          if (denominator > 0) alpha = Math.min(alpha, output[source] / denominator);
        }
      }
      if (!Number.isFinite(alpha)) alpha = 0;
      for (let source = 0; source < count; source++) {
        output[source] += alpha * (candidate[source] - output[source]);
        if (active[source] && output[source] <= zeroThreshold) {
          output[source] = 0;
          active[source] = 0;
        }
      }
    }

    for (let receiver = 0; receiver < count; receiver++) {
      let reconstructed = 0;
      for (let source = 0; source < count; source++) {
        reconstructed += plan.design[receiver][source] * output[source];
      }
      residual[receiver] = measured[receiver] - reconstructed;
    }
    for (let source = 0; source < count; source++) {
      gradient[source] = dotColumn(plan.design, source, residual);
    }
  }

  let residualSquares = 0;
  let kktViolation = 0;
  let activeSetSize = 0;
  for (let receiver = 0; receiver < count; receiver++) residualSquares += residual[receiver] ** 2;
  for (let source = 0; source < count; source++) {
    if (!Number.isFinite(output[source])) {
      throw new CytofCompensationError(
        "non-finite-output",
        `CyTOF NNLS output channel ${source + 1} is non-finite.`,
      );
    }
    if (output[source] < 0 && output[source] >= -zeroThreshold) output[source] = 0;
    if (output[source] < 0) {
      throw new CytofCompensationError(
        "non-finite-output",
        `CyTOF NNLS produced a negative output beyond tolerance in channel ${source + 1}.`,
      );
    }
    if (output[source] > zeroThreshold) {
      activeSetSize++;
      kktViolation = Math.max(kktViolation, Math.abs(gradient[source]));
    } else {
      kktViolation = Math.max(kktViolation, Math.max(0, gradient[source]));
    }
  }
  return Object.freeze({
    iterations,
    activeSetSize,
    residualNorm: Math.sqrt(residualSquares),
    objective: residualSquares,
    kktViolation,
    converged: true as const,
  });
}

/**
 * Solve one event by cyclic coordinate descent on the convex NNLS objective.
 * The fixed AᵀA matrix is prepared once per profile; difficult or unusually
 * conditioned events fall back to the QR block-pivot solver above.
 */
interface CytofCoordinateWorkspace {
  readonly linear: Float64Array;
  readonly gramTimesOutput: Float64Array;
}

function createCytofCoordinateWorkspace(count: number): CytofCoordinateWorkspace {
  return {
    linear: new Float64Array(count),
    gramTimesOutput: new Float64Array(count),
  };
}

function updateCytofCoordinate(
  plan: CytofNnlsPlan,
  source: number,
  zeroThreshold: number,
  output: Float64Array,
  linear: Float64Array,
  gramTimesOutput: Float64Array,
): void {
  let next = output[source] +
    (linear[source] - gramTimesOutput[source]) / plan.gram[source][source];
  if (next <= zeroThreshold) next = 0;
  const delta = next - output[source];
  if (delta === 0) return;
  output[source] = next;
  for (let target = 0; target < output.length; target++) {
    gramTimesOutput[target] += plan.gram[target][source] * delta;
  }
}

type CytofActiveSetPolishResult =
  | Readonly<{ accepted: false }>
  | Readonly<{
      accepted: true;
      diagnostics: CytofNnlsEventDiagnostics | null;
    }>;

/**
 * Coordinate descent normally identifies the correct non-zero support quickly even when its
 * last few gradient digits converge slowly. Solve that frozen support once with Householder QR,
 * then accept only if the complete NNLS KKT conditions hold. Any uncertain support still falls
 * through to the full Lawson-Hanson-style active-set solver.
 */
function polishCytofCoordinateActiveSet(
  plan: CytofNnlsPlan,
  measured: ArrayLike<number>,
  output: Float64Array,
  measuredScale: number,
  coordinateIterations: number,
  includeDiagnostics: boolean,
): CytofActiveSetPolishResult {
  const count = plan.channels.length;
  const zeroThreshold = plan.settings.tolerance * measuredScale;
  const kktThreshold = plan.settings.kktTolerance * measuredScale;
  const activeIndices: number[] = [];
  for (let source = 0; source < count; source++) {
    if (output[source] > zeroThreshold) activeIndices.push(source);
  }
  if (activeIndices.length === 0) return { accepted: false };

  let activeSolution: Float64Array;
  try {
    activeSolution = solveActiveLeastSquares(
      plan.design,
      measured,
      activeIndices,
      plan.settings.tolerance * Math.max(1, count),
    );
  } catch (error) {
    if (error instanceof CytofCompensationError && error.code === "rank-deficient-active-set") {
      return { accepted: false };
    }
    throw error;
  }
  if (activeSolution.some((value) => !Number.isFinite(value) || value <= zeroThreshold)) {
    return { accepted: false };
  }

  output.fill(0);
  const active = new Uint8Array(count);
  for (let index = 0; index < activeIndices.length; index++) {
    const source = activeIndices[index];
    output[source] = activeSolution[index];
    active[source] = 1;
  }
  const residual = new Float64Array(count);
  let residualSquares = 0;
  for (let receiver = 0; receiver < count; receiver++) {
    let reconstructed = 0;
    for (let source = 0; source < count; source++) {
      reconstructed += plan.design[receiver][source] * output[source];
    }
    residual[receiver] = measured[receiver] - reconstructed;
    residualSquares += residual[receiver] * residual[receiver];
  }
  let kktViolation = 0;
  for (let source = 0; source < count; source++) {
    const gradient = dotColumn(plan.design, source, residual);
    kktViolation = active[source]
      ? Math.max(kktViolation, Math.abs(gradient))
      : Math.max(kktViolation, Math.max(0, gradient));
  }
  if (!Number.isFinite(kktViolation) || kktViolation > kktThreshold) {
    return { accepted: false };
  }
  return {
    accepted: true,
    diagnostics: includeDiagnostics
      ? Object.freeze({
          iterations: coordinateIterations,
          activeSetSize: activeIndices.length,
          residualNorm: Math.sqrt(residualSquares),
          objective: residualSquares,
          kktViolation,
          converged: true as const,
        })
      : null,
  };
}

function solveCytofNnlsEventWithWorkspace(
  plan: CytofNnlsPlan,
  measured: ArrayLike<number>,
  output: Float64Array,
  workspace: CytofCoordinateWorkspace,
  includeDiagnostics: boolean,
  executionStats?: CytofNnlsExecutionStats,
): CytofNnlsEventDiagnostics | null {
  const count = plan.channels.length;
  if (measured.length !== count || output.length !== count) {
    throw new CytofCompensationError(
      "dimension-mismatch",
      "CyTOF NNLS measured and output vectors must match the plan channel count.",
    );
  }

  const { linear, gramTimesOutput } = workspace;
  gramTimesOutput.fill(0);
  let measuredScale = 1;
  for (let receiver = 0; receiver < count; receiver++) {
    if (!Number.isFinite(measured[receiver])) {
      throw new CytofCompensationError(
        "non-finite-input",
        `CyTOF NNLS input channel ${receiver + 1} is non-finite.`,
      );
    }
    measuredScale = Math.max(measuredScale, Math.abs(measured[receiver]));
    output[receiver] = 0;
  }
  for (let source = 0; source < count; source++) {
    linear[source] = dotColumn(plan.design, source, measured);
  }
  const kktThreshold = plan.settings.kktTolerance * measuredScale;
  const zeroThreshold = plan.settings.tolerance * measuredScale;
  const coordinateThreshold = Math.min(
    kktThreshold,
    plan.settings.tolerance * measuredScale * 1e-4,
  );
  const coordinateIterationLimit = Math.min(
    plan.settings.maxIterations,
    CYTOF_COORDINATE_SWEEP_LIMIT,
  );

  for (let iteration = 1; iteration <= coordinateIterationLimit; iteration++) {
    for (let source = 0; source < count; source++) {
      updateCytofCoordinate(
        plan, source, zeroThreshold, output, linear, gramTimesOutput,
      );
    }
    for (let source = count - 1; source >= 0; source--) {
      updateCytofCoordinate(
        plan, source, zeroThreshold, output, linear, gramTimesOutput,
      );
    }

    let kktViolation = 0;
    let activeSetSize = 0;
    for (let source = 0; source < count; source++) {
      const gradient = linear[source] - gramTimesOutput[source];
      if (output[source] > zeroThreshold) {
        activeSetSize++;
        kktViolation = Math.max(kktViolation, Math.abs(gradient));
      } else {
        kktViolation = Math.max(kktViolation, Math.max(0, gradient));
      }
    }
    if (Number.isFinite(kktViolation) && kktViolation <= coordinateThreshold) {
      if (executionStats) {
        executionStats.coordinateConvergedEvents++;
        executionStats.coordinateIterations += iteration;
        executionStats.maxCoordinateIterations = Math.max(
          executionStats.maxCoordinateIterations,
          iteration,
        );
      }
      if (!includeDiagnostics) return null;
      let residualSquares = 0;
      for (let receiver = 0; receiver < count; receiver++) {
        let reconstructed = 0;
        for (let source = 0; source < count; source++) {
          reconstructed += plan.design[receiver][source] * output[source];
        }
        const residual = measured[receiver] - reconstructed;
        residualSquares += residual * residual;
      }
      for (let source = 0; source < count; source++) {
        if (!Number.isFinite(output[source]) || output[source] < 0) {
          throw new CytofCompensationError(
            "non-finite-output",
            `CyTOF NNLS output channel ${source + 1} is non-finite or negative.`,
          );
        }
      }
      return Object.freeze({
        iterations: iteration,
        activeSetSize,
        residualNorm: Math.sqrt(residualSquares),
        objective: residualSquares,
        kktViolation,
        converged: true as const,
      });
    }
  }

  const polished = polishCytofCoordinateActiveSet(
    plan,
    measured,
    output,
    measuredScale,
    coordinateIterationLimit,
    includeDiagnostics,
  );
  if (polished.accepted) {
    if (executionStats) {
      executionStats.activeSetPolishedEvents++;
      executionStats.coordinateIterations += coordinateIterationLimit;
      executionStats.maxCoordinateIterations = Math.max(
        executionStats.maxCoordinateIterations,
        coordinateIterationLimit,
      );
    }
    return polished.diagnostics;
  }

  if (executionStats) {
    executionStats.qrFallbackEvents++;
    executionStats.coordinateIterations += coordinateIterationLimit;
    executionStats.maxCoordinateIterations = Math.max(
      executionStats.maxCoordinateIterations,
      coordinateIterationLimit,
    );
  }
  return solveCytofNnlsEventQr(plan, measured, output);
}

function previousSolveCytofNnlsEvent(
  plan: CytofNnlsPlan,
  measured: ArrayLike<number>,
  output: Float64Array = new Float64Array(plan.channels.length),
): CytofNnlsEventDiagnostics {
  return solveCytofNnlsEventWithWorkspace(
    plan,
    measured,
    output,
    createCytofCoordinateWorkspace(plan.channels.length),
    true,
    undefined,
  )!;
}

function previousCompensateCytofRange(
  measuredColumns: readonly Float64Array[],
  plan: CytofNnlsPlan,
  outputColumns: readonly (Float64Array | Float32Array)[],
  options: CytofRangeOptions = {},
): void {
  const count = plan.channels.length;
  if (
    measuredColumns.length !== count ||
    outputColumns.length !== count ||
    measuredColumns.some((column) => !(column instanceof Float64Array)) ||
    outputColumns.some(
      (column) => !(column instanceof Float64Array) && !(column instanceof Float32Array),
    )
  ) {
    throw new CytofCompensationError(
      "dimension-mismatch",
      "CyTOF compensation requires one input and output column per included channel.",
    );
  }
  const eventCount = measuredColumns[0]?.length ?? 0;
  if (measuredColumns.some((column) => column.length !== eventCount)) {
    throw new CytofCompensationError(
      "dimension-mismatch",
      "CyTOF compensation input columns must have equal event counts.",
    );
  }
  const inputStart = options.inputStart ?? 0;
  const inputEnd = options.inputEnd ?? eventCount;
  const outputStart = options.outputStart ?? 0;
  const solveCount = inputEnd - inputStart;
  if (
    !Number.isSafeInteger(inputStart) ||
    !Number.isSafeInteger(inputEnd) ||
    !Number.isSafeInteger(outputStart) ||
    inputStart < 0 ||
    inputEnd < inputStart ||
    inputEnd > eventCount ||
    outputStart < 0 ||
    outputColumns.some((column) => outputStart + solveCount > column.length)
  ) {
    throw new CytofCompensationError(
      "dimension-mismatch",
      "CyTOF compensation range is outside its input or output columns.",
    );
  }
  const measured = new Float64Array(count);
  const solved = new Float64Array(count);
  const workspace = createCytofCoordinateWorkspace(count);
  for (let event = inputStart; event < inputEnd; event++) {
    for (let channel = 0; channel < count; channel++) {
      const value = measuredColumns[channel][event];
      if ((options.validateMeasuredValues ?? true) && !Number.isFinite(value)) {
        throw new CytofCompensationError(
          "non-finite-input",
          `CyTOF compensation event ${event + 1}, channel ${channel + 1} is non-finite.`,
        );
      }
      measured[channel] = value;
    }
    solveCytofNnlsEventWithWorkspace(
      plan,
      measured,
      solved,
      workspace,
      false,
      options.executionStats,
    );
    const outputEvent = outputStart + event - inputStart;
    for (let channel = 0; channel < count; channel++) {
      const value = solved[channel];
      if ((options.validateOutputValues ?? true) && !Number.isFinite(value)) {
        throw new CytofCompensationError(
          "non-finite-output",
          `CyTOF compensation output event ${event + 1}, channel ${channel + 1} is non-finite.`,
        );
      }
      outputColumns[channel][outputEvent] = value;
    }
  }
}
