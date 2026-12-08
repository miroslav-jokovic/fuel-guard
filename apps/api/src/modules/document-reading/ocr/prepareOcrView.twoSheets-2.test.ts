import { beforeAll, expect, it } from "vitest";
import { ImageProcessor } from "ppu-ocv";
import { PART_BUDGET_MS, SHEET_PAGE_TURNS, TWO_SHEET_PARTS, part, partOf, twoSheetSweep } from "./prepareOcrView.fixture.js";

// One part of the two-sheet sweep; every prepareOcrView.twoSheets-<i>.test.ts is this file, and takes its
// part from its name. Why it is split, and what the sweep asserts: prepareOcrView.fixture.ts.
const i = partOf(import.meta.url, "twoSheets");
const turns = part(SHEET_PAGE_TURNS, i, TWO_SHEET_PARTS);

beforeAll(async () => {
  await ImageProcessor.initRuntime();
});

it(`never makes a view worse than the photo when the paper lies against a second white sheet, the page at ${turns.join("°, ")}° (60974485 page 7; part ${i} of ${TWO_SHEET_PARTS})`, async () => {
  const { wrong, fellBack } = await twoSheetSweep(turns);
  expect(wrong).toEqual([]);
  expect(fellBack).toBeGreaterThan(0);
}, PART_BUDGET_MS);
