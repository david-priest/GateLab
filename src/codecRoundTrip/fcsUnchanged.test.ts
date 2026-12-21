// Well-formed FCS files read, and exports write, exactly as they did before the FCS TEXT codec
// (codecs/fcsText.ts) and the wide-integer read: digests of what parseFcs reads and of the bytes
// writeFcs and exportPopulationFcs write, over seeded inputs that do not meet the fixed defects,
// recorded on the base tree (test/codec-roundtrip at ace8bd1b, master ebdfaad5 plus the round-trip
// tests) by running this file there with GATELAB_PRINT_DIGESTS=<a file to write them to>.
//
// What changed on purpose, and so is left out of the inputs: a source whose only matrix is under
// bare SPILLOVER (E07), integer words wider than 48 bits with bits set above $PnR (E09), and a
// TEXT using every delimiter candidate in which a keyword or value begins with "|".
//
// The 21 display exports were recorded again on integrate/2026-12-20, after #1064, which writes each
// channel's transform into the display export's keywords on purpose; every other digest is the base
// tree's.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseFcs, type FcsFile } from "../engine/fcs";
import { exportPopulationFcs, writeFcs } from "../engine/fcsExport";
import { Sample } from "../engine/sample";
import { ALNUM, AWKWARD, gen, type Gen } from "./seeded";

const toAB = (u8: Uint8Array): ArrayBuffer => u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
const sha = (parts: readonly (string | Uint8Array)[]): string => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest("hex").slice(0, 16);
};

/** What a reader made of a file: keywords, channels, every value, the matrix. */
function readDigest(f: FcsFile): string {
  return sha([
    JSON.stringify(Object.entries(f.keywords).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))),
    JSON.stringify(f.channels),
    JSON.stringify(f.spillover),
    ...f.columns.map((c) => new Uint8Array(Float64Array.from(c).buffer)),
  ]);
}

const SPELLINGS = ["$SPILLOVER", "$SPILL", "SPILL", "$COMP", "none"] as const;

function keywordsFor(g: Gen): [string, string][] {
  const kw: [string, string][] = [];
  for (let i = 0; i < g.int(0, 10); i++) {
    const name = `K${i}${g.string(ALNUM, 0, 6)}`;
    // Awkward values, but none beginning with "|" (the one changed case, with every candidate used).
    const v = g.string([...ALNUM, ...AWKWARD], 0, 30);
    kw.push([name, v.startsWith("|") ? `x${v}` : v]);
  }
  if (g.bool(0.2)) kw.push(["KBLOB", `x${["|", "\f", "/", "\\", "\r", "\t", "\n", ..."~!#%&;:@_`'\"<>="].join("")}x`]);
  return kw;
}

/** An FCS file written by writeFcs: float data, keywords, maybe a spillover matrix under a spelling read before and after. */
function written(g: Gen): Uint8Array {
  const nFluor = g.int(1, 3);
  const fluor = Array.from({ length: nFluor }, (_, i) => `FL${i + 1}-A`);
  const names = ["FSC-A", "SSC-A", ...fluor];
  const n = g.int(0, 25);
  const cols = names.map(() => Float32Array.from({ length: n }, () => Math.fround((g.next() - 0.05) * 262144)));
  const kw = keywordsFor(g);
  const spelling = g.pick(SPELLINGS);
  if (spelling !== "none") {
    const m = fluor.map((_, i) => fluor.map((__, j) => (i === j ? 1 : Math.round(g.next() * 3000) / 10000)));
    kw.push([spelling, [String(nFluor), ...fluor, ...m.flat().map(String)].join(",")]);
  }
  return writeFcs(cols, names.map((name) => ({ name, desc: g.bool() ? g.string(ALNUM, 1, 8) : "" })), { keywords: kw, datatype: g.bool(0.2) ? "D" : "F" });
}

/** A hand-built integer FCS file: widths 8 to 48 bits with flag bits, 56 and 64 bits without, values below 2^53. */
function integerFile(g: Gen): ArrayBuffer {
  const nPar = g.int(1, 4);
  const params = Array.from({ length: nPar }, () => {
    const bits = g.pick([8, 16, 24, 32, 40, 48, 56, 64]);
    const wide = bits > 48;
    const used = g.int(2, Math.min(bits - 1, wide ? 52 : 47));
    const range = g.bool() ? 2 ** used : 2 ** (used - 1) + g.int(1, 2 ** Math.min(used - 1, 30) - 1);
    return { bits, range, wide };
  });
  const nEvents = g.int(1, 20);
  const little = g.bool();
  const words = params.map((p) => Array.from({ length: nEvents }, () => {
    let w = BigInt(Math.floor(g.next() * p.range));
    if (!p.wide) for (let b = Math.ceil(Math.log2(p.range)); b < p.bits; b++) if (g.bool(0.3)) w |= 1n << BigInt(b);
    return w;
  }));
  const rowBytes = params.reduce((s, p) => s + p.bits / 8, 0);
  const dataBytes = nEvents * rowBytes;
  const text = (begin: number, end: number) => {
    const kw: [string, string][] = [
      ["$BEGINANALYSIS", "0"], ["$ENDANALYSIS", "0"], ["$BEGINSTEXT", "0"], ["$ENDSTEXT", "0"],
      ["$BEGINDATA", String(begin)], ["$ENDDATA", String(end)],
      ["$BYTEORD", little ? "1,2,3,4" : "4,3,2,1"], ["$DATATYPE", "I"], ["$MODE", "L"], ["$NEXTDATA", "0"],
      ["$PAR", String(nPar)], ["$TOT", String(nEvents)],
    ];
    params.forEach((p, i) => kw.push([`$P${i + 1}N`, `P${i + 1}`], [`$P${i + 1}B`, String(p.bits)], [`$P${i + 1}E`, "0,0"], [`$P${i + 1}R`, String(p.range)]));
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
  const field = (x: number) => String(x).padStart(8, " ");
  const header = "FCS3.1    " + field(58) + field(58 + body.length - 1) + field(begin) + field(begin + dataBytes - 1) + field(0) + field(0);
  const out = new Uint8Array(begin + dataBytes);
  for (let i = 0; i < header.length; i++) out[i] = header.charCodeAt(i);
  for (let i = 0; i < body.length; i++) out[58 + i] = body.charCodeAt(i);
  let off = begin;
  for (let e = 0; e < nEvents; e++) {
    params.forEach((p, c) => {
      let w = words[c][e];
      const bytes: number[] = [];
      for (let k = 0; k < p.bits / 8; k++) {
        bytes.push(Number(w & 0xffn));
        w >>= 8n;
      }
      if (!little) bytes.reverse();
      out.set(bytes, off);
      off += bytes.length;
    });
  }
  return out.buffer;
}

const CASES = 60;

function digests(): Record<string, string[]> {
  const writes: string[] = [];
  const reads: string[] = [];
  const exports: string[] = [];
  const integers: string[] = [];
  for (let i = 0; i < CASES; i++) {
    const g = gen(7000 + i);
    const bytes = written(g);
    writes.push(sha([bytes]));
    const f = parseFcs(toAB(bytes));
    reads.push(readDigest(f));
    const s = new Sample(f);
    const assay = g.pick(["original", "compensated", "display"] as const);
    if (assay === "compensated" && s.spillover) s.setCompensation(true);
    exports.push(sha([exportPopulationFcs(s, null, assay === "compensated" && !s.spillover ? "original" : assay)]));
    integers.push(readDigest(parseFcs(integerFile(gen(9000 + i)))));
  }
  return { writes, reads, exports, integers };
}

/** Recorded on the base tree; see the header. */
const BASE: Record<string, string[]> = {
  exports: [
    "d8fb016108ad20b2",
    "1e2c539f961bedf7",
    "3964c66b4433b969",
    "c54e9ae5ca573def",
    "6f31545c1b7536f0",
    "7fd80204a48cb9f9",
    "6d2b07c6f6be9c46",
    "69d5358162a8eea7",
    "bfae9f60a05d762a",
    "867cd5288463a6d9",
    "bf854bfb3c811074",
    "3b95cba75fa6156c",
    "ec012c23e67ae9bd",
    "7f374f5cf59bed59",
    "580686e6087cd7a5",
    "b4b3664d2bdbd4db",
    "17984a8d8bb6dfc5",
    "26d249dcfe00addf",
    "1add113e2ae252d6",
    "56f9d690ec0d12c6",
    "f9b9e61ba51216e7",
    "0f909f1c8babef21",
    "7d2f678318941083",
    "b9d3f5b2f66ab94f",
    "7cee1dc34d20db45",
    "02c79664578d851e",
    "22162c2113a3cecc",
    "1a9578a65b74d73c",
    "29052f4e4813cbab",
    "205b3d69641c507e",
    "4db86017546554d0",
    "23103f88e2fb512e",
    "c95aa010ac6f4dc8",
    "468ea3513f11c7aa",
    "f0bd304f2bff33b3",
    "2a7d1064748821ba",
    "2f4d174822369d01",
    "eb241e759e8f8c9a",
    "6322d15dbafb0a26",
    "a883753354accc6e",
    "9e397bbcc5703f0e",
    "f4fe722c604d8a83",
    "eeecbc3ad11b5204",
    "3332873d66216eff",
    "2c125e1526b444d0",
    "8b8c50d775a0b8d0",
    "c75c629555fd511a",
    "f414eb1594d6afc5",
    "e66ab20cc93e9521",
    "d5f6c9cf4ffea056",
    "075f15e1fb6a1111",
    "9360ae85beafbddb",
    "8f0bc6addc7dd5a7",
    "1be8cd99f63f04bf",
    "b9a853018f78ee95",
    "dc174624af349a64",
    "1c7e98d86ab622d9",
    "be4ddda8f0c80f08",
    "8825d0d30073f719",
    "60aa0cb5a070454e",
  ],
  integers: [
    "dcc3ba19306ef966",
    "4bd5cdae334c5c58",
    "f112cc84f1abf246",
    "b5137984049e6ed1",
    "4ec68dcd0a8f0e2b",
    "117ce5b8cb457291",
    "ab831a82389793ae",
    "ffa8df88c8b9853b",
    "8ed21f6b105d8769",
    "f0c613dd12527c61",
    "fbee58654d1f2a6a",
    "627d461c2dd50b51",
    "9c20c09dbe4c468e",
    "de7a07d8d336742e",
    "c7da25cb33a7dc09",
    "153aff418cd2844b",
    "3d4d9e4783a9e5df",
    "2a215aa33fde007b",
    "f3382b87a4b4c1b8",
    "c9e3ea4dae964424",
    "8c68352f5083e1cc",
    "ff679377111eac07",
    "03c197e0696eb3c3",
    "2365e9351dc33d0f",
    "2acd6a53443417a7",
    "510c48fba4f73a04",
    "744c63b2f3dfe1a9",
    "a39316b883d8d098",
    "91444bbfd34899a4",
    "d943c642cda7e913",
    "1b7b6740ac1823cf",
    "29363fd0a5acf3ef",
    "3deee87464b21a9b",
    "38e96646da49d655",
    "036092973c18b4bb",
    "1f8e0f70ec4dcda2",
    "778f631599523122",
    "d6dcc5f58fb3eec5",
    "6a351c10bb7b41e8",
    "dd55e9aa6bf7c1e4",
    "759257cdf0eb6416",
    "775ecc98ec9e649d",
    "48cb1395408f7eea",
    "018769f581d43546",
    "fc43e8ed5024f455",
    "e6c80d16cc4973e5",
    "2c75bf0bbcad1f51",
    "3550104ae55e8b24",
    "47d13b30c48c3e05",
    "efe31e9710762338",
    "58f643490fd306b7",
    "a13aa9d043f29365",
    "94f035e885830775",
    "edf5f8e08fa149bd",
    "df3cf41ebeac1a5b",
    "f492aed66f54d721",
    "7ee6d97bba98085a",
    "14118a507a20f718",
    "6c44a114a3c8891e",
    "15a5212881e69d4b",
  ],
  reads: [
    "c8e92f8a83a8851b",
    "0311f5711468b01d",
    "af6da3feedab9ca8",
    "5a22a1e96e25256a",
    "a3557ccdd63fbb52",
    "5b019f34a607fd0e",
    "3d332474be8629c3",
    "540edf7e72624f2a",
    "ba70e048844bd33c",
    "bf8274cfcc98bca4",
    "e65a2e56ab1efb05",
    "0b2673c80d3b2c60",
    "7ee7034c8f6f52aa",
    "eb485c4dc00d3204",
    "7e0cf9a26a43c84d",
    "6828e5c2d1b5931b",
    "038e83b09af7d34e",
    "22b7e660543feb29",
    "018daf91ad99f4e8",
    "a7c077e307b3c9bf",
    "1f9c4da9d0bb09c2",
    "d8d5838f6a17e492",
    "0665125c87ed9c68",
    "17e360e135b602ae",
    "0605044142ae84c9",
    "de80afb5dd86ef76",
    "ba57b2deaef35f1e",
    "b3bb68b365f9b1c7",
    "cade656adeca20e6",
    "22d2d0220e24313b",
    "2d708f6667160abd",
    "953c553fc3ae3263",
    "650973410774de61",
    "8895026d1047fbf3",
    "f53225a7fe2aed7f",
    "a096f37854bf013b",
    "3b240e2abda00361",
    "d4e55b1c8a10ba70",
    "1310f894fa9bacdf",
    "954263c605b8c4d9",
    "208f0423bfbd37aa",
    "2d35bec1a7865b94",
    "a8503845f4687cd1",
    "ca1fb101054ea078",
    "dde854e47be7c5fe",
    "e87f1b32b74a1586",
    "1be2f8f2b83b2b4f",
    "9b6119d00feb6891",
    "d56a86f4b2853fa6",
    "9f217f2cdf2a3649",
    "3976549ce395344f",
    "10049ee3fef397e8",
    "7ecbb1e31461f2a4",
    "208d23f5276ed317",
    "47bf9bd9258cb09a",
    "0ddbc997f38201e9",
    "4f4d601177938f62",
    "6a8d56d9a55472f7",
    "31e11dc297f336f5",
    "61ee14bd2509ab22",
  ],
  writes: [
    "2410c64101bf311f",
    "28d4e6659eda9228",
    "17f528e0e217cc99",
    "3938c046b9f6559e",
    "c7e04f975cca30cf",
    "150ffffdf1878ccb",
    "e7f1eb214aafcc79",
    "a0733db21e95b401",
    "438fa98d50b70bdb",
    "7e782c25ce49fbae",
    "2775cdd0885489b3",
    "74d72449164a9193",
    "2e8e08983a3635d7",
    "18b16dae2a64e732",
    "6384d118f6c4e439",
    "fbea77e0791d5c93",
    "2f78bb822511b9d8",
    "cf9ec7bfa05314d1",
    "17f221026d85f827",
    "4e12e0acca0d8759",
    "87521e6f4ed5dbef",
    "3114c984960fe378",
    "38a19d087ffe99ba",
    "c249be1a16824235",
    "a29c8b31a3befdf2",
    "e35d82bf01b69047",
    "9e0775ebe00c3a5e",
    "1c9303572eb2f2f8",
    "9f9216346db1cbd7",
    "15ae5af082f157b6",
    "e14d0d469b80e9e3",
    "2cabfc4d20cbaf67",
    "7c475a5ce3052a06",
    "576227b2f43b92b8",
    "41871043d2f3cfc7",
    "9abe396ce045fd2c",
    "b60cbf9d845b55a3",
    "4ec0e67ddae8cfa4",
    "18f24fcd19fbad4b",
    "a9af827d543784f5",
    "5251ec8da750fe59",
    "af9d68ee57c5c5bd",
    "7d3f27bf8dc2b140",
    "fbe6031a6c1c2779",
    "dcd0d6696975e65c",
    "6f6f43b74de793e6",
    "0e67262dac6cdb88",
    "c6bd2a3a24c6bcbd",
    "51aed388b458997c",
    "1e7e00e6e06e44cd",
    "86f2fc9e5fd9e6ad",
    "2e335dc2e404270e",
    "23a83dbd0b09b552",
    "044269307ff0d3b8",
    "c55b2578c8535d36",
    "8c856d283305d773",
    "2dd9a5ace69886fc",
    "b9c042a9d45f338c",
    "20e6e76bcfca6fa3",
    "c2bd4b4f29337e37",
  ],
};

describe("well-formed FCS files read and write as before", () => {
  // The digest writer is registered only when GATELAB_PRINT_DIGESTS is set, and the comparison only
  // when it is not, so neither is ever a declared case that is skipped.
  if (process.env.GATELAB_PRINT_DIGESTS) {
    it("writes the digests to the file GATELAB_PRINT_DIGESTS names", () => {
      writeFileSync(process.env.GATELAB_PRINT_DIGESTS!, JSON.stringify(digests(), null, 2));
    });
  } else {
    it("writeFcs, parseFcs, exportPopulationFcs and integer reads give the base tree's bytes and values", () => {
      const now = digests();
      for (const key of Object.keys(BASE)) expect(now[key], key).toEqual(BASE[key]);
      expect(Object.keys(BASE).sort()).toEqual(["exports", "integers", "reads", "writes"]);
    });
  }
});
