import { describe, expect, it } from "vitest";
import { graphProblems, hit, padded, replay, step, initialState, tapAnswerRight, type SimGraph, type SimTask } from "./sim.js";

/** A small replica of "put your truck on" (SAMSARA-DRIVER-APP-TRAINING-PLAN §11.1), boxes from the 2026-11-30 take. */
const G: SimGraph = {
  start: "home",
  screens: {
    home: {
      img: "home.jpg", w: 800, h: 1226,
      els: [
        { id: "action-button-assets", box: [141, 223, 227, 310], label: "Vehicles", go: "list" },
        { id: "action-button-logout", box: [355, 223, 441, 310], label: "Sign Out" },
      ],
      variants: [{ when: { vehicle: "683" }, img: "home-683.jpg" }],
    },
    list: {
      img: "list.jpg", w: 800, h: 1226,
      els: [
        { id: "__back", box: [0, 0, 100, 60], go: "home" },
        { id: "search", box: [69, 77, 758, 142], input: { field: "search", on: { "683": "found" } } },
        { id: "row-512", box: [0, 411, 800, 497], set: { vehicle: "512" }, go: "home" },
      ],
    },
    found: {
      img: "found.jpg", w: 800, h: 1226,
      els: [{ id: "row-683", box: [0, 223, 800, 341], go: "confirm" }],
    },
    confirm: {
      img: "confirm.jpg", w: 800, h: 1226,
      els: [
        { id: "confirm", box: [21, 1050, 779, 1125], set: { vehicle: "683" }, go: "home" },
        { id: "unclaimed", box: [132, 654, 668, 729], critical: "Claimed drive time that was not yours" },
      ],
    },
  },
};
const TASK: SimTask = { text: "Put truck 683 on.", goal: { vehicle: "683" }, forbid: [{ key: "vehicle", not: "683", reason: "Confirmed the wrong truck" }] };
const centre = (b: number[]) => ({ x: (b[0]! + b[2]!) / 2, y: (b[1]! + b[3]!) / 2 });
const tap = (s: string, b: number[]) => ({ kind: "tap" as const, s, ...centre(b) });

describe("the tap engine", () => {
  it("passes the right path: Vehicles → search 683 → 683 → Confirm", () => {
    const r = replay(G, TASK, [
      tap("home", [141, 223, 227, 310]),
      tap("list", [69, 77, 758, 142]),
      { kind: "type", s: "list", field: "search", text: "683" },
      tap("found", [0, 223, 800, 341]),
      tap("confirm", [21, 1050, 779, 1125]),
    ]);
    expect(r).toEqual({ outcome: "passed", inputs: 5 });
  });

  it("fails at once on the wrong truck, naming why and where", () => {
    const r = replay(G, TASK, [tap("home", [141, 223, 227, 310]), tap("list", [0, 411, 800, 497]), tap("home", [141, 223, 227, 310])]);
    expect(r).toEqual({ outcome: "failed", reason: "Confirmed the wrong truck", element: "row-512", at: 1 });
  });

  it("fails on an element that is always critical", () => {
    const r = replay(G, TASK, [tap("home", [141, 223, 227, 310]), tap("list", [69, 77, 758, 142]),
      { kind: "type", s: "list", field: "search", text: "683" }, tap("found", [0, 223, 800, 341]), tap("confirm", [132, 654, 668, 729])]);
    expect(r).toMatchObject({ outcome: "failed", reason: "Claimed drive time that was not yours" });
  });

  it("lets a driver wander: harmless taps and Back are not errors", () => {
    const r = replay(G, TASK, [
      tap("home", [355, 223, 441, 310]), // Sign Out: nothing in this replica
      { kind: "tap", s: "home", x: 600, y: 900 }, // a dead spot
      tap("home", [141, 223, 227, 310]),
      { kind: "back", s: "list" },
      tap("home", [141, 223, 227, 310]),
      tap("list", [69, 77, 758, 142]),
      { kind: "type", s: "list", field: "search", text: " 683 " },
      tap("found", [0, 223, 800, 341]),
      tap("confirm", [21, 1050, 779, 1125]),
    ]);
    expect(r).toEqual({ outcome: "passed", inputs: 9 });
  });

  it("ignores an input made on a screen that is no longer showing (a replayed or late tap)", () => {
    const s0 = initialState(G, TASK);
    expect(step(G, TASK, s0, tap("confirm", [21, 1050, 779, 1125])).event).toEqual({ kind: "stale" });
  });

  it("types only into the field that was opened", () => {
    const s0 = initialState(G, TASK);
    const onList = step(G, TASK, s0, tap("home", [141, 223, 227, 310])).state;
    expect(step(G, TASK, onList, { kind: "type", s: "list", field: "search", text: "683" }).event).toEqual({ kind: "none" });
  });

  it("is still open when the log stops before the goal", () => {
    expect(replay(G, TASK, [tap("home", [141, 223, 227, 310])]).outcome).toBe("open");
  });

  it("draws a screen by state", async () => {
    const { screenOf } = await import("./sim.js");
    expect(screenOf(G, { screen: "home", vars: { vehicle: "683" } }).img).toBe("home-683.jpg");
    expect(screenOf(G, { screen: "home", vars: {} }).img).toBe("home.jpg");
  });
});

describe("hit testing", () => {
  it("picks the innermost element (a row holds its label)", () => {
    const els = [{ id: "row", box: [0, 0, 800, 100] as [number, number, number, number] }, { id: "x", box: [700, 30, 740, 70] as [number, number, number, number] }];
    expect(hit(els, 720, 50)?.id).toBe("x");
    expect(hit(els, 100, 50)?.id).toBe("row");
  });
  it("pads a small target to 48 dp, but an exact hit elsewhere wins", () => {
    const els = [{ id: "small", box: [100, 100, 120, 120] as [number, number, number, number] }];
    expect(padded([100, 100, 120, 120])).toEqual([78, 78, 142, 142]);
    expect(hit(els, 135, 110)?.id).toBe("small");
    expect(hit(els, 150, 110)).toBeNull();
  });
});

describe("tap questions", () => {
  const steps = [{ img: "a.jpg", w: 800, h: 1226, target: [141, 223, 227, 310] as [number, number, number, number] },
                 { img: "b.jpg", w: 800, h: 1226, target: [21, 1050, 779, 1125] as [number, number, number, number] }];
  it("is right when every step's tap lands on its target", () => {
    expect(tapAnswerRight(steps, [{ x: 180, y: 260 }, { x: 400, y: 1080 }])).toBe(true);
  });
  it("is wrong on any miss, or a missing step", () => {
    expect(tapAnswerRight(steps, [{ x: 400, y: 600 }, { x: 400, y: 1080 }])).toBe(false);
    expect(tapAnswerRight(steps, [{ x: 180, y: 260 }])).toBe(false);
  });
});

describe("graph checks before storing", () => {
  it("accepts a complete graph with two tasks", () => {
    expect(graphProblems(G, [TASK, { ...TASK, text: "Put 712 on.", goal: { vehicle: "712" } }])).toEqual([]);
  });
  it("names every problem", () => {
    const bad: SimGraph = { start: "home", screens: { home: { img: "h", w: 800, h: 1226, els: [{ id: "x", box: [10, 10, 900, 50], go: "nowhere" }] }, lost: { img: "l", w: 800, h: 1226, els: [] } } };
    expect(graphProblems(bad, [TASK])).toEqual([
      "home/x: box outside the screen",
      'home/x: goes to missing screen "nowhere"',
      'screen "lost" cannot be reached from the start',
      "a practice needs at least 2 task versions, so a retry is a different task (D-TR15)",
    ]);
  });
});
