import { describe, expect, it } from "vitest";
import { clock, megabytes, mergeQueued, pickHeight, resumeAt, screenShortPx, seekIsOurs, untilStop, type QueuedSpan } from "./signal";

/** The driver page's weak-signal rules (SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS §8.2, D-TR4). */
describe("which rendition a phone plays", () => {
  const all = [720, 360, 540];
  it("plays the smallest when the driver asks for low data, Data Saver is on, or the network is 3G or worse", () => {
    expect(pickHeight(all, "low", { effectiveType: "4g", downlink: 20 })).toBe(360);
    expect(pickHeight(all, "normal", { saveData: true })).toBe(360);
    for (const t of ["slow-2g", "2g", "3g"]) expect(pickHeight(all, "normal", { effectiveType: t })).toBe(360);
  });
  it("plays the sharpest only on a fast 4G", () => {
    expect(pickHeight(all, "normal", { effectiveType: "4g", downlink: 5 })).toBe(720);
    expect(pickHeight(all, "normal", { effectiveType: "4g", downlink: 4.9 }, 540)).toBe(540);
  });
  it("plays the copy as sharp as the screen when the browser says nothing about its connection (an iPhone)", () => {
    const ladder = [480, 720, 1080];
    expect(pickHeight(ladder, "normal", null, screenShortPx(390, 844, 3))).toBe(1080);
    expect(pickHeight(ladder, "normal", null, screenShortPx(360, 800, 2))).toBe(720);
    expect(pickHeight(ladder, "normal", { effectiveType: "4g", downlink: 2 }, screenShortPx(320, 568, 1.5))).toBe(480);
    // A portrait Samsara recording's copies stop at its own width: the sharpest it has.
    expect(pickHeight([480, 720, 800], "normal", null, 1170)).toBe(800);
  });
  it("makes do with what a film has", () => {
    expect(pickHeight([360], "normal", null)).toBe(360);
    expect(pickHeight([360, 720], "normal", null)).toBe(720);
    expect(pickHeight([480], "normal", null, screenShortPx(0, 0, 0))).toBe(480);
    expect(pickHeight([], "normal", null)).toBeNull();
  });
});

describe("the stop after each part", () => {
  it("waits the rest of the way, at the film's speed", () => {
    expect(untilStop(10_000, 12_000)).toBe(2000);
    expect(untilStop(10_000, 12_000, 2)).toBe(1000);
  });
  it("is there within one frame, and past it", () => {
    expect(untilStop(11_975, 12_000)).toBe(0);
    expect(untilStop(12_400, 12_000)).toBe(0);
  });
  it("is not there a quarter second early, where the old check paused and cut the narrator's last word", () => {
    expect(untilStop(11_750, 12_000)).toBeGreaterThan(0);
  });
});

describe("spans played with no signal", () => {
  const span = (fromMs: number, toMs: number, versionId = "v1"): QueuedSpan => ({ versionId, fromMs, toMs, positionMs: toMs });
  it("go up as one report when they follow on from each other", () => {
    expect(mergeQueued([span(0, 10_000), span(10_000, 20_000), span(21_500, 30_000)])).toEqual([span(0, 30_000)]);
  });
  it("stay apart across a jump, a step back, or another film", () => {
    expect(mergeQueued([span(0, 10_000), span(15_000, 20_000)])).toHaveLength(2);
    expect(mergeQueued([span(10_000, 20_000), span(0, 5_000)])).toHaveLength(2);
    expect(mergeQueued([span(0, 10_000), span(10_000, 20_000, "v2")])).toHaveLength(2);
  });
  it("leave the queue they were given untouched", () => {
    const q = [span(0, 10_000), span(10_000, 20_000)];
    mergeQueued(q);
    expect(q[0]).toEqual(span(0, 10_000));
  });
});

describe("the driver never moves the film (D-TR20)", () => {
  it("lets a seek stand only where the page itself asked, within a frame's slack", () => {
    expect(seekIsOurs(120_400, 120_000)).toBe(true);
    expect(seekIsOurs(5_000, 120_000)).toBe(false); // dragged back in the phone's own player
    expect(seekIsOurs(150_000, 120_000)).toBe(false); // dragged forward
    expect(seekIsOurs(120_000, null)).toBe(false); // the page asked for nothing
  });
});

describe("picking up where the driver stopped (D-TR20)", () => {
  it("starts 3 s early so the cut-off sentence is heard again, but never before the part being watched", () => {
    expect(resumeAt(64_000, 0, 200_000)).toBe(61_000);
    expect(resumeAt(64_000, 62_500, 200_000)).toBe(62_500);
    expect(resumeAt(1_000, 0, 200_000)).toBe(0);
  });
  it("still starts 3 s early near the end, and never on the last frame", () => {
    expect(resumeAt(199_800, 150_000, 200_000)).toBe(196_000); // 3 s early, held 4 s clear of the end
    expect(resumeAt(200_000, 199_500, 200_000)).toBeLessThan(199_000);
  });
});

describe("what the page prints", () => {
  it("writes times and sizes the way a driver reads them", () => {
    expect(clock(204_000)).toBe("3:24");
    expect(clock(-5)).toBe("0:00");
    expect(megabytes(2_202_010)).toBe("2.1 MB");
  });
});
