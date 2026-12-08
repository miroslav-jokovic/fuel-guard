import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { ImageProcessor } from "ppu-ocv";
import { applyMatrix, invertMatrix, pageBox } from "../evidence/pageGeometry.js";
import { prepareOcrView, tiltOf } from "./prepareOcrView.js";
import {
  PHOTOGRAPHED_PARTS, PW, PH, SHEET_PAGE_TURNS, TURNS, TWO_SHEET_PARTS, page, part, partFiles, tiltOfView,
} from "./prepareOcrView.fixture.js";

/**
 * The OCR witness's prepared view (prepareOcrView.ts). The two long sweeps over how a page is photographed — a
 * ruled page at every turn and perspective on a dark surface, and a page against a second white sheet — run
 * from `prepareOcrView.photographed-<i>.test.ts` and `prepareOcrView.twoSheets-<i>.test.ts`, a part per file so
 * vitest can spread them over its workers and shards (prepareOcrView.fixture.ts says why and has them). Here: a
 * page printed crooked on paper that fills the frame, as Sonny's is; a page with nothing to fix is left alone;
 * and the part files on disk are exactly the parts the sweeps are split into.
 */

beforeAll(async () => {
  await ImageProcessor.initRuntime();
});

describe("the sweeps' part files", () => {
  it("are exactly parts 1..n of each sweep, and the parts cover every turn exactly once", () => {
    const upTo = (n: number) => Array.from({ length: n }, (_, k) => k + 1);
    expect(partFiles("photographed")).toEqual(upTo(PHOTOGRAPHED_PARTS));
    expect(partFiles("twoSheets")).toEqual(upTo(TWO_SHEET_PARTS));
    for (const [all, n] of [[TURNS, PHOTOGRAPHED_PARTS], [SHEET_PAGE_TURNS, TWO_SHEET_PARTS]] as const) {
      const parts = upTo(n).map((i) => part(all, i, n));
      expect(parts.flat().sort((a, b) => a - b)).toEqual([...all].sort((a, b) => a - b));
      for (const p of parts) expect(p.length).toBeGreaterThan(0);
    }
    expect(() => part(TURNS, 0, 3)).toThrow();
    expect(() => part(TURNS, 4, 3)).toThrow();
  });
});

describe("prepareOcrView on a page that fills the frame", () => {
  it("levels a page printed crooked on paper that fills the frame — Sonny's corrosives page", async () => {
    const wrong: string[] = [];
    for (const tilt of [-4, -2.5, -1.5, 1, 2, 3, 4]) {
      const v = await prepareOcrView(await page(tilt));
      if (!v) { wrong.push(`${tilt}°: no view`); continue; }
      const t = await tiltOfView(v.png);
      if (t !== 0) wrong.push(`${tilt}°: lines ${t} in the view`);
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  it("leaves a straight page that fills the frame alone, and a frame with no paper in it", async () => {
    expect(await prepareOcrView(await page(0))).toBeNull();
    expect(await prepareOcrView(await page(0.2))).toBeNull();
    const dark = await sharp({ create: { width: 1200, height: 1600, channels: 3, background: "#26283a" } }).png().toBuffer();
    expect(await prepareOcrView(dark)).toBeNull();
  }, 60_000);

  it("is not turned by a signature: long strokes across a straight page leave it level", async () => {
    const straight = await page(0);
    const scrawl = `<svg xmlns="http://www.w3.org/2000/svg" width="${PW}" height="${PH}"><path d="M120 900 C 300 840, 420 980, 760 860 M 140 960 L 700 900" stroke="#1a3fa0" stroke-width="5" fill="none"/></svg>`;
    const signed = await sharp(straight).composite([{ input: Buffer.from(scrawl) }]).png().toBuffer();
    expect(await prepareOcrView(signed)).toBeNull();
  }, 60_000);
});

describe("tiltOf — the line angle the view is levelled by", () => {
  const seg = (a: number, len = 100) => ({ a, len });
  it("takes the median of agreeing lines, each counted once, so a few long paper edges never outvote the print", () => {
    expect(tiltOf([...Array(10)].map(() => seg(2)).concat([seg(1.6, 50), seg(2.4, 50)]))).toBe(2);
    expect(tiltOf([...Array(12)].map(() => seg(-1)).concat([...Array(3)].map(() => seg(6, 3000))))).toBe(-1);
  });
  it("answers 0 — read as it is — for too few lines, lines that disagree, or a tilt too small to resample for", () => {
    expect(tiltOf([...Array(7)].map(() => seg(3)))).toBe(0);
    expect(tiltOf([...Array(5)].map(() => seg(-3)).concat([...Array(5)].map(() => seg(3))))).toBe(0);
    expect(tiltOf([...Array(10)].map(() => seg(0.3)))).toBe(0);
  });
});

describe("pageBox — a witness's box on the page the reviewer sees", () => {
  it("is the box as a fraction of the page when the page was read as it is", () => {
    const b = pageBox({ page: 1, width: 200, height: 100, items: [] }, { x: 20, y: 10, width: 40, height: 30 });
    for (const [k, v] of Object.entries({ x: 0.1, y: 0.1, w: 0.2, h: 0.3 })) expect(b[k as keyof typeof b]).toBeCloseTo(v, 9);
  });
  it("maps a view's box through toPage, and inverting a transform undoes it", () => {
    const m = [2, 0, 10, 0, 2, 20, 0, 0, 1];
    const b = pageBox({ page: 1, width: 50, height: 50, items: [], toPage: { matrix: m, width: 200, height: 200 } }, { x: 5, y: 5, width: 10, height: 10 });
    for (const [k, v] of Object.entries({ x: 0.1, y: 0.15, w: 0.1, h: 0.1 })) expect(b[k as keyof typeof b]).toBeCloseTo(v, 9);
    const g = [1.1, 0.05, 30, -0.04, 0.95, 12, 0.0001, -0.00005, 1];
    const [x, y] = applyMatrix(invertMatrix(g), ...applyMatrix(g, 123, 456));
    expect([x, y].map((v) => Math.round(v * 1e6) / 1e6)).toEqual([123, 456]);
  });
});
