// Seeded round trips of the FCS TEXT segment: what writeFcs writes, parseFcs reads back.
//
// Every keyword with a value comes back under its name, upper-cased as the reader stores names,
// with its value unchanged; a keyword with an empty value is left out by the writer (FCS 3 forbids
// one) and takes no neighbour with it (FCS-3); channel names, descriptions and every event value
// come back as written. Values carry the delimiter candidates, doubled delimiters, non-ASCII text,
// long text and integers wider than a double holds exactly.
import { describe, expect, it } from "vitest";
import { parseFcs } from "../engine/fcs";
import { writeFcs, type FcsExportChannel } from "../engine/fcsExport";
import { ALNUM, AWKWARD, forSeeds, type Gen } from "./seeded";

const toAB = (u8: Uint8Array): ArrayBuffer => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;

/** Every character writeFcs may choose as a delimiter (fcsExport.ts, DELIM_CANDIDATES and DELIM_FALLBACKS). */
const ALL_DELIMITERS = [
  ..."|\f/\\\r\t\n",
  ..."~!#%&;:@_`'\"<>=",
  ...Array.from({ length: 31 }, (_, i) => String.fromCharCode(i + 1)),
];

/** Keyword names the reader or writer treats as structure, compensation or channel description. */
const RESERVED = /^(\$P\d|\$(BEGIN|END)(ANALYSIS|STEXT|DATA)$|\$(BYTEORD|DATATYPE|MODE|NEXTDATA|PAR|TOT)$|\$?SPILL|\$COMP$|SPILLOVER$)/;

function keyName(g: Gen, taken: Set<string>): string {
  for (;;) {
    const body = g.string([...ALNUM, " ", "_", "-", "#", "@", ".", ":"], 1, 12).trim();
    const name = (g.bool(0.3) ? "$" : "") + "K" + body;
    const upper = name.toUpperCase();
    if (!RESERVED.test(upper) && !taken.has(upper)) {
      taken.add(upper);
      return name;
    }
  }
}

function value(g: Gen): string {
  switch (g.int(0, 8)) {
    case 0: return "";
    case 1: return g.string(ALNUM, 1, 20);
    case 2: return g.string([...ALNUM, ...AWKWARD], 1, 40);
    case 3: return g.string(ALNUM, 1, 6) + g.pick(["||", "//", "\\\\", "\f\f", "\r\r"]) + g.string(ALNUM, 1, 6);
    case 4: return g.string([...ALNUM, " ", "é", "γ", "日", "\u{1F9EA}"], 2000, 20000);
    case 5: return g.pick(["18446744073709551615", "9007199254740993", "-9223372036854775808", "340282366920938463463374607431768211455"]);
    case 6: return g.pick([" ", "  "]) + g.string(ALNUM, 1, 8) + g.pick([" ", "  "]);
    case 7: return g.string(["日", "本", "γ", "ż", "µ", "\u{1F9EA}"], 1, 12);
    default: return `{"a":"${g.string(["|", "/", "\\", ",", "x"], 1, 12)}"}`;
  }
}

function channels(g: Gen, n: number): FcsExportChannel[] {
  const out: FcsExportChannel[] = [];
  const names = new Set<string>();
  for (let i = 0; i < n; i++) {
    let name: string;
    do name = `${g.pick(["FL", "FSC", "SSC", "CD", "Ch"])}${i + 1}${g.pick(["-A", "-H", " γ", "|x", "/y", ""])}`;
    while (names.has(name));
    names.add(name);
    out.push({ name, desc: g.bool(0.7) ? g.string([...ALNUM, " ", "-", "+", "γ", "/", "|"], 1, 16).trim() || "CD4_positive" : "" });
  }
  return out;
}

function columnsFor(g: Gen, nCh: number, nEvents: number): Float32Array[] {
  return Array.from({ length: nCh }, () => Float32Array.from({ length: nEvents }, () => Math.fround((g.next() - 0.1) * 262144)));
}

function roundTrip(kw: [string, string][], chans: FcsExportChannel[], cols: Float32Array[]) {
  const bytes = writeFcs(cols, chans, { keywords: kw });
  return parseFcs(toAB(bytes));
}

function expectKeywordsBack(kw: [string, string][], read: Record<string, string>, label: string): void {
  for (const [k, v] of kw) {
    const name = k.trim().toUpperCase();
    if (v === "") expect(read[name], `${label}: ${JSON.stringify(k)} had an empty value and is left out`).toBeUndefined();
    else expect(read[name], `${label}: keyword ${JSON.stringify(k)}`).toBe(v);
  }
}

describe("FCS TEXT round trip (writeFcs to parseFcs), seeded", () => {
  it("every keyword, channel name, description and value comes back as written", () => {
    forSeeds(150, (g, label) => {
      const taken = new Set<string>();
      const kw: [string, string][] = Array.from({ length: g.int(0, 14) }, () => [keyName(g, taken), value(g)]);
      const nCh = g.int(1, 5);
      const chans = channels(g, nCh);
      const cols = columnsFor(g, nCh, g.int(0, 40));
      const re = roundTrip(kw, chans, cols);
      expectKeywordsBack(kw, re.keywords, label);
      expect(re.channels.map((c) => c.name), `${label}: channel names`).toEqual(chans.map((c) => c.name));
      re.channels.forEach((c, i) => {
        if (chans[i].desc) expect(c.marker, `${label}: $P${i + 1}S`).toBe(chans[i].desc);
      });
      expect(re.nEvents, `${label}: events`).toBe(cols[0].length);
      cols.forEach((col, c) => expect(Array.from(re.columns[c]), `${label}: column ${c + 1}`).toEqual(Array.from(col)));
    });
  });

  it("an empty value takes no neighbour with it, wherever it falls (FCS-3)", () => {
    forSeeds(60, (g, label) => {
      const taken = new Set<string>();
      const kw: [string, string][] = Array.from({ length: g.int(3, 10) }, () => [keyName(g, taken), g.string(ALNUM, 1, 8)]);
      for (let i = 0; i < kw.length; i++) if (g.bool(0.4)) kw[i][1] = "";
      kw.push(["$TIMESTEP", "0.01"]);
      const re = roundTrip(kw, channels(g, 2), columnsFor(g, 2, 3));
      expectKeywordsBack(kw, re.keywords, label);
    });
  });

  it("keywords with a value holding every delimiter candidate come back while no keyword begins or ends with one", () => {
    // Every candidate and fallback used, so the writer doubles "|" wherever it occurs.
    const everything = ALL_DELIMITERS.join("");
    forSeeds(40, (g, label) => {
      const taken = new Set<string>();
      const kw: [string, string][] = [["KBLOB", `x${everything}x`]];
      for (let i = 0; i < g.int(1, 8); i++) kw.push([keyName(g, taken), `v${g.string([...ALNUM, "|", "||"], 0, 10)}v`]);
      const re = roundTrip(kw, channels(g, 2), columnsFor(g, 2, 2));
      expectKeywordsBack(kw, re.keywords, label);
    });
  });

  it("FCS TEXT: once every delimiter candidate is in use, a keyword whose value begins with the delimiter comes back", () => {
    // Until 2026-12 the writer fell back to doubling "|" when every candidate occurred somewhere
    // in the TEXT. A value that then began with "|" was written as the separator followed by
    // "||", three delimiters in a row, which the reader takes as an escaped "|" followed by the
    // separator: the "|" joined the keyword's name. The writer now doubles the first candidate
    // that no keyword or value begins with (codecs/fcsText.ts, chooseTextDelimiter).
    const everything = ALL_DELIMITERS.join("");
    const kw: [string, string][] = [["KBLOB", `x${everything}x`], ["KPIPE", "|D1"], ["KNEXT", "D2"]];
    const re = roundTrip(kw, [{ name: "FL1-A", desc: "" }], [Float32Array.of(1, 2)]);
    expect(re.keywords["KPIPE"]).toBe("|D1");
    expect(re.keywords["KNEXT"]).toBe("D2");
  });

  it("FCS TEXT: values beginning with delimiter candidates, every candidate in use, come back, seeded", () => {
    const everything = ALL_DELIMITERS.join("");
    forSeeds(40, (g, label) => {
      const taken = new Set<string>();
      const kw: [string, string][] = [["KBLOB", `x${everything}x`]];
      for (let i = 0; i < g.int(1, 12); i++) kw.push([keyName(g, taken), g.pick(ALL_DELIMITERS) + g.string([...ALNUM, ...ALL_DELIMITERS], 0, 8) + "v"]);
      const re = roundTrip(kw, channels(g, 2), columnsFor(g, 2, 2));
      expectKeywordsBack(kw, re.keywords, label);
    });
  });

  it("FCS TEXT: when every delimiter FCS allows begins some keyword or value, the export is refused, naming the keywords", () => {
    const everything = ALL_DELIMITERS.join("");
    const kw: [string, string][] = [["KBLOB", `x${everything}x`], ...ALL_DELIMITERS.map((d, i): [string, string] => [`K${i}`, `${d}v`])];
    expect(() => roundTrip(kw, [{ name: "FL1-A", desc: "" }], [Float32Array.of(1)])).toThrow(/cannot be written: every delimiter FCS allows .* begins a keyword or a value \(K0, K1,/);
  });
});
