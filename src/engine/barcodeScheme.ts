// barcodeScheme.ts — a debarcoding strategy from a sample table.
//
// One multiplexed CyTOF tube holds many samples, each carrying a combination of barcode
// isotopes. The wet-lab record of that combination is a table: one row per sample, one column
// per barcode channel holding 0/1. Debarcoding in GateLab is manual gating on the barcode
// planes: four gates per plane (one per state of the pair), and one population per sample that
// intersects one gate from each plane. This module turns the table into exactly that strategy,
// with the gates placed from a template, so the user tweaks gates rather than draws them.
//
// The table carries states only. Which channels are drawn together (the plane layout) is a
// separate declaration: proposed from column order, editable in the dialog, or written as
// "# plane:" header lines above the table. A plane may pair a barcode channel with a
// display-only partner (usually the DNA channel) when the scheme has an odd number of
// channels; that plane gets two gates, and the display axis contributes no state.

import {
  newGateRef,
  newPopulation,
  newRootPopulation,
  type Gate,
  type PolyRectGate,
  type PopulationMap,
  type Vertex,
  type Population,
} from "./models";
import { isDnaChannel, legacyMassLabel, legacyMassToken, massLabel, massToken, planeLabel, tokenMatchesChannel, type MassToken } from "./barcodeMass";
import { punctuationInsensitive } from "./channelMatch";
import { quote, takeQuoted, withoutPadding } from "./codecs/delimitedText";
import { DEFAULT_BARCODE_TEMPLATE } from "./barcodeTemplate";
import { gateCorners, resolveGateSpace, toAsinhUnits, type GateSpaceContext, type ResolvedGateSpace } from "./gateSpace";
import {
  findDisplayPlanes,
  templateShapesFor,
  type BarcodeStateKey,
  type BarcodeTemplate,
  type LearnedBarcodeTemplate,
  type QcFitTails,
  type QcGateTemplate,
  type QcPopulationTemplate,
} from "./barcodeTemplate";
import { populationTreeOrder } from "./populations";
import { isCytofRawChannel } from "./transforms";
import { UNBOUNDED, rectangleRule, type RectangleBounds } from "./models";
import { transformFromSpec } from "./sample";
import { exactRawRange, nextRawValue, type RawPrecision } from "./float32Bounds";
import { transformPhrase } from "./gateSpaceBadge";
import { gateRefused, gateWritten, unhandledGate, type GateRefusal, type GateRefusalReason, type GateResult } from "./gateExportResult";

/**
 * Gate names use the mass alone ("194+195-"), as the lab's workspaces and barcode strings do. A
 * channel whose name spells no metal keeps the number GateLab took from it until 2026-09
 * (legacyMassToken: "450-530+" on V450-A x B530-A), so that a gate built now has the name an earlier
 * build gave it, and a scheme that version saved finds its gates' shapes by name.
 */
const massOnly = (channelKey: string): string => {
  const t = massToken(channelKey) ?? legacyMassToken(channelKey);
  return t ? String(t.mass) : channelKey;
};

// ---------------------------------------------------------------------------
// The table as written
// ---------------------------------------------------------------------------

export interface PlaneDeclaration {
  x: string;
  y: string;
  xDisplay: boolean;
  yDisplay: boolean;
  line: number;
}

/**
 * A "# gate:" header line: a gate defined in the file rather than taken from a template.
 *
 *   # gate: CenterGate | rectangle | Time x Center | raw | x full | y 321.283..615.828
 *   # gate: DNA+Bead-Gate | polygon | 140Ce x DNA | asinh | (-0.475,4.3) (2.078,4.509) (4.227,5.428)
 *
 * Fields are separated by "|": name, type, the two channels joined by "x", the scale, then the
 * shape. The scale is "raw" (raw values), "asinh" (both axes in arcsinh display units), "linear"
 * (both axes untransformed display units) or one per axis as "linear, asinh". An arcsinh axis
 * may name the cofactor its coordinates were written at, "asinh(5)": a sample displayed at
 * another cofactor rescales them on import, and without one the sample's cofactor is assumed.
 * A rectangle is
 * written as ranges, "x lo..hi" and "y lo..hi"; "x full" spans the loaded file's whole range
 * (the Time axis). A polygon is a list of "(x,y)" points.
 *
 * A range "lo..hi" holds both of its ends, lo <= v <= hi, as every rectangle in this format has
 * since it existed. "lo..<hi" holds lo but not hi, lo <= v < hi, which is Gating-ML's rule and
 * the one a rectangle drawn in GateLab follows (models.ts, RectangleBounds):
 *
 *   # gate: Early | rectangle | Time x Center | raw | x 0..<500 | y 321.283..<615.828
 *
 * One rectangle has one rule, so its ranges are either all "..<" or all "..", a "full" axis
 * aside, which reaches past the data and is the same under both.
 */
export interface GateDeclaration {
  name: string;
  gate_type: "rectangle" | "polygon";
  x: string;
  y: string;
  space: "raw" | "display";
  transforms: { x: "identity" | "asinh"; y: "identity" | "asinh" };
  /** The cofactor an arcsinh axis was written at, when the scale names it ("asinh(5)"). */
  cofactors?: { x?: number; y?: number };
  vertices: Vertex[];
  xFull: boolean;
  yFull: boolean;
  /** A rectangle's edge rule: "closed" for "lo..hi", "half-open" for "lo..<hi". */
  bounds?: RectangleBounds;
  line: number;
}

/**
 * A "# population: Cells = AmplitudeGate, CenterGate, …" line. Populations nest in file order
 * unless a parent is named: "# population: B cells < Live = CD19+". A gate written as
 * "not CD3+" is a NOT-reference.
 */
export interface PopulationDeclaration {
  name: string;
  /** Parent by name; null means the previous population, or the attach point for the first. */
  parent: string | null;
  gates: string[];
  excluded: string[];
  line: number;
}

export interface BarcodeTable {
  headers: string[];
  rows: string[][];
  /** "# plane:" header lines, in order. */
  planeDeclarations: PlaneDeclaration[];
  /** "# gate:" header lines, in order. */
  gateDeclarations: GateDeclaration[];
  /** "# population:" header lines, in order: the hierarchy above the samples. */
  populationDeclarations: PopulationDeclaration[];
  /** "# samples under: Name": where the sample populations go; null means the last population. */
  samplesUnder: string | null;
  /** True when the file declares a hierarchy and carries no sample table at all. */
  hierarchyOnly: boolean;
  problems: string[];
  delimiter: "," | "\t" | ";";
}

function splitDelimited(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQuotes) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += c;
      }
    } else if (c === '"') {
      inQuotes = true;
    } else if (c === delim) {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

function detectDelimiter(headerLine: string): "," | "\t" | ";" {
  if (headerLine.includes("\t")) return "\t";
  if (!headerLine.includes(",") && headerLine.includes(";")) return ";";
  return ",";
}

/** Parse "# plane: 195Pt x 194Pt" or "# plane: 103Rh(display) x 89Y". */
function parsePlaneDeclaration(text: string, line: number): PlaneDeclaration | string {
  const body = text.replace(/^#\s*planes?\s*:\s*/i, "").trim();
  // The separator as it is written, an "x" standing alone, before any "x": "103Rh(axis) x 89Y"
  // was cut inside "axis" and refused, and a channel with an x in its name lost the letter.
  const spaced = body.split(/\s+[x×]\s+/i).filter(Boolean);
  const parts = spaced.length === 2 ? spaced : body.split(/\s*(?:x|×|\/|,)\s*/i).filter(Boolean);
  if (parts.length !== 2) {
    return `Line ${line}: a plane declaration names two channels separated by "x", as in "# plane: 195Pt x 194Pt" (got "${body}").`;
  }
  const read = (p: string) => {
    const m = /^(.*?)\s*\((display|dummy|shown|axis)\)\s*$/i.exec(p);
    return m ? { name: m[1].trim(), display: true } : { name: p.trim(), display: false };
  };
  const x = read(parts[0]);
  const y = read(parts[1]);
  if (x.display && y.display) return `Line ${line}: both axes of a plane cannot be display-only.`;
  return { x: x.name, y: y.name, xDisplay: x.display, yDisplay: y.display, line };
}

const NUMBER = String.raw`[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?`;

interface ScaleAxis {
  kind: "identity" | "asinh";
  cofactor?: number;
}

function parseScale(text: string, line: number): Pick<GateDeclaration, "space" | "transforms" | "cofactors"> | string {
  // "asinh (5)" → "asinh(5)", so a cofactor stays with its word when the words are split.
  const words = text.replace(/\s*\(\s*([^)]*?)\s*\)/g, "($1)").split(/\s*[,;/]\s*|\s+/).map((w) => w.trim().toLowerCase()).filter(Boolean);
  const one = (w: string): ScaleAxis | null => {
    const m = new RegExp(String.raw`^(?:asinh|arcsinh|display)(?:\((${NUMBER})\))?$`).exec(w);
    if (m) {
      if (m[1] === undefined) return { kind: "asinh" };
      const cofactor = Number(m[1]);
      return cofactor > 0 ? { kind: "asinh", cofactor } : null;
    }
    return w === "linear" || w === "identity" || w === "lin" ? { kind: "identity" } : null;
  };
  const display = (x: ScaleAxis, y: ScaleAxis): Pick<GateDeclaration, "space" | "transforms" | "cofactors"> => ({
    space: "display",
    transforms: { x: x.kind, y: y.kind },
    ...(x.cofactor !== undefined || y.cofactor !== undefined
      ? { cofactors: { ...(x.cofactor !== undefined ? { x: x.cofactor } : {}), ...(y.cofactor !== undefined ? { y: y.cofactor } : {}) } }
      : {}),
  });
  if (words.length === 1 && words[0] === "raw") return { space: "raw", transforms: { x: "identity", y: "identity" } };
  if (words.length === 1) {
    const k = one(words[0]);
    if (k) return display(k, k);
  }
  if (words.length === 2) {
    const kx = one(words[0]);
    const ky = one(words[1]);
    if (kx && ky) return display(kx, ky);
  }
  return `Line ${line}: the scale must be "raw", "asinh", "linear", "asinh(5)" naming the cofactor, or one per axis such as "linear, asinh(5)" (got "${text}").`;
}

/** Parse one "# gate:" line; see GateDeclaration for the form. */
function parseGateDeclaration(text: string, line: number): GateDeclaration | string {
  const body = text.replace(/^#\s*gate\s*:\s*/i, "").trim();
  const fields = body.split("|").map((f) => f.trim());
  if (fields.length < 5) {
    return `Line ${line}: a gate line has five fields separated by "|": name | rectangle or polygon | X x Y | scale | shape (got "${body}").`;
  }
  const [name, typeText, channelsText, scaleText, ...shapeFields] = fields;
  if (!name) return `Line ${line}: the gate has no name.`;
  const typeWord = typeText.toLowerCase();
  const gate_type = typeWord === "rectangle" || typeWord === "rect" ? "rectangle" : typeWord === "polygon" || typeWord === "poly" ? "polygon" : null;
  if (!gate_type) return `Line ${line}: gate "${name}" must be a rectangle or a polygon (got "${typeText}").`;
  const channels = channelsText.split(/\s+(?:x|×)\s+/i).map((c) => c.trim()).filter(Boolean);
  if (channels.length !== 2) return `Line ${line}: gate "${name}" names two channels joined by "x", as in "Time x Center" (got "${channelsText}").`;
  const scale = parseScale(scaleText, line);
  if (typeof scale === "string") return scale;
  const shape = shapeFields.join(" ").trim();
  if (gate_type === "polygon") {
    const pts = [...shape.matchAll(new RegExp(String.raw`\(\s*(${NUMBER})\s*[,;]\s*(${NUMBER})\s*\)`, "g"))];
    if (pts.length < 3) return `Line ${line}: polygon "${name}" needs at least three "(x,y)" points (got "${shape}").`;
    const vertices: Vertex[] = pts.map((m) => [Number(m[1]), Number(m[2])]);
    return { name, gate_type, x: channels[0], y: channels[1], ...scale, vertices, xFull: false, yFull: false, line };
  }
  type Range = { lo: number; hi: number; halfOpen: boolean };
  const axis = (which: "x" | "y"): Range | "full" | string => {
    const full = new RegExp(String.raw`(?:^|\s)${which}\s+full(?:\s|$)`, "i").test(shape);
    const m = new RegExp(String.raw`(?:^|\s)${which}\s+(${NUMBER})\s*(\.\.<|\.\.|…|to|-)\s*(${NUMBER})(?:\s|$)`, "i").exec(shape);
    if (full) return "full";
    if (!m) return `Line ${line}: rectangle "${name}" needs "${which} lo..hi", "${which} lo..<hi" or "${which} full" (got "${shape}").`;
    const halfOpen = m[2] === "..<";
    const lo = Number(m[1]);
    const hi = Number(m[3]);
    if (halfOpen && !(lo <= hi)) return `Line ${line}: rectangle "${name}" has "${which} ${m[1]}..<${m[3]}", whose upper end is below its lower one.`;
    return lo <= hi ? { lo, hi, halfOpen } : { lo: hi, hi: lo, halfOpen };
  };
  const ax = axis("x");
  const ay = axis("y");
  if (typeof ax === "string" && ax !== "full") return ax;
  if (typeof ay === "string" && ay !== "full") return ay;
  const ranges = [ax, ay].filter((r): r is Range => typeof r === "object");
  if (ranges.some((r) => r.halfOpen) && !ranges.every((r) => r.halfOpen)) {
    return `Line ${line}: rectangle "${name}" mixes "lo..hi" and "lo..<hi"; one rectangle has one rule, so write both ranges the same way.`;
  }
  const xr = ax === "full" ? { lo: 0, hi: 1 } : (ax as Range);
  const yr = ay === "full" ? { lo: 0, hi: 1 } : (ay as Range);
  const vertices: Vertex[] = [[xr.lo, yr.lo], [xr.hi, yr.lo], [xr.hi, yr.hi], [xr.lo, yr.hi]];
  const bounds: RectangleBounds = ranges.some((r) => r.halfOpen) ? "half-open" : "closed";
  return { name, gate_type, x: channels[0], y: channels[1], ...scale, vertices, xFull: ax === "full", yFull: ay === "full", bounds, line };
}

/**
 * A population or parent name as a "# population:" or "# samples under:" line writes it: as it is
 * where it reads back as itself, in double quotes (each quote doubled) where it holds "<", "=",
 * the word "under", a quote at its start, or ends in a delimiter a spreadsheet's padding would be
 * taken for; null where no line can carry it (a line break). The reader takes a quoted name
 * (quotedPopulationHead); a name that needs no quotes is written as every earlier build wrote it.
 */
export function hierarchyNameText(name: string): string | null {
  if (/[\r\n]/.test(name)) return null;
  return /[=<]|\bunder\b/i.test(name) || /^\s*"/.test(name) || /[,;\t]\s*$/.test(name) ? quote(name) : name;
}

const POPULATION_LINE_FORM = '"# population: Name = gate, gate, …" or "# population: Name < Parent = gate, …"';

/**
 * The name, parent and gate list of a population line whose name, or whose parent, is quoted
 * (hierarchyNameText); null when neither is, and the line is read as before. A quoted name ends at
 * its closing quote, so it may hold "<", "=" and "under".
 */
function quotedPopulationHead(body: string, line: number): { name: string; parent: string | null; gates: string } | string | null {
  const unclosed = `Line ${line}: a quoted name on this population line has no closing quote (got "${body}").`;
  let name: string;
  let after: string;
  const quotedName = takeQuoted(body);
  if (quotedName) {
    name = quotedName.value;
    after = quotedName.rest;
  } else {
    if (body.startsWith('"')) return unclosed;
    // A bare name: it ends where the reader has always ended it, at the first "<" or "under"
    // before the first "=". Only a quoted parent after it takes this path.
    const eq = body.indexOf("=");
    const head = eq < 0 ? body : body.slice(0, eq);
    const sep = /^(.+?)\s*(?:<|\bunder\b)\s*/i.exec(head);
    if (!sep || head[sep[0].length] !== '"') return null;
    name = sep[1].trim();
    after = body.slice(sep[1].length);
  }
  let rest = after.trimStart();
  let parent: string | null = null;
  const separator = /^(?:<|under\b)\s*/i.exec(rest);
  if (separator) {
    rest = rest.slice(separator[0].length);
    const quotedParent = takeQuoted(rest);
    if (quotedParent) {
      parent = quotedParent.value;
      rest = quotedParent.rest.trimStart();
    } else {
      if (rest.startsWith('"')) return unclosed;
      const eq = rest.indexOf("=");
      if (eq < 0) return `Line ${line}: a population line reads ${POPULATION_LINE_FORM} (got "${body}").`;
      parent = rest.slice(0, eq).trim();
      rest = rest.slice(eq);
    }
    if (!parent) return `Line ${line}: population "${name}" names no parent after "<".`;
  }
  const gates = /^=\s*(.*)$/.exec(rest);
  if (!gates) return `Line ${line}: a population line reads ${POPULATION_LINE_FORM} (got "${body}").`;
  return { name, parent, gates: gates[1] };
}

/** Parse one "# population: Cells = A, B, C" or "# population: B cells < Live = CD19+, not CD3+" line. */
function parsePopulationDeclaration(text: string, line: number): PopulationDeclaration | string {
  const body = text.replace(/^#\s*(?:population|qc|parent)\s*:\s*/i, "").trim();
  const quoted = quotedPopulationHead(body, line);
  if (typeof quoted === "string") return quoted;
  let name: string;
  let parent: string | null;
  let gateList: string;
  if (quoted) {
    ({ name, parent, gates: gateList } = quoted);
    if (!name) return `Line ${line}: the population has no name.`;
  } else {
    const m = /^([^=]+?)\s*=\s*(.*)$/.exec(body);
    if (!m) return `Line ${line}: a population line reads ${POPULATION_LINE_FORM} (got "${body}").`;
    const head = m[1].trim();
    const pm = /^(.+?)\s*(?:<|\bunder\b)\s*(.+)$/i.exec(head);
    name = (pm ? pm[1] : head).trim();
    parent = pm ? pm[2].trim() : null;
    if (!name) return `Line ${line}: the population has no name.`;
    if (pm && !parent) return `Line ${line}: population "${name}" names no parent after "<".`;
    gateList = m[2];
  }
  const gates: string[] = [];
  const excluded: string[] = [];
  for (const token of gateList.split(/\s*[,;&]\s*|\s+and\s+/i).map((g) => g.trim()).filter(Boolean)) {
    const neg = /^(?:not\s+|!\s*)(.+)$/i.exec(token);
    const gate = (neg ? neg[1] : token).trim();
    if (!gate) continue;
    gates.push(gate);
    if (neg) excluded.push(gate);
  }
  if (!gates.length) return `Line ${line}: population "${name}" lists no gates.`;
  return { name, parent, gates, excluded, line };
}

/**
 * A comment line as Excel may have written it: wrapped in quotes with inner quotes doubled, and
 * padded with trailing delimiters to the table's width ("# gate: … | y 3..4,,,"), which are not
 * part of the line: a rectangle's last range was refused with them, and its populations lost.
 */
function unquoteComment(raw: string): string {
  const t = withoutPadding(raw.trim());
  if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) return t.slice(1, -1).replace(/""/g, '"').trim();
  return t;
}

export function parseBarcodeTable(text: string): BarcodeTable {
  const lines = text.replace(/^﻿/, "").split(/\r?\n/);
  const problems: string[] = [];
  const planeDeclarations: PlaneDeclaration[] = [];
  const gateDeclarations: GateDeclaration[] = [];
  const populationDeclarations: PopulationDeclaration[] = [];
  let samplesUnder: string | null = null;
  const readComment = (raw: string, line: number): void => {
    const t = unquoteComment(raw);
    if (/^#\s*samples?\s+under\s*:/i.test(t)) {
      const written = t.replace(/^#\s*samples?\s+under\s*:\s*/i, "").trim();
      // Quoted as a "# population:" line quotes the name (hierarchyNameText).
      const quoted = takeQuoted(written);
      const name = quoted && !quoted.rest.trim() ? quoted.value : written;
      if (!name) problems.push(`Line ${line}: "# samples under:" names no population.`);
      else samplesUnder = name;
    } else if (/^#\s*planes?\s*:/i.test(t)) {
      const d = parsePlaneDeclaration(t, line);
      if (typeof d === "string") problems.push(d);
      else planeDeclarations.push(d);
    } else if (/^#\s*gate\s*:/i.test(t)) {
      const d = parseGateDeclaration(t, line);
      if (typeof d === "string") problems.push(d);
      else if (gateDeclarations.some((g) => g.name === d.name)) problems.push(`Line ${line}: gate "${d.name}" is defined twice.`);
      else gateDeclarations.push(d);
    } else if (/^#\s*(?:population|qc|parent)\s*:/i.test(t)) {
      const d = parsePopulationDeclaration(t, line);
      if (typeof d === "string") problems.push(d);
      else if (populationDeclarations.some((q) => q.name === d.name)) problems.push(`Line ${line}: population "${d.name}" is declared twice.`);
      else populationDeclarations.push(d);
    }
  };
  let headerIndex = -1;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    if (unquoteComment(raw).startsWith("#")) {
      readComment(raw, i + 1);
      continue;
    }
    headerIndex = i;
    break;
  }
  if (headerIndex < 0) {
    // A file of "# gate:" and "# population:" lines alone is a hierarchy without samples.
    const hierarchyOnly = populationDeclarations.length > 0;
    return {
      headers: [], rows: [], planeDeclarations, gateDeclarations, populationDeclarations, samplesUnder, hierarchyOnly,
      problems: hierarchyOnly ? problems : [...problems, "The file has no header row, and no \"# population:\" lines either."],
      delimiter: ",",
    };
  }
  const delimiter = detectDelimiter(lines[headerIndex]);
  const headers = splitDelimited(lines[headerIndex], delimiter);
  if (headers.some((h) => !h)) problems.push("Every column needs a header; one is blank.");
  const dup = headers.filter((h, i) => headers.indexOf(h) !== i);
  if (dup.length) problems.push(`Duplicate column header(s): ${[...new Set(dup)].join(", ")}.`);
  const rows: string[][] = [];
  for (let i = headerIndex + 1; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim()) continue;
    if (unquoteComment(raw).startsWith("#")) {
      readComment(raw, i + 1);
      continue;
    }
    const fields = splitDelimited(raw, delimiter);
    if (fields.length !== headers.length) {
      problems.push(`Line ${i + 1} has ${fields.length} field(s); the header has ${headers.length}.`);
      continue;
    }
    rows.push(fields);
  }
  const hierarchyOnly = !rows.length && populationDeclarations.length > 0;
  if (!rows.length && !hierarchyOnly) problems.push("The table has no sample rows.");
  return { headers, rows, planeDeclarations, gateDeclarations, populationDeclarations, samplesUnder, hierarchyOnly, problems, delimiter };
}

// ---------------------------------------------------------------------------
// Resolving the table against the loaded sample
// ---------------------------------------------------------------------------

export interface BarcodeChannelLike {
  key: string;
  pnn: string;
  marker: string | null;
}

export interface BarcodePlane {
  /** Channel keys. */
  x: string;
  y: string;
  xIsBarcode: boolean;
  yIsBarcode: boolean;
}

export interface BarcodeSample {
  rowNumber: number;
  name: string;
  fileName: string | null;
  /** State per barcode channel key. */
  states: Record<string, boolean>;
  metadata: Record<string, string>;
}

export interface BarcodeScheme {
  /** Barcode channel keys, in table column order. */
  channels: string[];
  /** Column header that produced each channel key. */
  channelHeaders: Record<string, string>;
  planes: BarcodePlane[];
  samples: BarcodeSample[];
  metadataColumns: string[];
  /** Gates and QC populations the file defines itself (see GateDeclaration). */
  gateDeclarations: GateDeclaration[];
  populationDeclarations: PopulationDeclaration[];
  samplesUnder: string | null;
  /** A hierarchy with no sample table: planes and samples are empty and that is not a problem. */
  hierarchyOnly: boolean;
  problems: string[];
  notes: string[];
}

const RESERVED = {
  name: /^(name|population|population_name|sample_name)$/i,
  fileName: /^(file_name|filename|file|fcs|output|output_file)$/i,
  sampleId: /^(sample_id|sample|id)$/i,
  barcode: /^(barcode|barcodes|code)$/i,
};

const TRUE_STATES = new Set(["1", "+", "pos", "positive", "true", "yes", "y"]);
const FALSE_STATES = new Set(["0", "-", "neg", "negative", "false", "no", "n", "−"]);

function parseState(value: string): boolean | null {
  const v = value.trim().toLowerCase();
  if (TRUE_STATES.has(v)) return true;
  if (FALSE_STATES.has(v)) return false;
  return null;
}

/**
 * Resolve a scheme token to one loaded channel, or report the candidates: by exact name, then by
 * the isotope it carries (massToken), and last, for a token that carries none, as a label GateLab
 * wrote until 2026-09 (legacyLabelChannel).
 */
export function resolveMassToken(
  token: string,
  channels: BarcodeChannelLike[],
): { key: string } | { candidates: string[] } {
  const exact = channels.find((c) => c.key === token || c.pnn === token || c.marker === token);
  if (exact) return { key: exact.key };
  const t: MassToken | null = massToken(token);
  if (!t) return legacyLabelChannel(token, channels);
  const hits = channels.filter((c) =>
    tokenMatchesChannel(t, c.pnn) || tokenMatchesChannel(t, c.key) || (c.marker ? tokenMatchesChannel(t, c.marker) : false));
  const keys = [...new Set(hits.map((c) => c.key))];
  return keys.length === 1 ? { key: keys[0] } : { candidates: keys };
}

/**
 * A token that spells no metal and is not a bare mass, read as the label GateLab wrote for a channel
 * until 2026-09 (60a69a9, and the public release 0.8.3), which took any name's letters and digits for
 * an isotope (legacyMassLabel): "67Ki" for Ki67, "220B" for B220, "450V" for V450-A. It names the
 * channel whose name gives that label, where exactly one does; where several do, it names none and
 * they are the candidates. Those versions read their own labels back this way; without this step a
 * hierarchy CSV or scheme they saved loses every gate on such a channel.
 */
function legacyLabelChannel(token: string, channels: BarcodeChannelLike[]): { key: string } | { candidates: string[] } {
  const s = token.trim();
  if (!/^\d{2,3}[A-Z][a-z]?$/.test(s)) return { candidates: [] };
  const hits = channels.filter((c) => [c.key, c.pnn, c.marker].some((n) => !!n && legacyMassLabel(n) === s));
  const keys = [...new Set(hits.map((c) => c.key))];
  return keys.length === 1 ? { key: keys[0] } : { candidates: keys };
}

/** Expand "89+196-113+115-194-195-" into per-token states. */
export function parseBarcodeString(value: string): { token: string; state: boolean }[] | null {
  const out: { token: string; state: boolean }[] = [];
  const re = /(\d{2,3}[A-Z][a-z]?|\d{2,3})\s*([+\-−])/g;
  let m: RegExpExecArray | null;
  let consumed = 0;
  const s = value.trim();
  while ((m = re.exec(s))) {
    out.push({ token: m[1], state: m[2] === "+" });
    consumed = re.lastIndex;
  }
  if (!out.length || s.slice(consumed).replace(/[\s,;]/g, "").length) return null;
  return out;
}

/** Pair barcode channels in order; a leftover channel is shown against the DNA channel. */
export function proposePlanes(
  barcodeChannels: string[],
  channels: BarcodeChannelLike[],
  declared: PlaneDeclaration[],
): { planes: BarcodePlane[]; problems: string[]; notes: string[] } {
  const problems: string[] = [];
  const notes: string[] = [];
  const planes: BarcodePlane[] = [];
  const covered = new Set<string>();

  if (declared.length) {
    for (const d of declared) {
      const rx = resolveMassToken(d.x, channels);
      const ry = resolveMassToken(d.y, channels);
      if (!("key" in rx) || !("key" in ry)) {
        const which = !("key" in rx) ? d.x : d.y;
        const cands = !("key" in rx) ? rx.candidates : (ry as { candidates: string[] }).candidates;
        problems.push(`Line ${d.line}: "${which}" ${cands.length ? `matches ${cands.length} channels (${cands.join(", ")})` : "matches no loaded channel"}.`);
        continue;
      }
      const plane: BarcodePlane = { x: rx.key, y: ry.key, xIsBarcode: !d.xDisplay, yIsBarcode: !d.yDisplay };
      for (const [k, isBarcode] of [[plane.x, plane.xIsBarcode], [plane.y, plane.yIsBarcode]] as const) {
        if (covered.has(k)) problems.push(`Line ${d.line}: channel ${k} appears in more than one plane.`);
        covered.add(k);
        if (isBarcode && !barcodeChannels.includes(k)) {
          problems.push(`Line ${d.line}: ${k} is declared as a barcode axis but the table has no state column for it. Mark it "(display)" or add the column.`);
        }
        if (!isBarcode && barcodeChannels.includes(k)) {
          problems.push(`Line ${d.line}: ${k} is declared display-only but the table has a state column for it.`);
        }
      }
      planes.push(plane);
    }
    const missing = barcodeChannels.filter((k) => !covered.has(k));
    if (missing.length) problems.push(`No declared plane draws ${missing.join(", ")}.`);
    return { planes, problems, notes };
  }

  for (let i = 0; i + 1 < barcodeChannels.length; i += 2) {
    // Second channel on x, first on y: the nPhos4 convention ("194+195-" reads y then x).
    planes.push({ x: barcodeChannels[i + 1], y: barcodeChannels[i], xIsBarcode: true, yIsBarcode: true });
  }
  if (barcodeChannels.length % 2 === 1) {
    const odd = barcodeChannels[barcodeChannels.length - 1];
    const dna = channels.find((c) => !barcodeChannels.includes(c.key) && (isDnaChannel(c.pnn) || isDnaChannel(c.key) || (c.marker ? isDnaChannel(c.marker) : false)));
    if (dna) {
      planes.push({ x: dna.key, y: odd, xIsBarcode: false, yIsBarcode: true });
      notes.push(`${odd} has no partner, so it is drawn against ${dna.key} (display only).`);
    } else {
      problems.push(`${odd} has no partner and no DNA channel was found to draw it against; declare a plane for it.`);
    }
  }
  return { planes, problems, notes };
}

export function resolveBarcodeScheme(
  table: BarcodeTable,
  channels: BarcodeChannelLike[],
  planesOverride?: BarcodePlane[],
): BarcodeScheme {
  const problems = [...table.problems];
  const notes: string[] = [];
  const h = table.headers;
  const col = (re: RegExp) => h.findIndex((x) => re.test(x));
  const nameCol = col(RESERVED.name);
  const fileCol = col(RESERVED.fileName);
  const sampleIdCol = col(RESERVED.sampleId);
  const barcodeCol = col(RESERVED.barcode);

  // Channel columns: a header that resolves to exactly one loaded channel and whose values are
  // all states. Anything else is metadata (a header that resolves but holds other values is a
  // problem, because it is almost certainly a mistyped state).
  const channelCols: { index: number; key: string; header: string }[] = [];
  const metaCols: number[] = [];
  h.forEach((header, i) => {
    if ([nameCol, fileCol, sampleIdCol, barcodeCol].includes(i)) return;
    const r = resolveMassToken(header, channels);
    if ("key" in r) {
      const bad = table.rows.filter((row) => parseState(row[i]) === null);
      if (bad.length) {
        problems.push(`Column "${header}" names channel ${r.key} but ${bad.length} row(s) hold something other than a state (0/1, -/+): first at row ${table.rows.indexOf(bad[0]) + 1}.`);
      }
      channelCols.push({ index: i, key: r.key, header });
      return;
    }
    if (r.candidates.length > 1) {
      problems.push(`Column "${header}" matches ${r.candidates.length} channels (${r.candidates.join(", ")}); name it more fully.`);
      return;
    }
    metaCols.push(i);
  });
  const dupKeys = channelCols.map((c) => c.key).filter((k, i, a) => a.indexOf(k) !== i);
  if (dupKeys.length) problems.push(`Two columns resolve to the same channel: ${[...new Set(dupKeys)].join(", ")}.`);

  // Samples.
  const samples: BarcodeSample[] = [];
  const combos = new Map<string, number[]>();
  const stringChannels: string[] = [];
  table.rows.forEach((row, ri) => {
    const rowNumber = ri + 1;
    const states: Record<string, boolean> = {};
    for (const c of channelCols) {
      const s = parseState(row[c.index]);
      if (s !== null) states[c.key] = s;
    }
    if (barcodeCol >= 0) {
      const parsed = parseBarcodeString(row[barcodeCol]);
      if (!parsed) {
        problems.push(`Row ${rowNumber}: barcode "${row[barcodeCol]}" is not a sequence of mass tokens with signs.`);
      } else {
        for (const { token, state } of parsed) {
          const r = resolveMassToken(token, channels);
          if (!("key" in r)) {
            problems.push(`Row ${rowNumber}: barcode token "${token}" ${r.candidates.length ? `matches ${r.candidates.join(", ")}` : "matches no loaded channel"}.`);
            continue;
          }
          if (r.key in states && states[r.key] !== state) {
            problems.push(`Row ${rowNumber}: the barcode string and the ${r.key} column disagree.`);
          }
          states[r.key] = state;
          if (!stringChannels.includes(r.key)) stringChannels.push(r.key);
        }
      }
    }
    const metadata: Record<string, string> = {};
    for (const i of metaCols) metadata[h[i]] = row[i];
    if (sampleIdCol >= 0) metadata[h[sampleIdCol]] = row[sampleIdCol];
    if (barcodeCol >= 0) metadata[h[barcodeCol]] = row[barcodeCol];
    const fileName = fileCol >= 0 && row[fileCol] ? row[fileCol] : null;
    const name =
      (nameCol >= 0 && row[nameCol]) ||
      (sampleIdCol >= 0 && row[sampleIdCol]) ||
      (fileName ? fileName.replace(/\.[^.]+$/, "") : "") ||
      String(rowNumber).padStart(2, "0");
    samples.push({ rowNumber, name, fileName, states, metadata });
  });

  const barcodeChannels = [...channelCols.map((c) => c.key), ...stringChannels.filter((k) => !channelCols.some((c) => c.key === k))];
  if (!barcodeChannels.length && !table.hierarchyOnly) problems.push("No barcode channel column was recognised: name each column by its isotope (89Y, 194Pt) or supply a barcode column.");

  for (const s of samples) {
    const missing = barcodeChannels.filter((k) => !(k in s.states));
    if (missing.length) problems.push(`Row ${s.rowNumber} (${s.name}): no state for ${missing.join(", ")}. A blank is not a zero.`);
    const combo = barcodeChannels.map((k) => (s.states[k] ? "1" : "0")).join("");
    combos.set(combo, [...(combos.get(combo) ?? []), s.rowNumber]);
  }
  for (const [combo, rows] of combos) {
    if (rows.length > 1) problems.push(`Rows ${rows.join(", ")} share the same barcode combination (${combo}); two populations would receive the same cells.`);
  }
  const names = samples.map((s) => s.name);
  const dupNames = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
  if (dupNames.length) problems.push(`Duplicate population name(s): ${dupNames.join(", ")}.`);

  const layout = table.hierarchyOnly
    ? { planes: [] as BarcodePlane[], problems: [] as string[], notes: [] as string[] }
    : planesOverride
      ? { planes: planesOverride, problems: [] as string[], notes: [] as string[] }
      : proposePlanes(barcodeChannels, channels, table.planeDeclarations);
  if (planesOverride) {
    const covered = new Set(planesOverride.flatMap((p) => [p.xIsBarcode ? p.x : "", p.yIsBarcode ? p.y : ""]));
    const missing = barcodeChannels.filter((k) => !covered.has(k));
    if (missing.length) layout.problems.push(`No plane draws ${missing.join(", ")}.`);
    const seen = new Set<string>();
    for (const p of planesOverride) {
      for (const k of [p.x, p.y]) {
        if (seen.has(k)) layout.problems.push(`Channel ${k} appears in more than one plane.`);
        seen.add(k);
      }
      if (p.x === p.y) layout.problems.push(`A plane cannot draw ${p.x} against itself.`);
      if (!p.xIsBarcode && !p.yIsBarcode) layout.problems.push(`The plane ${p.x} x ${p.y} has no barcode axis.`);
      for (const [k, isBarcode] of [[p.x, p.xIsBarcode], [p.y, p.yIsBarcode]] as const) {
        if (!isBarcode && barcodeChannels.includes(k)) layout.problems.push(`${k} is display-only in a plane but the table has a state column for it.`);
        if (isBarcode && !barcodeChannels.includes(k)) layout.problems.push(`${k} is a barcode axis but the table has no state column for it.`);
      }
    }
  }

  return {
    channels: barcodeChannels,
    channelHeaders: Object.fromEntries(channelCols.map((c) => [c.key, c.header])),
    planes: layout.planes,
    samples,
    metadataColumns: [
      ...metaCols.map((i) => h[i]),
      ...(sampleIdCol >= 0 ? [h[sampleIdCol]] : []),
      ...(barcodeCol >= 0 ? [h[barcodeCol]] : []),
    ],
    gateDeclarations: linearOnLinearChannels(table.gateDeclarations, channels, notes),
    populationDeclarations: table.populationDeclarations,
    samplesUnder: table.samplesUnder,
    hierarchyOnly: table.hierarchyOnly,
    problems: [...problems, ...layout.problems],
    notes: [...notes, ...layout.notes],
  };
}

/**
 * The declarations, with an arcsinh axis read linear where its channel is one GateLab shows on its
 * raw values (Time, Event_length, Cell_length, File_number, by $PnN: transforms.ts
 * isCytofRawChannel), each such gate named in a note. A "display" or "asinh" scale states the axes'
 * display units, and these channels' display is linear; read through an arcsinh, a Time range
 * 0..1200 held no event (TI-3). GateLab's own writer writes "linear" on these axes.
 */
function linearOnLinearChannels(declarations: GateDeclaration[], channels: BarcodeChannelLike[], notes: string[]): GateDeclaration[] {
  return declarations.map((d) => {
    if (d.space !== "display") return d;
    const linear = (["x", "y"] as const).filter((axis) => {
      if (d.transforms[axis] !== "asinh") return false;
      const key = resolveQcChannel(d[axis], channels);
      const channel = key === null ? undefined : channels.find((c) => c.key === key);
      return channel !== undefined && isCytofRawChannel(channel.pnn || channel.key);
    });
    if (!linear.length) return d;
    const names = linear.map((axis) => d[axis]);
    notes.push(`Line ${d.line}: gate "${d.name}" is read on the linear values of ${names.join(" and ")}, as GateLab shows ${names.length === 1 ? "that channel" : "those channels"}, not through an arcsinh.`);
    const transforms = { ...d.transforms };
    const cofactors = { ...d.cofactors };
    for (const axis of linear) {
      transforms[axis] = "identity";
      delete cofactors[axis];
    }
    const { cofactors: _written, ...rest } = d;
    void _written;
    return { ...rest, transforms, ...(Object.keys(cofactors).length ? { cofactors } : {}) };
  });
}

// ---------------------------------------------------------------------------
// Building the strategy
// ---------------------------------------------------------------------------

export interface BarcodeGatingResult {
  gates: Record<string, Gate>;
  gate_order: string[];
  populations: PopulationMap;
  root_population_id: string;
  /** Population id → metadata fields, keyed by the ids in `populations`. */
  populationMetadata: Record<string, Record<string, string>>;
  metadataColumns: string[];
  /** Per plane, the gate id for each state key present. */
  gatesByPlane: { plane: BarcodePlane; gates: Partial<Record<BarcodeStateKey | "-" | "+", string>> }[];
  /** Gates created by this build; reused ones are not counted. */
  nGates: number;
  nPopulations: number;
  /** Existing gates referenced instead of created (see BarcodeBuildOptions.existingGates). */
  reusedGateIds: string[];
  /**
   * "# gate:" lines in the file that nothing used.
   *
   * A barcode gate takes its shape from a declaration only when the declaration's NAME equals the
   * name the plane's states generate ("113+115-" on a 115In x 113In plane); anything else falls
   * back to the template's generic shape. That fallback is silent and produces a strategy that
   * looks complete while holding gates nobody drew -- the nBass19 scheme declared its gates as
   * "113+115-Gate", Cytobank's own names, so eight of twelve barcode gates were quietly replaced
   * by template boxes. Reporting the lines that had no effect is what makes that visible.
   */
  unusedDeclarations: string[];
  /** QC populations created above the samples, outermost first, and anything left out. */
  qc: QcChainPreview;
  /**
   * The QC gates whose y thresholds were fitted to the sample (BarcodeBuildOptions.qcFit), and
   * those that kept the template's because the sample could not be fitted. Absent when no fit
   * was asked for.
   */
  qcFit?: QcFitReport;
}

export interface QcFitReport {
  /** The import's coverage; a gate with its own (QcGateTemplate.yFitCoverage) reports that one. */
  coverage: number;
  /**
   * Raw thresholds, the number of finite events they were taken from, and the share and tails
   * each gate was fitted with.
   */
  fitted: { name: string; channel: string; lo: number; hi: number; events: number; coverage: number; tails: QcFitTails }[];
  /** The template's raw thresholds, kept, and why. */
  kept: { name: string; channel: string; lo: number; hi: number; reason: string }[];
}

export interface QcChainPreview {
  /**
   * `fit` marks a gate the template marks for fitting its y thresholds to the sample
   * (QcGateTemplate.yFit); a gate reused from the workspace is never marked, as it keeps its own.
   */
  populations: { name: string; parent?: string; gates: { name: string; x: string; y: string; fit?: boolean }[] }[];
  /** Gates or populations left out because a channel could not be matched. */
  skipped: string[];
}

export interface BarcodeBuildOptions {
  /** Create the template's QC chain above the samples. */
  qc?: boolean;
  /** Loaded channels, for resolving the QC gates' channel names. */
  channels?: BarcodeChannelLike[];
  /**
   * Raw min/max per channel key, for a gate axis that spans the sample ("x full", the Time axis,
   * or "y full"). A full axis without one spans every value, unbounded.
   */
  ranges?: Record<string, [number, number]>;
  /**
   * Gates the workspace already holds. A gate with the same name on the same two channels is
   * referenced instead of created, so a scheme imported into a second hierarchy runs on the
   * first one's gates. Off when `reuse` is false.
   */
  existingGates?: readonly Gate[];
  reuse?: boolean;
  /**
   * Fit the y thresholds of the QC gates the template marks yFit to this sample: each gate this
   * build creates from such an entry holds the central `coverage` of the sample's events on its
   * y channel (qcCentralRange), all of the file's events counted, not the previous gate's
   * survivors. `column` gives a channel's raw values by key. A reused gate, and a gate from a
   * "# gate:" line or a learned template (no yFit), keeps its own thresholds. Without this
   * option the template's thresholds are used, as in the dialog's dry build. A gate's own
   * yFitCoverage and yFitTails override `coverage` and the default "both" (qcFitRange).
   * `sorted`, when given, supplies a channel's finite values already in ascending order
   * (qcSortedFinite), which is used instead of sorting `column`: the import dialog sorts each
   * channel once and refits on every change of setting from it.
   */
  qcFit?: {
    coverage: number;
    column: (channelKey: string) => ArrayLike<number> | undefined;
    sorted?: (channelKey: string) => Float64Array | undefined;
  };
}

/**
 * Fewer finite events than this on a channel, and a fitted QC gate keeps the template's
 * thresholds: at 95% coverage each 2.5% tail of 100 events is two or three events, and below that
 * one stray event would set the threshold.
 */
export const QC_FIT_MIN_EVENTS = 100;

export type QcCentralRange = { lo: number; hi: number; events: number } | { reason: string; events: number };

/** A channel's finite values in ascending order, NaN and infinite values left out. */
export function qcSortedFinite(values: ArrayLike<number>): Float64Array {
  let n = 0;
  for (let i = 0; i < values.length; i++) if (Number.isFinite(values[i])) n++;
  const sorted = new Float64Array(n);
  for (let i = 0, j = 0; i < values.length; i++) if (Number.isFinite(values[i])) sorted[j++] = values[i];
  sorted.sort();
  return sorted;
}

/**
 * The y thresholds of a fitted QC gate from a channel's n finite values in ascending order
 * (qcSortedFinite), exactly (none sampled).
 *
 * - "both": the central `coverage`. `lo` is the (k+1)th smallest value and `hi` the (k+1)th
 *   largest, k = round(n * (1 - coverage) / 2), so k events lie below `lo` and k above `hi`, and a
 *   closed rectangle on [lo, hi] holds n - 2k events, within one event of coverage * n (more where
 *   values tie at an edge).
 * - "low": the low tail alone. `lo` is the (k+1)th smallest value, k = round(n * (1 - coverage)),
 *   so k events lie below it; `hi` spans the sample as a full axis does (qcGateFor): the largest
 *   value plus 2% of the values' range. The rectangle holds the n - k events from `lo` up.
 * - "high" mirrors "low": `hi` the (k+1)th largest value, `lo` the smallest value less 2% of the
 *   range, n - k events held.
 *
 * Too few events, or a rectangle of no height (every value it would hold equal), gives a reason
 * instead.
 */
export function qcFitRange(sorted: Float64Array, coverage: number, tails: QcFitTails = "both"): QcCentralRange {
  if (!(coverage > 0 && coverage <= 1)) throw new Error(`The fitted share of events must be above 0 and at most 100% (got ${coverage * 100}%).`);
  const n = sorted.length;
  if (n < QC_FIT_MIN_EVENTS) return { reason: `${n.toLocaleString("en-US")} event${n === 1 ? "" : "s"} with a finite value, fewer than the ${QC_FIT_MIN_EVENTS} a fit needs`, events: n };
  const share = `${Math.round(coverage * 1000) / 10}%`;
  if (tails === "both") {
    const k = Math.round((n * (1 - coverage)) / 2);
    const lo = sorted[k];
    const hi = sorted[n - 1 - k];
    if (!(lo < hi)) return { reason: `the central ${share} of its events all have the value ${lo}`, events: n };
    return { lo, hi, events: n };
  }
  const k = Math.round(n * (1 - coverage));
  const pad = (sorted[n - 1] - sorted[0]) * 0.02;
  const lo = tails === "low" ? sorted[k] : sorted[0] - pad;
  const hi = tails === "low" ? sorted[n - 1] + pad : sorted[n - 1 - k];
  if (!(lo < hi)) return { reason: `all of its events have the value ${sorted[0]}`, events: n };
  return { lo, hi, events: n };
}

/**
 * The central `coverage` of a channel's finite values, exactly (sorted, none sampled): `lo` is the
 * (k+1)th smallest value and `hi` the (k+1)th largest, k = round(n * (1 - coverage) / 2) of the n
 * finite values, so k events lie below `lo` and k above `hi`, and a closed rectangle on [lo, hi]
 * holds n - 2k events, within one event of coverage * n (more where values tie at an edge).
 * NaN and infinite values are left out of n. Too few events, or every central value equal (a
 * rectangle of no height), gives a reason instead. `tails` other than "both": see qcFitRange.
 */
export function qcCentralRange(values: ArrayLike<number>, coverage: number, tails: QcFitTails = "both"): QcCentralRange {
  if (!(coverage > 0 && coverage <= 1)) throw new Error(`The fitted share of events must be above 0 and at most 100% (got ${coverage * 100}%).`);
  return qcFitRange(qcSortedFinite(values), coverage, tails);
}

/** The role words a QC gate may name its channel by (resolveQcChannel), as punctuationInsensitive gives them. */
const QC_ROLE_WORDS = new Set(["time", "center", "offset", "width", "residual", "amplitude", "eventlength"]);

/**
 * A QC gate's channel, by exact name, by isotope, or by role: "Time", "Center", "Offset",
 * "Width", "Residual", "Amplitude" and "Event_length" match the same word in the loaded names
 * regardless of case and punctuation, or a loaded name that starts or ends with it; "DNA" matches
 * an intercalator channel; "Live" a cisplatin or viability channel. Any other name is found as
 * itself with case and punctuation ignored (channelMatch.punctuationInsensitive, which keeps the
 * letters of every script and every sign), then by the metal it spells, and only where that finds
 * one channel; then, where it spells no metal, as a label GateLab wrote until 2026-09 for the one
 * channel that gives it ("67Ki" for Ki67; resolveMassToken), which no later step could take;
 * otherwise it is refused, and the gate is left out by name.
 *
 * Until 2026-09 case and punctuation were ignored by keeping a-z and 0-9 only, so a gate line on
 * TCRγδ was placed on TCRαβ over a file without TCRγδ, and on CD3- over one with CD3+; and any
 * name, not only a role word, was taken for the one loaded name that started or ended with it, so
 * a gate on CD3 was placed on CD38 over a file without CD3.
 */
export function resolveQcChannel(pattern: string, channels: BarcodeChannelLike[]): string | null {
  const exact = channels.find((c) => c.key === pattern || c.pnn === pattern || c.marker === pattern);
  if (exact) return exact.key;
  const p = punctuationInsensitive(pattern);
  const names = (c: BarcodeChannelLike) => [c.key, c.pnn, c.marker ?? ""];
  if (p === "dna") {
    const hit = channels.find((c) => names(c).some((n) => isDnaChannel(n)));
    return hit ? hit.key : null;
  }
  if (p === "live" || p === "viability") {
    const hit = channels.find((c) => names(c).some((n) => /198pt|pt198|cisplatin|live|viab/i.test(n)));
    return hit ? hit.key : null;
  }
  if (!p) return null;
  const byRole = channels.filter((c) => names(c).some((n) => punctuationInsensitive(n) === p));
  if (byRole.length === 1) return byRole[0].key;
  if (byRole.length > 1) return null;
  const byMass = resolveMassToken(pattern, channels);
  if ("key" in byMass) return byMass.key;
  // A learned template names the channel as its own file did ("103Rh_DNA", "198Pt_Live"); on a
  // file with another intercalator or viability isotope, fall back to the role.
  if (isDnaChannel(pattern)) return resolveQcChannel("DNA", channels);
  if (/198pt|pt198|cisplatin|live|viab/i.test(pattern)) return resolveQcChannel("Live", channels);
  if (!QC_ROLE_WORDS.has(p)) return null;
  const loose = channels.filter((c) => names(c).some((n) => {
    const q = punctuationInsensitive(n);
    return q.startsWith(p) || q.endsWith(p);
  }));
  return loose.length === 1 ? loose[0].key : null;
}

/** A declared gate as a template gate: the same record, minus the line number. */
function qcGateFromDeclaration(g: GateDeclaration): QcGateTemplate {
  return {
    name: g.name,
    x: g.x,
    y: g.y,
    gate_type: g.gate_type,
    space: g.space,
    ...(g.space === "display" ? { transforms: g.transforms } : {}),
    ...(g.cofactors ? { cofactors: g.cofactors } : {}),
    vertices: g.vertices.map(([x, y]) => [x, y] as Vertex),
    ...(g.xFull ? { xFull: true } : {}),
    ...(g.yFull ? { yFull: true } : {}),
    ...(g.gate_type === "rectangle" && g.bounds ? { bounds: g.bounds } : {}),
  };
}

export interface EffectiveQcChain {
  chain: QcPopulationTemplate[];
  /** Where the populations came from. */
  source: "file" | "template" | "none";
  /** Gates a declared population names that neither the file nor the template defines. */
  missing: string[];
}

/**
 * The QC chain an import creates: the file's "# population:" lines when it has any, each gate
 * taken from the file's "# gate:" line of that name or, failing that, from the template's
 * chain by name (so a hand-written file can list the standard gates without coordinates);
 * otherwise the template's own chain.
 */
export function effectiveQcChain(scheme: Pick<BarcodeScheme, "gateDeclarations" | "populationDeclarations">, template: BarcodeTemplate): EffectiveQcChain {
  if (!scheme.populationDeclarations.length) {
    return { chain: template.qc, source: template.qc.length ? "template" : "none", missing: [] };
  }
  const templateGates = new Map<string, QcGateTemplate>();
  for (const pop of template.qc) for (const g of pop.gates) if (!templateGates.has(g.name)) templateGates.set(g.name, g);
  const declared = new Map(scheme.gateDeclarations.map((g) => [g.name, g]));
  const missing: string[] = [];
  const chain: QcPopulationTemplate[] = scheme.populationDeclarations.map((pop) => ({
    name: pop.name,
    ...(pop.parent ? { parent: pop.parent } : {}),
    ...(pop.excluded.length ? { excluded: pop.excluded } : {}),
    gates: pop.gates.flatMap((name) => {
      const d = declared.get(name);
      if (d) return [qcGateFromDeclaration(d)];
      const t = templateGates.get(name);
      if (t) return [t];
      missing.push(`${pop.name} / ${name}`);
      return [];
    }),
  }));
  return { chain, source: "file", missing };
}

/** The QC preview for a scheme and template together: what the import would create and skip. */
export function previewQcChainFor(
  scheme: Pick<BarcodeScheme, "gateDeclarations" | "populationDeclarations">,
  template: BarcodeTemplate,
  channels: BarcodeChannelLike[],
): QcChainPreview & { source: EffectiveQcChain["source"] } {
  const eff = effectiveQcChain(scheme, template);
  const preview = previewQcChain(eff.chain, channels);
  return {
    ...preview,
    skipped: [...eff.missing.map((m) => `${m}: no "# gate:" line in the file and no gate of that name in the template.`), ...preview.skipped],
    source: eff.source,
  };
}

/** What the QC chain would create on this sample, and what it would skip. */
export function previewQcChain(qc: QcPopulationTemplate[], channels: BarcodeChannelLike[]): QcChainPreview {
  const populations: QcChainPreview["populations"] = [];
  const skipped: string[] = [];
  for (const pop of qc) {
    const gates: { name: string; x: string; y: string }[] = [];
    for (const g of pop.gates) {
      const x = resolveQcChannel(g.x, channels);
      const y = resolveQcChannel(g.y, channels);
      if (!x || !y) {
        skipped.push(`${pop.name} / ${g.name}: no channel matches ${!x ? g.x : g.y}.`);
        continue;
      }
      gates.push({ name: g.name, x, y, ...(g.yFit && !g.yFull ? { fit: true } : {}) });
    }
    if (gates.length) populations.push({ name: pop.name, ...(pop.parent ? { parent: pop.parent } : {}), gates });
    else skipped.push(`${pop.name}: none of its gates could be placed, so the population is left out.`);
  }
  return { populations, skipped };
}

/**
 * A polygon of eight vertices around the box [x0,x1] × [y0,y1]: the corners plus the midpoint of
 * each edge, so the gate can be bent rather than only resized.
 */
function octagonBox(x0: number, x1: number, y0: number, y1: number): Vertex[] {
  const xm = (x0 + x1) / 2;
  const ym = (y0 + y1) / 2;
  return [[x0, y0], [xm, y0], [x1, y0], [x1, ym], [x1, y1], [xm, y1], [x0, y1], [x0, ym]];
}

/** State colours: "--" blue, "+-" red, "-+" green, "++" orange, as the lab's screenshots read. */
const STATE_COLORS: Record<BarcodeStateKey, string> = {
  "--": "#377eb8",
  "+-": "#e41a1c",
  "-+": "#4daf4a",
  "++": "#ff7f00",
};

function stateOf(sample: BarcodeSample, plane: BarcodePlane): BarcodeStateKey | "-" | "+" {
  const xs = plane.xIsBarcode ? (sample.states[plane.x] ? "+" : "-") : null;
  const ys = plane.yIsBarcode ? (sample.states[plane.y] ? "+" : "-") : null;
  if (xs !== null && ys !== null) return `${xs}${ys}` as BarcodeStateKey;
  return (xs ?? ys) as "-" | "+";
}

/**
 * Gates from the template and one AND population per sample under a synthetic root, in the shape
 * `importGating` consumes. Gates are drawn in display space with the arcsinh transform recorded,
 * exactly as a hand-drawn CyTOF gate is stored.
 */
export function buildBarcodeGating(
  scheme: BarcodeScheme,
  template: BarcodeTemplate,
  cofactor: number,
  options: BarcodeBuildOptions = {},
): BarcodeGatingResult {
  if (scheme.problems.length) throw new Error(`The barcode scheme has ${scheme.problems.length} problem(s); fix them before importing.`);
  const gates: Record<string, Gate> = {};
  const gate_order: string[] = [];
  const gatesByPlane: BarcodeGatingResult["gatesByPlane"] = [];
  const QC_COLORS = ["#984ea3", "#a65628", "#999999", "#e6ab02", "#66c2a5", "#f781bf", "#377eb8", "#4daf4a"];
  let qcColor = 0;
  const qcPreview: QcChainPreview = { populations: [], skipped: [] };
  const reusable = options.reuse === false ? [] : options.existingGates ?? [];
  const reusedGateIds: string[] = [];
  /** An existing polygon or rectangle with this name on these channels, if any. */
  const priorGate = (name: string, x: string, y: string): Gate | undefined =>
    reusable.find((g) => (g.gate_type === "polygon" || g.gate_type === "rectangle") && g.name === name && g.x_channel === x && g.y_channel === y);
  /** Gate ids for the QC chain, per template population, in chain order. */
  const qcGateIds: string[][] = [];
  const qcEntries: QcPopulationTemplate[] = [];
  /** A gate created by this build, by name and channels: a second population referencing it shares it. */
  const createdQc = new Map<string, string>();
  const effective = effectiveQcChain(scheme, template);
  const qcFit: QcFitReport | undefined = options.qcFit ? { coverage: options.qcFit.coverage, fitted: [], kept: [] } : undefined;
  /** A channel's sorted finite values, sorted once however many gates and settings fit it. */
  const sortedByChannel = new Map<string, Float64Array | null>();
  const fitByChannel = new Map<string, QcCentralRange>();
  /**
   * The sample's thresholds for a gate this build creates, when the template marks it yFit, at
   * the gate's own share and tails when it has them.
   */
  const fitFor = (g: QcGateTemplate, y: string): { lo: number; hi: number } | undefined => {
    if (!options.qcFit || !qcFit || !g.yFit || g.yFull) return undefined;
    const coverage = g.yFitCoverage ?? options.qcFit.coverage;
    const tails: QcFitTails = g.yFitTails ?? "both";
    const key = `${y}\u0000${coverage}\u0000${tails}`;
    let fit = fitByChannel.get(key);
    if (!fit) {
      let sorted = sortedByChannel.get(y);
      if (sorted === undefined) {
        sorted = options.qcFit.sorted?.(y) ?? null;
        if (!sorted) {
          const column = options.qcFit.column(y);
          sorted = column ? qcSortedFinite(column) : null;
        }
        sortedByChannel.set(y, sorted);
      }
      fit = sorted ? qcFitRange(sorted, coverage, tails) : { reason: "its values could not be read", events: 0 };
      fitByChannel.set(key, fit);
    }
    if ("reason" in fit) {
      const ys = g.vertices.map((v) => v[1]);
      qcFit.kept.push({ name: g.name, channel: y, lo: Math.min(...ys), hi: Math.max(...ys), reason: fit.reason });
      return undefined;
    }
    qcFit.fitted.push({ name: g.name, channel: y, lo: fit.lo, hi: fit.hi, events: fit.events, coverage, tails });
    return fit;
  };
  for (const m of effective.missing) qcPreview.skipped.push(`${m}: no "# gate:" line in the file and no gate of that name in the template.`);
  if (options.qc && effective.chain.length) {
    const channels = options.channels ?? [];
    for (const pop of effective.chain) {
      const ids: string[] = [];
      const placed: { name: string; x: string; y: string }[] = [];
      for (const g of pop.gates) {
        const x = resolveQcChannel(g.x, channels);
        const y = resolveQcChannel(g.y, channels);
        if (!x || !y) {
          qcPreview.skipped.push(`${pop.name} / ${g.name}: no channel matches ${!x ? g.x : g.y}.`);
          continue;
        }
        const prior = priorGate(g.name, x, y);
        if (prior) {
          reusedGateIds.push(prior.gate_id);
          ids.push(prior.gate_id);
          placed.push({ name: prior.name, x, y });
          continue;
        }
        const createdKey = `${g.name}\u0000${x}\u0000${y}`;
        const already = createdQc.get(createdKey);
        const fitMark = g.yFit && !g.yFull ? { fit: true } : {};
        if (already) {
          ids.push(already);
          placed.push({ name: g.name, x, y, ...fitMark });
          continue;
        }
        const gate = qcGateFor(g, x, y, cofactor, options.ranges, fitFor(g, y));
        gate.color = QC_COLORS[qcColor++ % QC_COLORS.length];
        gates[gate.gate_id] = gate;
        gate_order.push(gate.gate_id);
        createdQc.set(createdKey, gate.gate_id);
        ids.push(gate.gate_id);
        placed.push({ name: gate.name, x, y, ...fitMark });
      }
      if (ids.length) {
        qcGateIds.push(ids);
        qcEntries.push(pop);
        qcPreview.populations.push({ name: pop.name, ...(pop.parent ? { parent: pop.parent } : {}), gates: placed });
      } else {
        qcPreview.skipped.push(`${pop.name}: none of its gates could be placed, so the population is left out.`);
      }
    }
  }
  const asinhSpace = (x: string, y: string) => ({
    space: "display" as const,
    transforms: { [x]: { kind: "asinh" as const, cofactor }, [y]: { kind: "asinh" as const, cofactor } },
  });
  const addGate = (g: PolyRectGate) => {
    gates[g.gate_id] = g;
    gate_order.push(g.gate_id);
  };
  /**
   * A barcode gate's shape from the file's own "# gate:" line of that name, when it has one:
   * its vertices in the plane's orientation (a line written with the channels the other way
   * round is swapped). Otherwise null and the template's shape is used.
   */
  const usedDeclarations = new Set<string>();
  const declaredShape = (name: string, plane: BarcodePlane): Vertex[] | null => {
    const d = scheme.gateDeclarations.find((g) => g.name === name && g.gate_type === "polygon");
    if (!d) return null;
    const channels = options.channels ?? [];
    const key = (c: string): string | null => {
      const r = resolveMassToken(c, channels);
      return "key" in r ? r.key : channels.find((ch) => ch.key === c || ch.pnn === c || ch.marker === c)?.key ?? null;
    };
    const dx = key(d.x);
    const dy = key(d.y);
    // The gate is held in arcsinh at this sample's cofactor (asinhSpace), so the line's own scale
    // is brought to it: raw values through the arcsinh, and arcsinh written at another cofactor
    // rescaled, as qcGateFor rescales a QC gate. Taken as written, a "raw" line was read as
    // arcsinh units, and a line at cofactor 5 on a sample at 4 held other raw values.
    const toSample = (axis: "x" | "y"): ((v: number) => number) => {
      if (d.space === "raw" || d.transforms[axis] === "identity") return (v) => Math.asinh(v / cofactor);
      const written = d.cofactors?.[axis];
      return written === undefined || written === cofactor ? (v) => v : (v) => Math.asinh((Math.sinh(v) * written) / cofactor);
    };
    const sx = toSample("x");
    const sy = toSample("y");
    if (dx === plane.x && dy === plane.y) {
      usedDeclarations.add(d.name);
      return d.vertices.map(([x, y]) => [sx(x), sy(y)] as Vertex);
    }
    if (dx === plane.y && dy === plane.x) {
      usedDeclarations.add(d.name);
      return d.vertices.map(([x, y]) => [sy(y), sx(x)] as Vertex);
    }
    return null;
  };

  for (const plane of scheme.planes) {
    const xLabel = planeLabel(plane.x);
    const yLabel = planeLabel(plane.y);
    const xName = massOnly(plane.x);
    const yName = massOnly(plane.y);
    const byState: Partial<Record<BarcodeStateKey | "-" | "+", string>> = {};
    if (plane.xIsBarcode && plane.yIsBarcode) {
      const shapes = templateShapesFor(template, xLabel, yLabel);
      for (const key of ["--", "+-", "-+", "++"] as const) {
        const [xs, ys] = key.split("") as ["-" | "+", "-" | "+"];
        // nPhos4 reads y then x: "194+195-" on a 195Pt (x) × 194Pt (y) plane.
        const name = `${yName}${ys}${xName}${xs}`;
        const prior = priorGate(name, plane.x, plane.y);
        if (prior) {
          reusedGateIds.push(prior.gate_id);
          byState[key] = prior.gate_id;
          continue;
        }
        const g: PolyRectGate = {
          gate_id: crypto.randomUUID(),
          name,
          gate_type: "polygon",
          x_channel: plane.x,
          y_channel: plane.y,
          vertices: declaredShape(name, plane) ?? shapes[key].map(([x, y]) => [x, y] as Vertex),
          color: STATE_COLORS[key],
          label_offset: null,
          ...asinhSpace(plane.x, plane.y),
        };
        addGate(g);
        byState[key] = g.gate_id;
      }
    } else {
      // One barcode axis, one display axis: two bands spanning the display axis, so the display
      // axis contributes nothing to membership. On the barcode axis each band spans its state's
      // extent in the template, which leaves the gap between the states the two-barcode planes
      // leave (1.5 to 1.8 in the default). Split at the boundary itself, the bands shared an
      // edge, and an event on it, which a polygon holds, went to both samples. A band never
      // reaches past the boundary, so a template whose states overlap is split there as before.
      const barcodeIsX = plane.xIsBarcode;
      const label = barcodeIsX ? xName : yName;
      const [dLo, dHi] = template.displayRange;
      const b = template.boundary;
      const onAxis = (key: BarcodeStateKey) => template.states[key].map((v) => v[barcodeIsX ? 0 : 1]);
      const negLo = Math.min(...onAxis("--"));
      const negHi = Math.min(Math.max(...onAxis("--")), b);
      const posLo = Math.max(Math.min(...onAxis(barcodeIsX ? "+-" : "-+")), b);
      const posHi = Math.max(...onAxis(barcodeIsX ? "+-" : "-+"));
      for (const [key, lo, hi, color] of [
        ["-", negLo, negHi, STATE_COLORS["--"]],
        ["+", posLo, posHi, STATE_COLORS[barcodeIsX ? "+-" : "-+"]],
      ] as const) {
        // An eight-vertex polygon around the band, so its edges can be bent like any other
        // barcode gate; the display axis is spanned in full.
        const vertices: Vertex[] = barcodeIsX ? octagonBox(lo, hi, dLo, dHi) : octagonBox(dLo, dHi, lo, hi);
        const prior = priorGate(`${label}${key}`, plane.x, plane.y);
        if (prior) {
          reusedGateIds.push(prior.gate_id);
          byState[key] = prior.gate_id;
          continue;
        }
        const g: PolyRectGate = {
          gate_id: crypto.randomUUID(),
          name: `${label}${key}`,
          gate_type: "polygon",
          x_channel: plane.x,
          y_channel: plane.y,
          vertices: declaredShape(`${label}${key}`, plane) ?? vertices,
          color,
          label_offset: null,
          ...asinhSpace(plane.x, plane.y),
        };
        addGate(g);
        byState[key] = g.gate_id;
      }
    }
    gatesByPlane.push({ plane, gates: byState });
  }

  const root = newRootPopulation();
  const populations: PopulationMap = { [root.population_id]: root };
  const populationMetadata: Record<string, Record<string, string>> = {};
  // The QC populations as a tree: a named parent, else the previous population (a chain).
  const byName = new Map<string, Population>();
  const isRootName = (n: string) => /^(all events|root)$/i.test(n.trim());
  let parent = root;
  qcGateIds.forEach((ids, i) => {
    const entry = qcEntries[i];
    let attach = parent;
    if (entry.parent) {
      const named = isRootName(entry.parent) ? root : byName.get(entry.parent);
      if (named) attach = named;
      else qcPreview.skipped.push(`${entry.name}: its parent "${entry.parent}" is not declared above it, so it goes under ${parent.name}.`);
    }
    const excluded = new Set(entry.excluded ?? []);
    const pop = newPopulation(entry.name, ids.map((id) => newGateRef(id, !excluded.has(gates[id]?.name ?? "") && !excluded.has(options.existingGates?.find((g) => g.gate_id === id)?.name ?? ""))), attach.population_id, "and");
    populations[pop.population_id] = pop;
    attach.children.push(pop.population_id);
    byName.set(entry.name, pop);
    parent = pop;
  });
  if (scheme.samplesUnder) {
    const named = isRootName(scheme.samplesUnder) ? root : byName.get(scheme.samplesUnder);
    if (named) parent = named;
    else qcPreview.skipped.push(`"# samples under: ${scheme.samplesUnder}" names no declared population, so the samples go under ${parent.name}.`);
  }
  for (const sample of scheme.samples) {
    const refs = gatesByPlane.map(({ plane, gates: byState }) => {
      const id = byState[stateOf(sample, plane)];
      if (!id) throw new Error(`No gate for sample ${sample.name} on plane ${plane.x} x ${plane.y}.`);
      return newGateRef(id, true);
    });
    const pop = newPopulation(sample.name, refs, parent.population_id, "and");
    populations[pop.population_id] = pop;
    parent.children.push(pop.population_id);
    const meta: Record<string, string> = { ...sample.metadata };
    if (sample.fileName) meta.file_name = sample.fileName;
    populationMetadata[pop.population_id] = meta;
  }
  const metadataColumns = [...scheme.metadataColumns];
  if (scheme.samples.some((s) => s.fileName) && !metadataColumns.includes("file_name")) metadataColumns.push("file_name");

  // A declaration counts as used when a barcode gate took its shape, when the QC chain names it,
  // or when a gate of that name exists in the built strategy (a reused workspace gate).
  for (const pop of effective.chain) for (const g of pop.gates) usedDeclarations.add(g.name);
  for (const id of gate_order) usedDeclarations.add(gates[id].name);
  // A gate the workspace already had is reused by name and channels instead of being created,
  // so its declaration was never read for a shape -- and is not unused: the second scheme of a
  // run reuses all twelve barcode gates, and reporting their lines as ignored told the user to
  // rename twelve lines that were doing exactly what they should.
  const existing = new Map((options.existingGates ?? []).map((g) => [g.gate_id, g.name]));
  for (const id of reusedGateIds) {
    const name = existing.get(id);
    if (name) usedDeclarations.add(name);
  }
  const unusedDeclarations = scheme.gateDeclarations
    .filter((d) => !usedDeclarations.has(d.name))
    .map((d) => d.name);

  return {
    gates,
    gate_order,
    populations,
    root_population_id: root.population_id,
    populationMetadata,
    metadataColumns,
    gatesByPlane,
    nGates: gate_order.length,
    nPopulations: scheme.samples.length,
    reusedGateIds,
    unusedDeclarations,
    qc: qcPreview,
    ...(qcFit && (qcFit.fitted.length || qcFit.kept.length) ? { qcFit } : {}),
  };
}

/**
 * A QC gate on this sample: resolved channels, the sample's cofactor, a full Time span, and the
 * y thresholds fitted to the sample when `yFit` gives them (raw values).
 */
function qcGateFor(
  g: QcGateTemplate,
  x: string,
  y: string,
  cofactor: number,
  ranges: Record<string, [number, number]> | undefined,
  yFit?: { lo: number; hi: number },
): PolyRectGate {
  // A rectangle's coordinates written at another cofactor are rescaled to this sample's: the
  // same raw values, as every file before 2026-09 was read. "Save hierarchy CSV" therefore never
  // writes a rectangle at a cofactor other than the file's own; it writes that one in raw values,
  // which bring it back holding the same events (exportHierarchyCsv).
  // A polygon is kept at the cofactor it was written at instead, its transform naming that
  // cofactor: its edges are straight in that arcsinh, and rescaling each vertex to another bent
  // every slanted edge, so events beside it changed sides.
  const keepsWritten = g.gate_type === "polygon";
  const rescale = (axis: "x" | "y"): ((v: number) => number) => {
    const written = g.cofactors?.[axis];
    if (keepsWritten || g.space !== "display" || (g.transforms?.[axis] ?? "asinh") !== "asinh" || written === undefined || written === cofactor) return (v) => v;
    return (v) => Math.asinh((Math.sinh(v) * written) / cofactor);
  };
  const rx = rescale("x");
  const ry = rescale("y");
  let vertices: Vertex[] = g.vertices.map(([vx, vy]) => [rx(vx), ry(vy)]);
  // A full axis ("x full", "y full") spans the sample's range of its channel, measured raw and
  // brought into the axis's units. Without a measured range it spans every value: the vertices it
  // was written with are a placeholder (0..1), and stretching them held almost nothing.
  const full = (k: 0 | 1, channel: string): void => {
    const axis = k === 0 ? "x" : "y";
    const vs = vertices.map((v) => v[k]);
    const vMin = Math.min(...vs);
    const vMax = Math.max(...vs);
    const range = ranges?.[channel];
    const inUnits = (v: number): number =>
      g.space === "display" && (g.transforms?.[axis] ?? "asinh") === "asinh" ? Math.asinh(v / cofactor) : v;
    let lo = -UNBOUNDED;
    let hi = UNBOUNDED;
    if (range) {
      const [a, b] = [inUnits(range[0]), inUnits(range[1])];
      // Stretch 2% beyond the data so the first and last events sit inside the box.
      const pad = (b - a) * 0.02;
      [lo, hi] = [a - pad, b + pad];
    }
    vertices = vertices.map((v) => {
      const out: Vertex = [v[0], v[1]];
      out[k] = v[k] <= vMin ? lo : v[k] >= vMax ? hi : v[k];
      return out;
    });
  };
  if (g.xFull) full(0, x);
  if (g.yFull) full(1, y);
  // Fitted y thresholds replace the template's lower and upper y, brought into the axis's units
  // as a full axis's range is. The default's fitted gates are raw, where they are the very values
  // of the events at the edges, so the closed rectangle counts exactly the events qcCentralRange
  // says it holds.
  if (yFit && !g.yFull) {
    const inUnits = (v: number): number =>
      g.space === "display" && (g.transforms?.y ?? "asinh") === "asinh" ? Math.asinh(v / cofactor) : v;
    const ys = vertices.map((v) => v[1]);
    const yMin = Math.min(...ys);
    const yMax = Math.max(...ys);
    vertices = vertices.map(([vx, vy]) => [vx, vy <= yMin ? inUnits(yFit.lo) : vy >= yMax ? inUnits(yFit.hi) : vy]);
  }
  const display = g.space === "display";
  const spec = (kind: "identity" | "asinh", axis: "x" | "y") => (kind === "identity"
    ? { kind: "identity" as const }
    : { kind: "asinh" as const, cofactor: keepsWritten ? g.cofactors?.[axis] ?? cofactor : cofactor });
  return {
    gate_id: crypto.randomUUID(),
    name: g.name,
    gate_type: g.gate_type,
    x_channel: x,
    y_channel: y,
    vertices,
    color: "#999999",
    label_offset: null,
    ...(display
      ? { space: "display" as const, transforms: { [x]: spec(g.transforms?.x ?? "asinh", "x"), [y]: spec(g.transforms?.y ?? "asinh", "y") } }
      : { space: "raw" as const }),
    // A template rectangle without a rule is closed, as it always was (models.ts, RectangleBounds).
    ...(g.gate_type === "rectangle" ? { bounds: g.bounds ?? "closed" } : {}),
  };
}

/**
 * A number as a "# gate:" line writes it: seven significant digits where that is the number
 * itself, and every digit it takes otherwise. A rectangle's bounds must come back exactly, since
 * an event lying on an edge is on the other side of a bound rounded past it.
 */
function exactFmt(v: number): string {
  const short = String(Number(v.toPrecision(7)));
  return Number(short) === v ? short : String(v);
}

/** A rectangle's ranges on a "# gate:" line: "lo..hi" closed, "lo..<hi" half-open. */
function rangeText(lo: number, hi: number, bounds: RectangleBounds): string {
  return `${exactFmt(lo)}${bounds === "half-open" ? "..<" : ".."}${exactFmt(hi)}`;
}

/** The template CSV offered for download, with the plane declarations spelled out. */
export interface BarcodeSchemeExport {
  csv: string;
  nSamples: number;
  /** Plane labels as written in the header, e.g. "195Pt x 194Pt", "103Rh(display) x 89Y". */
  planeLabels: string[];
  /** Barcode channel keys in column order. */
  channels: string[];
  notes: string[];
}

function csvCell(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Write a workspace's debarcoding strategy back out as a scheme table: one row per sample
 * population (a population whose gates are exactly one gate from every barcode plane), one
 * 0/1 column per barcode channel, `name`, `file_name` and any other population metadata.
 *
 * The barcode planes come from the learned template; a display-only plane (one barcode
 * channel drawn against an intercalator channel, two gates) is found here from the gates.
 * Columns are ordered so that automatic pairing reproduces the planes, and the planes are
 * declared in the header regardless. `context` (the sample) resolves the space of gates drawn
 * before the per-gate space field existed, as evaluation resolves it.
 */
export function exportBarcodeScheme(
  gates: Gate[],
  populations: PopulationMap,
  rootPopulationId: string | null,
  learned: LearnedBarcodeTemplate,
  metadata: Record<string, Record<string, string>> = {},
  source = "the current workspace",
  context?: GateSpaceContext,
): BarcodeSchemeExport {
  const cofactor = learned.template.cofactor;
  /** Per gate, the barcode channels it decides and their state. */
  const gateStates = new Map<string, { channel: string; state: "+" | "-" }[]>();
  const planes: { x: string; y: string; xIsBarcode: boolean; yIsBarcode: boolean; gateIds: string[] }[] = [];
  for (const p of learned.planes) {
    planes.push({ x: p.x, y: p.y, xIsBarcode: true, yIsBarcode: true, gateIds: Object.values(p.gateIds) });
    for (const k of BARCODE_STATE_KEYS_LOCAL) {
      gateStates.set(p.gateIds[k], [
        { channel: p.x, state: k[0] as "+" | "-" },
        { channel: p.y, state: k[1] as "+" | "-" },
      ]);
    }
  }
  const barcodeChannels = new Set(planes.flatMap((p) => [p.x, p.y]));
  for (const d of findDisplayPlanes(gates, cofactor, barcodeChannels, context)) {
    gateStates.set(d.negId, [{ channel: d.channel, state: "-" }]);
    gateStates.set(d.posId, [{ channel: d.channel, state: "+" }]);
    planes.push({ x: d.x, y: d.y, xIsBarcode: d.barcodeAxis === 0, yIsBarcode: d.barcodeAxis === 1, gateIds: [d.negId, d.posId] });
  }
  const massOf = (ch: string): number => Number(ch.match(/\d+/)?.[0] ?? 0);
  const label = (ch: string): string => massLabel(ch) ?? ch;
  // Sort planes by their lightest barcode isotope; columns per plane are [y, x] for a barcode
  // plane (second column on x, the drawing convention) and the barcode channel of a display plane.
  const barcodeAxes = (p: (typeof planes)[number]): string[] =>
    [p.yIsBarcode ? p.y : null, p.xIsBarcode ? p.x : null].filter((v): v is string => !!v);
  planes.sort((a, b) => Math.min(...barcodeAxes(a).map(massOf)) - Math.min(...barcodeAxes(b).map(massOf)));
  const channels = planes.flatMap(barcodeAxes);
  const planeLabels = planes.map((p) => `${label(p.x)}${p.xIsBarcode ? "" : "(display)"} x ${label(p.y)}${p.yIsBarcode ? "" : "(display)"}`);
  const gateToPlane = new Map<string, number>();
  planes.forEach((p, i) => p.gateIds.forEach((id) => gateToPlane.set(id, i)));

  const notes: string[] = [];
  const partial: string[] = [];
  const rows: { name: string; file: string; meta: Record<string, string>; states: Record<string, "1" | "0"> }[] = [];
  const rowPopulationIds: string[] = [];
  const order = rootPopulationId ? populationTreeOrder(populations, rootPopulationId).map((r) => r.popId) : Object.keys(populations);
  for (const id of order) {
    const pop = populations[id];
    if (!pop || id === rootPopulationId || !pop.gate_refs.length) continue;
    if (!pop.gate_refs.every((r) => r.include && r.quadrant == null && gateToPlane.has(r.gate_id))) continue;
    const covered = new Set(pop.gate_refs.map((r) => gateToPlane.get(r.gate_id)!));
    if (covered.size !== planes.length || covered.size !== pop.gate_refs.length) {
      partial.push(pop.name);
      continue;
    }
    const states: Record<string, "1" | "0"> = {};
    for (const r of pop.gate_refs) for (const s of gateStates.get(r.gate_id) ?? []) states[s.channel] = s.state === "+" ? "1" : "0";
    const meta = { ...(metadata[id] ?? {}) };
    const file = meta.file_name ?? "";
    delete meta.file_name;
    delete meta.name;
    rows.push({ name: pop.name, file, meta, states });
    rowPopulationIds.push(id);
  }
  if (partial.length) notes.push(`Left out ${partial.length} population(s) that use some but not all planes: ${partial.slice(0, 6).join(", ")}${partial.length > 6 ? ", …" : ""}.`);
  // The file carries the sample rows and the QC chain above them (learned.template.qc, the path
  // from the root to the samples' parent) and nothing else: a population drawn beneath a sample,
  // or beside the chain, is not written, and is named here rather than lost without a word.
  const rowIds = new Set(rowPopulationIds);
  const qcNames = new Set(learned.qcNames);
  const chainIds = new Set<string>();
  for (const rowId of rowIds) {
    let up = populations[rowId]?.parent_id ?? null;
    while (up && up !== rootPopulationId && !chainIds.has(up)) {
      if (populations[up] && qcNames.has(populations[up].name)) chainIds.add(up);
      up = populations[up]?.parent_id ?? null;
    }
  }
  const partialNames = new Set(partial);
  const notCarried = order.filter((id) => {
    const pop = populations[id];
    return pop && id !== rootPopulationId && !rowIds.has(id) && !chainIds.has(id) && !partialNames.has(pop.name);
  }).map((id) => populations[id].name);
  if (notCarried.length) notes.push(`Left out ${notCarried.length} population(s) the scheme cannot carry, as it holds only the sample rows and the QC populations above them: ${notCarried.join(", ")}.`);
  const metaColumns = [...new Set(rows.flatMap((r) => Object.keys(r.meta)))].filter(
    (c) => !RESERVED_EXPORT_COLUMNS.has(c.toLowerCase()) && !channels.some((ch) => label(ch) === c),
  );
  const header = ["name", "file_name", ...metaColumns, ...channels.map(label)];
  // The whole strategy in the file: every QC gate and barcode gate as a "# gate:" line and the
  // QC chain as "# population:" lines, so the table alone reproduces the hierarchy.
  // Seven significant digits: three decimals lost events at a gate's edge on re-import, since
  // 0.001 in arcsinh units is a tenth of a percent of the raw value.
  const fmt = (v: number): string => String(Number(v.toPrecision(7)));
  const gateLine = (g: QcGateTemplate): string => {
    const token = (kind: "identity" | "asinh" | undefined, written: number | undefined): string =>
      kind === "identity" ? "linear" : written !== undefined ? `asinh(${fmt(written)})` : "asinh";
    const tx = token(g.transforms?.x, g.cofactors?.x);
    const ty = token(g.transforms?.y, g.cofactors?.y);
    const scale = g.space === "raw" ? "raw" : tx === ty ? tx : `${tx}, ${ty}`;
    const chans = `${label(g.x)} x ${label(g.y)}`;
    if (g.gate_type === "rectangle") {
      const xs = g.vertices.map((v) => v[0]);
      const ys = g.vertices.map((v) => v[1]);
      const rule = g.bounds ?? "closed";
      const xPart = g.xFull ? "x full" : `x ${rangeText(Math.min(...xs), Math.max(...xs), rule)}`;
      return `# gate: ${g.name} | rectangle | ${chans} | ${scale} | ${xPart} | y ${rangeText(Math.min(...ys), Math.max(...ys), rule)}`;
    }
    return `# gate: ${g.name} | polygon | ${chans} | ${scale} | ${g.vertices.map(([x, y]) => `(${fmt(x)},${fmt(y)})`).join(" ")}`;
  };
  const qcLines = learned.template.qc.flatMap((pop) => pop.gates.map(gateLine));
  const populationLines = learned.template.qc.map((pop) => populationLine(pop));
  const samplesUnderLine = learned.template.qc.length ? [`# samples under: ${(({ name }) => hierarchyNameText(name) ?? name)(learned.template.qc[learned.template.qc.length - 1])}`] : [];
  const gateById = new Map(gates.map((g) => [g.gate_id, g]));
  const barcodeLines = planes.flatMap((p) => p.gateIds.flatMap((id) => {
    const g = gateById.get(id);
    if (!g || (g.gate_type !== "polygon" && g.gate_type !== "rectangle")) return [];
    // In arcsinh units at the template's cofactor whatever space the gate is stored in, and a
    // rectangle as its four corners, since the line is written as a polygon.
    const { x: sx, y: sy } = resolveGateSpace(g, context, cofactor);
    const vertices = gateCorners(g).map(([x, y]) => [toAsinhUnits(sx, x, cofactor), toAsinhUnits(sy, y, cofactor)] as Vertex);
    return [gateLine({ name: g.name, x: g.x_channel, y: g.y_channel, gate_type: "polygon", space: "display", transforms: { x: "asinh", y: "asinh" }, cofactors: { x: cofactor, y: cofactor }, vertices })];
  }));
  const lines = [
    `# GateLab barcode scheme, saved ${new Date().toISOString().slice(0, 10)} from ${source}.`,
    "# Gates are listed so this file reproduces the whole hierarchy; QC populations nest in the order given.",
    ...planeLabels.map((p) => `# plane: ${p}`),
    ...qcLines,
    ...barcodeLines,
    ...populationLines,
    ...samplesUnderLine,
    header.map(csvCell).join(","),
    ...rows.map((r) => [r.name, r.file, ...metaColumns.map((c) => r.meta[c] ?? ""), ...channels.map((ch) => r.states[ch] ?? "")].map(csvCell).join(",")),
    "",
  ];
  return { csv: lines.join("\n"), nSamples: rows.length, planeLabels, channels, notes };
}

const BARCODE_STATE_KEYS_LOCAL: readonly BarcodeStateKey[] = ["--", "+-", "-+", "++"];
const RESERVED_EXPORT_COLUMNS = new Set(["name", "file_name", "sample_id", "barcode"]);

/** "# population: Name < Parent = A, not B": the parent is written whenever the entry names one. */
function populationLine(pop: QcPopulationTemplate): string {
  const excluded = new Set(pop.excluded ?? []);
  const gates = pop.gates.map((g) => (excluded.has(g.name) ? `not ${g.name}` : g.name)).join(", ");
  // Quoted where a bare name would not read back (hierarchyNameText). A name holding a line break
  // is written as before: this writer has no refusal path.
  const nameText = (name: string) => hierarchyNameText(name) ?? name;
  return `# population: ${nameText(pop.name)}${pop.parent ? ` < ${nameText(pop.parent)}` : ""} = ${gates}`;
}

/**
 * Why a gate name would not read back as itself from the "# gate:" and "# population:" lines,
 * which have no quoting, or null when it reads back. Matches parseGateDeclaration and
 * parsePopulationDeclaration.
 */
function unreadableGateName(name: string): string | null {
  if (name.includes("|")) return 'a gate name holding "|" is read as two fields of a "# gate:" line';
  if (/[,;&]|\s+and\s+/i.test(name)) return 'a gate name holding ",", ";", "&" or " and " is read as two gates on a "# population:" line';
  if (/^\s*(?:not\s|!)/i.test(name)) return 'a gate name starting with "not " or "!" is read as an excluded gate on a "# population:" line';
  return null;
}

export interface HierarchyCsvExport {
  csv: string;
  nGates: number;
  nPopulations: number;
  /** Gates and references the grammar cannot carry (quadrants, ellipses, non-arcsinh display spaces). */
  notes: string[];
  /** The gates left out, each with its note. */
  gateRefusals: GateRefusal[];
}

export interface HierarchyCsvOptions {
  /** The sample the gates are read on: resolves a gate drawn before the per-gate space field existed. */
  context?: GateSpaceContext;
  /** The arcsinh cofactor assumed for a display gate that records none, when there is no context. */
  cofactor?: number;
}

/**
 * Any workspace's gates and populations as the same CSV grammar, with no sample table: every
 * polygon and rectangle as a "# gate:" line (raw gates in raw units; display gates in their
 * arcsinh or linear units, the cofactor named) and every population as a "# population:" line
 * naming its parent. A gate's space is resolved as evaluation resolves it, through the sample
 * for a gate drawn before the per-gate field existed. What the grammar cannot carry, a quadrant
 * or ellipse gate or a polygon on a display transform it cannot name, is left out and listed in
 * the notes and in the file's header; a rectangle on such a transform is written in raw units,
 * which is exact. A population referring to such a gate is left out with everything beneath it,
 * since its line without the reference would hold other events.
 */
export function exportHierarchyCsv(
  gates: Gate[],
  populations: PopulationMap,
  rootPopulationId: string | null,
  source = "the current workspace",
  options: HierarchyCsvOptions = {},
): HierarchyCsvExport {
  const notes: string[] = [];
  const cofactor = options.cofactor ?? DEFAULT_BARCODE_TEMPLATE.cofactor;
  // Seven significant digits: three decimals lost events at a gate's edge on re-import, since
  // 0.001 in arcsinh units is a tenth of a percent of the raw value.
  const fmt = (v: number): string => String(Number(v.toPrecision(7)));
  const label = (ch: string): string => massLabel(ch) ?? ch;
  const gateRefusals: GateRefusal[] = [];
  const refuse = (g: { gate_id: string; name: string }, reason: GateRefusalReason, note: string): { refused: GateRefusal } => {
    notes.push(note);
    const out = gateRefused(g, reason, note);
    gateRefusals.push(out.refused);
    return out;
  };
  /** One gate's "# gate:" line, or why it has none; a note on what the line approximates goes into the notes. */
  const gateLine = (g: Gate): GateResult<string> => {
    switch (g.gate_type) {
      case "polygon":
      case "rectangle":
        break;
      case "quadrant":
      case "ellipse":
        return refuse(g, "kind", `${g.name}: a ${g.gate_type} gate cannot be written as a "# gate:" line.`);
      default: {
        const unknown: { gate_id: string; name: string } = g;
        return refuse(unknown, "kind", `${unknown.name}: a ${unhandledGate(g)} gate cannot be written as a "# gate:" line.`);
      }
    }
    const unreadable = unreadableGateName(g.name);
    if (unreadable) {
      return refuse(g, "form", `"${g.name}": ${unreadable}; rename the gate to write it.`);
    }
    const resolved = resolveGateSpace(g, options.context, cofactor);
    let scale: string;
    let vertices: Vertex[] = g.vertices;
    // A rectangle's rule as written; only an empty closed rectangle in raw values changes it.
    let rule = rectangleRule(g);
    if (resolved.space === "raw") scale = "raw";
    else {
      const token = (spec: ResolvedGateSpace["x"]): string | null =>
        spec.kind === "identity" ? "linear" : spec.kind === "asinh" ? `asinh(${fmt(spec.cofactor)})` : null;
      const tx = token(resolved.x);
      const ty = token(resolved.y);
      // A rectangle at another cofactor would be rescaled to the file's on reading (qcGateFor),
      // which moves an edge between float32 display values: written in raw values instead.
      const otherCofactor = g.gate_type === "rectangle" && [resolved.x, resolved.y].find((spec) =>
        spec.kind === "asinh" && spec.cofactor !== cofactor);
      if (tx && ty && !otherCofactor) scale = tx === ty ? tx : `${tx}, ${ty}`;
      else {
        const unnamed = [resolved.x, resolved.y].find((spec) => spec.kind !== "identity" && spec.kind !== "asinh");
        if (g.gate_type !== "rectangle") {
          return refuse(g, "form", `${g.name}: a polygon on ${transformPhrase(unnamed!)}, which the file cannot name.`);
        }
        // Any monotone transform maps a rectangle to a rectangle, so raw units are exact: each
        // edge is written as the raw value that selects the same events, those lying on the
        // edge included, searched over the values the channel's raw column holds
        // (float32Bounds.ts), which the inverse transform alone does not give.
        const xs = g.vertices.map((v) => v[0]);
        const ys = g.vertices.map((v) => v[1]);
        const precision = (ch: string): RawPrecision => options.context?.rawPrecision?.(ch) ?? "float64";
        const [px, py] = [precision(g.x_channel), precision(g.y_channel)];
        let rx = exactRawRange(transformFromSpec(resolved.x), Math.min(...xs), Math.max(...xs), rule, px);
        let ry = exactRawRange(transformFromSpec(resolved.y), Math.min(...ys), Math.max(...ys), rule, py);
        scale = "raw";
        notes.push(unnamed
          ? `${g.name}: drawn on ${transformPhrase(unnamed)}, which the file cannot name; written in raw units, which is exact for a rectangle.`
          : `${g.name}: drawn at arcsinh cofactor ${fmt((otherCofactor as { cofactor: number }).cofactor)}, not this file's ${fmt(cofactor)}; written in raw units, which is exact for a rectangle.`);
        // A closed range lying between the display values of two neighbouring raw values holds
        // none of the values its column can hold, and comes back from exactRawRange with its
        // ends crossed. No closed range of raw values holds nothing where every double is a
        // possible value (a float64 column), and "hi..lo" reads as "lo..hi", which holds both
        // neighbours; so the rectangle, which holds no event under either rule, is written
        // half-open, "lo..<lo" on that axis, and its other axis as the half-open range holding
        // the same raw values as its closed one.
        if (rule === "closed" && (rx[0] > rx[1] || ry[0] > ry[1])) {
          const open = ([lo, hi]: [number, number], p: RawPrecision): [number, number] =>
            lo > hi ? [lo, lo] : [lo, nextRawValue(hi, p)];
          [rx, ry] = [open(rx, px), open(ry, py)];
          rule = "half-open";
          notes.push(`${g.name}: a closed rectangle holding no value its channel can hold; written half-open, "lo..<lo", which holds the same: nothing.`);
        }
        vertices = [[rx[0], ry[0]], [rx[1], ry[0]], [rx[1], ry[1]], [rx[0], ry[1]]];
      }
    }
    const chans = `${label(g.x_channel)} x ${label(g.y_channel)}`;
    if (g.gate_type === "rectangle") {
      const xs = vertices.map((v) => v[0]);
      const ys = vertices.map((v) => v[1]);
      return gateWritten(`# gate: ${g.name} | rectangle | ${chans} | ${scale} | x ${rangeText(Math.min(...xs), Math.max(...xs), rule)} | y ${rangeText(Math.min(...ys), Math.max(...ys), rule)}`);
    }
    // Every digit a vertex needs: one rounded to seven digits moves an edge past events lying on it.
    return gateWritten(`# gate: ${g.name} | polygon | ${chans} | ${scale} | ${vertices.map(([x, y]) => `(${exactFmt(x)},${exactFmt(y)})`).join(" ")}`);
  };
  const written = new Map<string, string>();
  for (const g of gates) {
    const line = gateLine(g);
    if ("written" in line) written.set(g.gate_id, line.written);
  }
  const gateById = new Map(gates.map((g) => [g.gate_id, g]));
  const order = rootPopulationId ? populationTreeOrder(populations, rootPopulationId).map((r) => r.popId) : Object.keys(populations);
  const populationLines: string[] = [];
  let nPopulations = 0;
  /**
   * A population left out, and each beneath it: by id, the name of the population left out. A
   * line beneath it would name a parent the file does not declare, and the reader puts such a
   * line under the population before it in the file, another branch (buildBarcodeGating).
   */
  const leftOut = new Map<string, string>();
  for (const id of order) {
    const pop = populations[id];
    if (!pop || id === rootPopulationId) continue;
    const parentName = pop.parent_id ? populations[pop.parent_id]?.name ?? "All Events" : "All Events";
    const above = pop.parent_id ? leftOut.get(pop.parent_id) : undefined;
    if (above !== undefined) {
      leftOut.set(id, above);
      notes.push(`${pop.name}: it is beneath ${above}, which was left out, so the population is left out.`);
      continue;
    }
    // A "# population:" line has one operator: the gates it lists are all required. A population
    // combining gates with OR -- a complemented intersection, NOT (A AND B), is held as "not A OR
    // not B" -- read back as the AND of them, with no word on either side. It is left out.
    if (pop.gate_logic === "or" && pop.gate_refs.length > 1) {
      leftOut.set(id, pop.name);
      notes.push(`${pop.name}: it combines its gates with OR, which a "# population:" line cannot carry (it requires every gate it lists), so the population is left out.`);
      continue;
    }
    // A reference the file cannot carry (a quadrant, a gate not written) cannot be dropped from
    // the line either: the AND of the rest holds other events. The population is left out.
    const refs: string[] = [];
    const unwritten: string[] = [];
    for (const r of pop.gate_refs) {
      const g = gateById.get(r.gate_id);
      if (!g || !written.has(r.gate_id) || r.quadrant != null) {
        unwritten.push(g ? (r.quadrant != null ? `${g.name} Q${r.quadrant}` : g.name) : r.gate_id);
        continue;
      }
      refs.push(r.include ? g.name : `not ${g.name}`);
    }
    if (unwritten.length) {
      leftOut.set(id, pop.name);
      notes.push(`${pop.name}: its reference to ${unwritten.join(", ")} cannot be written, and the line without it would hold other events, so the population is left out.`);
      continue;
    }
    if (!refs.length) {
      leftOut.set(id, pop.name);
      notes.push(`${pop.name}: has no gates, so the population is left out.`);
      continue;
    }
    // A name is quoted where it would not read back bare (hierarchyNameText); one holding a line
    // break cannot be written on a line, and the population is left out, with everything beneath.
    const nameText = hierarchyNameText(pop.name);
    if (nameText === null) {
      leftOut.set(id, JSON.stringify(pop.name));
      notes.push(`${JSON.stringify(pop.name)}: a population name holding a line break cannot be written on a "# population:" line, so the population is left out; rename it to write it.`);
      continue;
    }
    // A parent holding a line break was left out above, and this population with it.
    const parentText = hierarchyNameText(parentName) ?? parentName;
    populationLines.push(`# population: ${nameText} < ${parentText} = ${refs.join(", ")}`);
    nPopulations += 1;
  }
  const lines = [
    `# GateLab hierarchy, saved ${new Date().toISOString().slice(0, 10)} from ${source}.`,
    "# Gates first, then populations naming their parent; import this file to rebuild the hierarchy.",
    // A note names what it leaves out, and a name may hold a line break, which would end the
    // comment and start a line the reader takes for data.
    ...notes.map((n) => `# not written: ${n.replace(/\r/g, "\\r").replace(/\n/g, "\\n")}`),
    ...written.values(),
    ...populationLines,
    "",
  ];
  return { csv: lines.join("\n"), nGates: written.size, nPopulations, notes, gateRefusals };
}

export function barcodeSchemeTemplateCsv(): string {
  return [
    "# GateLab barcode scheme. One row per sample; one column per barcode channel with 1 or 0.",
    "# Optional: declare which channels are drawn together. Without these lines, channels are",
    "# paired in column order and an odd channel is drawn against the DNA channel.",
    "# plane: 195Pt x 194Pt",
    "# plane: 115In x 113In",
    "# plane: 103Rh(display) x 89Y",
    "# Optional: the QC populations above the samples, nested in this order, each listing its gates.",
    "# A population may name its parent (\"# population: B cells < Live = CD19+, not CD3+\"), and a file",
    "# of gate and population lines alone, with no sample table, imports as a plain hierarchy.",
    "# A gate named here takes its shape from the template unless the file defines it with a",
    "# \"# gate:\" line, as \"Save hierarchy CSV\" writes them, for example:",
    "# gate: CenterGate | rectangle | Time x Center | raw | x full | y 321.283..615.828",
    "# population: Cells = AmplitudeGate, CenterGate, OffsetGate, ResidualGate, WidthGate, SingletsGate, DNA+Bead-Gate",
    "# population: Live = Live",
    "name,file_name,condition,89Y,113In,115In,194Pt,195Pt",
    "01,sample_01.fcs,DMSO,1,1,0,0,0",
    "02,sample_02.fcs,DMSO,1,0,1,0,0",
    "03,sample_03.fcs,Spike,0,1,0,1,0",
    "",
  ].join("\n");
}
