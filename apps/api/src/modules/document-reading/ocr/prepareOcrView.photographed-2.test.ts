import { beforeAll, expect, it } from "vitest";
import { ImageProcessor } from "ppu-ocv";
import { PART_BUDGET_MS, PHOTOGRAPHED_PARTS, TURNS, part, partOf, photographedSweep } from "./prepareOcrView.fixture.js";

// One part of the photographed sweep; every prepareOcrView.photographed-<i>.test.ts is this file, and takes
// its part from its name. Why it is split, and what the sweep asserts: prepareOcrView.fixture.ts.
const i = partOf(import.meta.url, "photographed");
const turns = part(TURNS, i, PHOTOGRAPHED_PARTS);

beforeAll(async () => {
  await ImageProcessor.initRuntime();
});

it(`levels the printed lines and carries a mark back to where it is in the photo, at turns ${turns.join("°, ")}° and every perspective (part ${i} of ${PHOTOGRAPHED_PARTS})`, async () => {
  expect(await photographedSweep(turns)).toEqual([]);
}, PART_BUDGET_MS);
