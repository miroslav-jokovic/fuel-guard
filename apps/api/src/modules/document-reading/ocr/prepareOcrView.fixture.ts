import { readdirSync } from "node:fs";
import { basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { cv } from "ppu-ocv";
import { applyMatrix, pageBox } from "../evidence/pageGeometry.js";
import { findPaper, isLevel, lineStats, prepareOcrView } from "./prepareOcrView.js";

/**
 * The photographs the OCR witness's prepared view (prepareOcrView.ts) is tested over, and the two sweeps that
 * run it across them: how a BOL is photographed — a ruled page, held at every turn from −8° to 8°, every
 * perspective a hand gives it, on a dark surface — and a page lying against a second white sheet. What must
 * hold on each:
 *   - the view's printed lines are level (what the engine needs to read a line as one line);
 *   - a mark on the page, found in the view and carried back by `toPage`, lands where it is in the photo
 *     (what the reviewer is shown);
 *   - and a wrong outline is thrown away, never made into a crooked view.
 *
 * WHY the sweeps live here and run from several small files (2026-12-08). Every scenario costs ~2 s of
 * single-threaded opencv.js — two Hough line searches inside `prepareOcrView`, a third to check its view — and
 * the two sweeps are 118 scenarios. In one file they ran one after another on one vitest worker: 280 s and
 * 160 s of `apps/api`'s slowest shard on PR run 47925253806 (shard 3: 698 s, against 472 and 484 for its
 * siblings), so this one file set the wall time of every CI run and had already timed out twice on main
 * (HANDOFF-2026-11-04-ADS-STAGE1-TRACKS.md). vitest never splits a FILE across workers or shards, so the
 * split has to be files: each `prepareOcrView.<sweep>-<i>.test.ts` runs part i of n, takes i from its own
 * name, and n lives below, once. `prepareOcrView.test.ts` checks the files on disk are exactly parts 1..n,
 * so a part file deleted or a count bumped without its file fails a test instead of silently testing less.
 * Every scenario still runs on every CI run; only how many workers share them changed.
 */

export const PW = 850, PH = 1100;
/** A BOL-like page: ruled table, lines of type, and a red mark at a known place. */
export const MARK = { x: 600, y: 420, w: 60, h: 24 };

/** The turns a hand holds the page at, for the photographed sweep. Split across PHOTOGRAPHED_PARTS files. */
export const TURNS = [-8, -5, -3, -1.5, 0, 1.5, 3, 5, 8] as const;
export const PHOTOGRAPHED_PARTS = 3;
/**
 * The page's own turns in the two-sheet sweep. Split across TWO_SHEET_PARTS files: each turn has 4 of the 8
 * photos where an outline is found and thrown away (measured 2026-12-08), so every part still asserts that.
 */
export const SHEET_PAGE_TURNS = [-4, 3] as const;
export const TWO_SHEET_PARTS = 2;

/**
 * 600 s per part, the budget the whole sweep had: on a loaded CI shard this work runs up to 11× slower than
 * alone (2026-11-06, PR #2086: the crooked page took 39.5 s there and 3.5 s alone), and at 240 s the whole
 * sweep timed out on main and on PRs with nothing wrong — a red main stops migrate-staging. A part is a third
 * or a half of that work, so this is headroom, not a target. A real hang still fails here.
 */
export const PART_BUDGET_MS = 600_000;

/** Part `i` (1-based) of `n`: every n-th item, so each part mixes small and large values. */
export function part<T>(all: readonly T[], i: number, n: number): T[] {
  if (!Number.isInteger(i) || !Number.isInteger(n) || i < 1 || i > n) throw new Error(`no part ${i} of ${n}`);
  return all.filter((_, k) => k % n === i - 1);
}

/** The part number a `prepareOcrView.<sweep>-<i>.test.ts` file runs, from its own name. */
export function partOf(fileUrl: string, sweep: string): number {
  const m = basename(fileURLToPath(fileUrl)).match(new RegExp(`^prepareOcrView\\.${sweep}-(\\d+)\\.test\\.ts$`));
  if (!m) throw new Error(`${fileUrl} is not a prepareOcrView.${sweep}-<i>.test.ts file`);
  return Number(m[1]);
}

/** The part numbers of a sweep's files on disk, sorted. */
export function partFiles(sweep: string): number[] {
  const dir = dirname(fileURLToPath(import.meta.url));
  return readdirSync(dir)
    .map((f) => f.match(new RegExp(`^prepareOcrView\\.${sweep}-(\\d+)\\.test\\.ts$`)))
    .filter((m): m is RegExpMatchArray => m !== null)
    .map((m) => Number(m[1]))
    .sort((a, b) => a - b);
}

export async function page(tilt = 0): Promise<Buffer> {
  const rows = Array.from({ length: 14 }, (_, i) => 300 + i * 40);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PW}" height="${PH}"><rect width="100%" height="100%" fill="#fbfbf2"/>
    <g transform="rotate(${tilt} ${PW / 2} ${PH / 2})" stroke="#111" fill="#111" font-family="Helvetica" font-size="16">
    <text x="60" y="120" font-size="34">STRAIGHT BILL OF LADING</text>
    ${rows.map((y) => `<line x1="50" y1="${y}" x2="${PW - 50}" y2="${y}" stroke-width="2"/><text x="70" y="${y + 27}" stroke="none">UN1824, SODIUM HYDROXIDE, SOLUTION 8, PGII 28800</text>`).join("")}
    <line x1="50" y1="300" x2="50" y2="${rows.at(-1)}" stroke-width="2"/><line x1="${PW - 50}" y1="300" x2="${PW - 50}" y2="${rows.at(-1)}" stroke-width="2"/>
    <rect x="${MARK.x}" y="${MARK.y}" width="${MARK.w}" height="${MARK.h}" fill="#e00000" stroke="none"/></g></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

/** The page photographed: its corners at `to` in a W×H frame of dark surface. Returns the photo and page→photo. */
async function photo(png: Buffer, to: [number, number][], W = 1536, H = 2048): Promise<{ png: Buffer; g: number[] }> {
  const { data } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const src = cv.matFromImageData({ data: new Uint8ClampedArray(data), width: PW, height: PH } as never);
  const a = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, PW, 0, PW, PH, 0, PH]);
  const b = cv.matFromArray(4, 1, cv.CV_32FC2, to.flat());
  const m = cv.getPerspectiveTransform(a, b);
  const out = new cv.Mat();
  cv.warpPerspective(src, out, m, new cv.Size(W, H), cv.INTER_CUBIC, cv.BORDER_CONSTANT, new cv.Scalar(38, 40, 52, 255));
  const g = Array.from(m.data64F);
  const res = await sharp(Buffer.from(out.data), { raw: { width: W, height: H, channels: 4 } }).removeAlpha().png().toBuffer();
  [src, a, b, m, out].forEach((x) => x.delete());
  return { png: res, g };
}

/** The red mark's box in an image, in its pixels. */
async function markIn(png: Buffer): Promise<{ x: number; y: number; width: number; height: number } | null> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let [x0, y0, x1, y1] = [Infinity, Infinity, -1, -1];
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    const i = (y * info.width + x) * 3;
    if (data[i]! > 170 && data[i + 1]! < 90 && data[i + 2]! < 90) [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
  }
  return x1 < 0 ? null : { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/**
 * 0 when a view's printed lines are level and agree (`isLevel`), else its line statistics. Not `measureTilt`:
 * that answers 0 for lines that disagree — the very view a wrong outline makes — and would call it level.
 */
export async function tiltOfView(png: Buffer): Promise<number | string> {
  const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true });
  const g = cv.matFromArray(info.height, info.width, cv.CV_8UC1, Array.from(data));
  try {
    if (isLevel(g)) return 0;
    const st = lineStats(g);
    return `${st.lines} lines, ${Math.round(st.agree * 100)} % agreeing, median ${st.median.toFixed(2)}°`;
  } finally {
    g.delete();
  }
}

/** Where the page's mark is in the photo, as a fraction of the photo (the bound of its corners through g). */
function markInPhoto(g: number[], W: number, H: number) {
  const pts = [[MARK.x, MARK.y], [MARK.x + MARK.w, MARK.y], [MARK.x + MARK.w, MARK.y + MARK.h], [MARK.x, MARK.y + MARK.h]].map(([x, y]) => applyMatrix(g, x!, y!));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x: Math.min(...xs) / W, y: Math.min(...ys) / H, w: (Math.max(...xs) - Math.min(...xs)) / W, h: (Math.max(...ys) - Math.min(...ys)) / H };
}

/** Corners of the page held at `deg`, scaled by `s`, its far edge `persp` narrower, centred in the frame. */
function held(deg: number, s: number, persp: number, W = 1536, H = 2048): [number, number][] {
  const r = (deg * Math.PI) / 180, [cx, cy] = [W / 2, H / 2];
  const half = [PW * s / 2, PH * s / 2];
  const local: [number, number][] = [[-half[0]! * (1 - persp), -half[1]!], [half[0]! * (1 - persp), -half[1]!], [half[0]!, half[1]!], [-half[0]!, half[1]!]];
  return local.map(([x, y]) => [cx + x * Math.cos(r) - y * Math.sin(r), cy + x * Math.sin(r) + y * Math.cos(r)]);
}

/**
 * The photographed sweep over `turns`: at each turn × 3 perspectives × 2 scales, the view's lines must be level
 * and the mark carried back to within 0.6 % of the photo. Returns what went wrong, one line per photo.
 */
export async function photographedSweep(turns: readonly number[]): Promise<string[]> {
  const wrong: string[] = [];
  const flat = await page();
  for (const deg of turns) for (const persp of [0, 0.08, 0.16]) for (const s of [1.25, 1.6]) {
    const shot = await photo(flat, held(deg, s, persp));
    const view = await prepareOcrView(shot.png);
    const tag = `turn ${deg}° perspective ${persp} scale ${s}`;
    if (!view) { wrong.push(`${tag}: no view`); continue; }
    const t = await tiltOfView(view.png);
    if (t !== 0) wrong.push(`${tag}: lines ${t} in the view`);
    const m = await markIn(view.png);
    if (!m) { wrong.push(`${tag}: mark lost`); continue; }
    const got = pageBox({ page: 1, width: view.width, height: view.height, items: [], toPage: { matrix: view.toPage, width: 1536, height: 2048 } }, m);
    const want = markInPhoto(shot.g, 1536, 2048);
    const off = Math.max(Math.abs(got.x - want.x), Math.abs(got.y - want.y), Math.abs(got.x + got.w - want.x - want.w), Math.abs(got.y + got.h - want.y - want.h));
    if (off > 0.006) wrong.push(`${tag}: mark ${(off * 100).toFixed(2)} % of the photo off`);
  }
  return wrong;
}

/**
 * The two-sheet sweep over the page's own `pageTurns` (60974485 page 7): the sheets touch, so the bright region is
 * one blob whose outline can be four-cornered without being the page. Before the view checked its own lines, 8 of
 * these 64 photos made a view whose lines disagreed. Returns what went wrong, and how many photos found an
 * outline that then had to be thrown away (the case this sweep exists for — it must not be zero).
 */
export async function twoSheetSweep(pageTurns: readonly number[]): Promise<{ wrong: string[]; fellBack: number }> {
  const W = 1536, H = 2048;
  const flat = await page();
  const wrong: string[] = [];
  let fellBack = 0;
  for (const deg of pageTurns) for (const sheetDeg of [-25, -12, 10, 25]) for (const dx of [-500, -350]) for (const sw of [500, 800]) for (const dy of [-200, 100]) {
    const p = await sharp(flat).resize(Math.round(PW * 1.2)).rotate(deg, { background: "#26283a" }).png().toBuffer();
    const pm = await sharp(p).metadata();
    const sh = await sharp({ create: { width: sw, height: 1500, channels: 3, background: "#f4f4f4" } }).rotate(sheetDeg, { background: "#26283a" }).png().toBuffer();
    const sm = await sharp(sh).metadata();
    const both = await sharp({ create: { width: W, height: H, channels: 3, background: "#26283a" } }).composite([
      { input: sh, left: Math.max(0, Math.round(W / 2 - pm.width! / 2 + dx)), top: Math.max(0, Math.round(H / 2 - sm.height! / 2 + dy)), blend: "lighten" },
      { input: p, left: Math.round(W / 2 - pm.width! / 2), top: Math.round(H / 2 - pm.height! / 2), blend: "lighten" },
    ]).png().toBuffer();
    // A wrong outline is thrown away: no view (the page read as it is) or a level one, never a crooked one —
    // and where an outline WAS found and thrown away, the page is still levelled where it lies.
    const view = await prepareOcrView(both);
    const raw = await sharp(both).greyscale().raw().toBuffer({ resolveWithObject: true });
    const g = cv.matFromArray(raw.info.height, raw.info.width, cv.CV_8UC1, Array.from(raw.data));
    const outline = findPaper(g);
    g.delete();
    if (outline) fellBack++;
    if (!view && !outline) continue;
    const t = view ? await tiltOfView(view.png) : "no view after a rejected outline";
    if (t !== 0) wrong.push(`page ${deg}°, sheet ${sheetDeg}° at ${dx},${dy} width ${sw}: view lines ${t}`);
  }
  return { wrong, fellBack };
}
