// Seeded integer DATA of every byte-aligned width, in both byte orders, with the bits above $PnR
// set as a flag word would set them. FCS 3.1 §3.2.20 asks a reader to mask those bits; the value
// read is the one in the bits $PnR uses (fcs.ts, the modulus beside the integer read).
//
// The file is written here byte by byte, since GateLab's writer writes only float data.
import { describe, expect, it } from "vitest";
import { parseFcs } from "../engine/fcs";
import { getGateMask } from "../engine/gates";
import { newGate, type Gate } from "../engine/models";
import { Sample } from "../engine/sample";
import { forSeeds, type Gen } from "./seeded";

interface IntParam {
  bits: number;
  range: number;
  /** $PnR as written, where `range` cannot state it exactly. */
  rangeText?: string;
  /** The stored word, unused bits included. */
  words: bigint[];
  /** What a reader should return for each event. */
  expected: number[];
}

function intFcs(params: IntParam[], littleEndian: boolean): ArrayBuffer {
  const nEvents = params[0].words.length;
  const rowBytes = params.reduce((s, p) => s + p.bits / 8, 0);
  const dataBytes = nEvents * rowBytes;
  const text = (begin: number, end: number) => {
    const kw: [string, string][] = [
      ["$BEGINANALYSIS", "0"], ["$ENDANALYSIS", "0"], ["$BEGINSTEXT", "0"], ["$ENDSTEXT", "0"],
      ["$BEGINDATA", String(begin)], ["$ENDDATA", String(end)],
      ["$BYTEORD", littleEndian ? "1,2,3,4" : "4,3,2,1"], ["$DATATYPE", "I"], ["$MODE", "L"], ["$NEXTDATA", "0"],
      ["$PAR", String(params.length)], ["$TOT", String(nEvents)],
    ];
    params.forEach((p, i) => kw.push([`$P${i + 1}N`, `P${i + 1}`], [`$P${i + 1}B`, String(p.bits)], [`$P${i + 1}E`, "0,0"], [`$P${i + 1}R`, p.rangeText ?? String(p.range)]));
    return "/" + kw.map(([k, v]) => `${k}/${v}/`).join("");
  };
  let begin = 0;
  let body = "";
  for (let i = 0; i < 6; i++) {
    body = text(begin, begin + dataBytes - 1);
    const next = 58 + body.length;
    if (next === begin) break;
    begin = next;
  }
  const field = (n: number) => String(n).padStart(8, " ");
  const header = "FCS3.1    " + field(58) + field(58 + body.length - 1) + field(begin) + field(begin + dataBytes - 1) + field(0) + field(0);
  const out = new Uint8Array(begin + dataBytes);
  for (let i = 0; i < header.length; i++) out[i] = header.charCodeAt(i);
  for (let i = 0; i < body.length; i++) out[58 + i] = body.charCodeAt(i);
  let off = begin;
  for (let e = 0; e < nEvents; e++) {
    for (const p of params) {
      const width = p.bits / 8;
      let w = p.words[e];
      const bytes: number[] = [];
      for (let k = 0; k < width; k++) {
        bytes.push(Number(w & 0xffn));
        w >>= 8n;
      }
      if (!littleEndian) bytes.reverse();
      out.set(bytes, off);
      off += width;
    }
  }
  return out.buffer;
}

/** A parameter of `bits` width whose $PnR uses `used` bits, with flags in the bits above. */
function param(g: Gen, bits: number, used: number, nEvents: number, flags: boolean): IntParam {
  const range = g.bool(0.5) ? 2 ** used : 2 ** (used - 1) + g.int(1, 2 ** (used - 1) - 1);
  const words: bigint[] = [];
  const expected: number[] = [];
  for (let e = 0; e < nEvents; e++) {
    const v = Math.floor(g.next() * range);
    let word = BigInt(v);
    if (flags && used < bits) {
      // Any pattern in the unused bits, the top bit included.
      for (let b = used; b < bits; b++) if (g.bool(0.5) || b === bits - 1) word |= 1n << BigInt(b);
    }
    words.push(word);
    expected.push(v);
  }
  return { bits, range, words, expected };
}

function check(params: IntParam[], littleEndian: boolean, label: string): void {
  const fcs = parseFcs(intFcs(params, littleEndian));
  params.forEach((p, c) => {
    expect(Array.from(fcs.columns[c]), `${label}: $P${c + 1}B=${p.bits} $P${c + 1}R=${p.range} ${littleEndian ? "little" : "big"}-endian`).toEqual(p.expected);
  });
}

describe("FCS integer DATA with flag bits above $PnR, seeded", () => {
  it("widths of 8 to 48 bits read the value $PnR covers, in both byte orders", () => {
    forSeeds(80, (g, label) => {
      const n = g.int(1, 30);
      const params = Array.from({ length: g.int(1, 4) }, () => {
        const bits = g.pick([8, 16, 24, 32, 40, 48]);
        return param(g, bits, g.int(2, Math.min(bits - 1, 30)), n, true);
      });
      check(params, g.bool(), label);
    });
  });

  it("widths of 56 and 64 bits with no flag bits read exactly", () => {
    forSeeds(40, (g, label) => {
      const n = g.int(1, 20);
      check([param(g, g.pick([56, 64]), g.int(2, 30), n, false)], g.bool(), label);
    });
  });

  it("E09: a 56- or 64-bit integer with flag bits set above $PnR reads the value $PnR covers", () => {
    // Until 2026-12 fcs.ts accumulated the whole word in a Number and took the modulus afterwards.
    // Above 2^53 the low bits were gone before the modulus, so $P1R=1024 with the top bit set read
    // 0 for any value. The word is now masked in two exact parts (readWideInteger).
    forSeeds(40, (g, label) => {
      const n = g.int(1, 20);
      check([param(g, g.pick([56, 64]), g.int(2, 30), n, true)], g.bool(), label);
    });
  });

  it("E09, smallest case: $P1B=64 $P1R=1024 storing 17 with the top bit set reads 17", () => {
    const p: IntParam = { bits: 64, range: 1024, words: [17n | (1n << 63n)], expected: [17] };
    check([p], true, "minimal");
  });

  it("a 64-bit value $PnR covers that a double cannot hold exactly refuses the file, naming the channel and the event", () => {
    // $P1R = 2^64: every bit is used. 2^53 + 1 has no exact double.
    const p: IntParam = { bits: 64, range: 0, rangeText: "18446744073709551616", words: [(1n << 53n) + 1n], expected: [] };
    expect(() => parseFcs(intFcs([p], true))).toThrow(/\$P1N=P1 \(\$P1B=64\) holds the integer 9007199254740993 at event 1,/);
    // 2^53 and 2^60 are held exactly by a double, and read.
    check([{ ...p, words: [1n << 53n, 1n << 60n], expected: [2 ** 53, 2 ** 60] }], false, "exact above 2^53");
  });

  it("a $PnR above 2^53 masks at the bits its digits need, not at a rounded log2", () => {
    // $P1R = 2^60 + 1 needs 61 bits, but as a double it is 2^60, whose log2 is 60: masked at 60
    // bits, a stored 2^60 with the flag bit 63 set read 0.
    const p: IntParam = { bits: 64, range: 0, rangeText: "1152921504606846977", words: [(1n << 60n) | (1n << 63n)], expected: [2 ** 60] };
    check([p], true, "range 2^60 + 1");
  });

  it("E09, drawn and counted: a rectangle around 64-bit values 10 to 20 holds the events stored there with flag bits set", () => {
    // P1 stores 5, 12, 17, 30 with the top bit set on every word; P2 is 8-bit 1 to 4. Before the
    // fix every P1 value read 0, and the gate held none of them.
    const top = 1n << 63n;
    const p1: IntParam = { bits: 64, range: 1024, words: [5n, 12n, 17n, 30n].map((v) => v | top), expected: [5, 12, 17, 30] };
    const p2: IntParam = { bits: 8, range: 256, words: [1n, 2n, 3n, 4n], expected: [1, 2, 3, 4] };
    for (const little of [true, false]) {
      const sample = new Sample(parseFcs(intFcs([p1, p2], little)));
      const gate: Gate = { ...newGate("P1 10 to 20", "rectangle", "P1", "P2", [[10, 0], [20, 0], [20, 10], [10, 10]]), space: "raw" };
      const mask = getGateMask(gate, sample.gateAssayData().forGate(gate));
      expect(Array.from(mask), little ? "little-endian" : "big-endian").toEqual([0, 1, 1, 0]);
    }
  });
});
