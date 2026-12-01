import { describe, expect, it } from "vitest";
import type { SimGraph, SimTask } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { nextTask, startPractice, submitPractice } from "./practicePortal.js";
import type { Link } from "./portal.js";

/**
 * The practice step on the driver's link page (0678, SAMSARA-DRIVER-APP-TRAINING-PLAN §11.4, D-ST11–13):
 * it opens only once the film is done; a run serves the task version given least; the server replays the
 * tap log itself and writes the outcome; a failed run names what went wrong and nothing more; a finished
 * run is never reopened. Every query names the link's org.
 */

const ORG = "33333333-3333-4333-8333-333333333333";
const A_ID = "44444444-4444-4444-8444-444444444444";
const COURSE = "55555555-5555-4555-8555-555555555555";
const LESSON = "66666666-6666-4666-8666-666666666666";
const VERSION = "77777777-7777-4777-8777-777777777777";
const PRACTICE = "88888888-8888-4888-8888-888888888888";
const RUN = "99999999-9999-4999-8999-999999999999";
const DUR = 60_000;

const assignment = {
  id: A_ID, driver_id: "d1", recipient_name: null, recipient_phone: null, course_id: COURSE, lesson_ids: null, due_on: null,
  link_expires_at: new Date(Date.now() + 86_400_000).toISOString(), last_sent_at: null, last_sent_via: null,
  first_opened_at: "2026-11-30T10:00:00Z", completed_at: null, revoked_at: null, created_at: "2026-11-30T09:00:00Z",
};
const link: Link = { orgId: ORG, assignment: assignment as unknown as Link["assignment"] };

// "Put your truck on", boxes from the 2026-11-30 take on truck 683 (the engine's own test replica).
const graph: SimGraph = {
  start: "home",
  screens: {
    home: { img: "sim/home.jpg", w: 800, h: 1226, els: [{ id: "action-button-assets", box: [141, 223, 227, 310], go: "list" }] },
    list: {
      img: "sim/list.jpg", w: 800, h: 1226,
      els: [{ id: "row-683", box: [0, 223, 800, 341], go: "confirm" }, { id: "row-512", box: [0, 411, 800, 497], set: { vehicle: "512" }, go: "home" }],
    },
    confirm: { img: "sim/confirm.jpg", w: 800, h: 1226, els: [{ id: "confirm", box: [21, 1050, 779, 1125], set: { vehicle: "683" }, go: "home" }] },
  },
};
const tasks: SimTask[] = [
  { text: "Put truck 683 on.", goal: { vehicle: "683" }, forbid: [{ key: "vehicle", not: "683", reason: "You confirmed the wrong truck." }] },
  { text: "Put truck 683 on again.", goal: { vehicle: "683" }, forbid: [{ key: "vehicle", not: "683", reason: "You confirmed the wrong truck." }] },
];
const practiceRow = { id: PRACTICE, version_id: VERSION, after_chapter: 0, title: "Put your truck on", graph, tasks, assets_prefix: `${ORG}/${LESSON}/${VERSION}` };
const version = { id: VERSION, lesson_id: LESSON, version_no: 1, duration_ms: DUR, chapters: [{ title: "Whole", startMs: 0 }], renditions: [{ height: 360, path: "p/360.mp4", bytes: 1 }], poster_path: "p/poster.jpg", captions_path: null, serve_count: 3, pass_count: 3 };
const run = (over: Record<string, unknown> = {}) => ({ id: RUN, assignment_id: A_ID, practice_id: PRACTICE, task_no: 0, taps: [], outcome: null, critical: null, started_at: "2026-11-30T11:00:00Z", finished_at: null, ...over });

function world(opts: { watched?: Array<[number, number]>; runs?: unknown[] } = {}) {
  return createSupabaseRecorder({
    tables: {
      training_lessons: [{ id: LESSON, course_id: COURSE, title: "Start of shift", position: 0, retired_at: null }],
      training_versions: [version],
      training_progress: [{ assignment_id: A_ID, version_id: VERSION, watched: opts.watched ?? [[0, DUR]], watched_since: [], position_ms: 0, updated_at: new Date().toISOString() }],
      training_attempts: [],
      // A film with no questions is done once watched; the practice is then the lesson's last step.
      training_questions: [],
      training_practices: [practiceRow],
      training_practice_runs: (q: RecordedQuery) => (q.write?.method === "insert" ? [run({ task_no: (q.write.payload as { task_no: number }).task_no })] : (opts.runs ?? [])),
      training_assignments: [],
    },
    storage: {
      createSignedUrls: (paths: string[]) => ({ data: paths.map((path) => ({ path, signedUrl: `https://signed/${path}` })), error: null }),
    },
  });
}

const tap = (s: string, b: number[]) => ({ kind: "tap" as const, s, x: (b[0]! + b[2]!) / 2, y: (b[1]! + b[3]!) / 2 });
const RIGHT = [tap("home", [141, 223, 227, 310]), tap("list", [0, 223, 800, 341]), tap("confirm", [21, 1050, 779, 1125])];

describe("starting the practice", () => {
  it("opens only once the film is done", async () => {
    const rec = world({ watched: [[0, 20_000]] });
    expect(await startPractice(rec.client, link, VERSION)).toMatchObject({ status: 409, code: "watch_first" });
  });

  it("serves the task, the screens signed, and keeps a run", async () => {
    const rec = world();
    const out = await startPractice(rec.client, link, VERSION);
    expect(out).toMatchObject({ runId: RUN, title: "Put your truck on", task: { goal: { vehicle: "683" } }, inputs: [] });
    if ("refused" in out) throw new Error("refused");
    expect(out.graph.screens.home!.img).toBe(`https://signed/${ORG}/${LESSON}/${VERSION}/sim/home.jpg`);
    expect(rec.writtenRows("training_practice_runs")[0]).toMatchObject({ org_id: ORG, assignment_id: A_ID, practice_id: PRACTICE, taps: [] });
    expectOrgScoped(rec, ORG);
  });

  it("resumes an open run instead of starting a second", async () => {
    const rec = world({ runs: [run({ taps: [RIGHT[0]] })] });
    expect(await startPractice(rec.client, link, VERSION)).toMatchObject({ runId: RUN, inputs: [RIGHT[0]] });
    expect(rec.writtenRows("training_practice_runs")).toEqual([]);
  });

  it("gives the task version served least, so a retry is a different task (D-TR15)", () => {
    expect(nextTask(2, [{ task_no: 0 }], () => 0)).toBe(1);
    expect(nextTask(2, [{ task_no: 0 }, { task_no: 1 }], (n) => n - 1)).toBe(1);
    expect(nextTask(3, [], () => 2)).toBe(2);
  });
});

describe("the server decides", () => {
  it("passes a log that reaches the goal, from its own replay", async () => {
    const rec = world({ runs: [run()] });
    expect(await submitPractice(rec.client, link, RUN, { inputs: RIGHT, finish: false })).toMatchObject({ outcome: "passed", reason: null });
    expect(rec.writtenRows("training_practice_runs")[0]).toMatchObject({ taps: RIGHT, outcome: "passed", critical: null, finished_at: expect.any(String) });
    expectOrgScoped(rec, ORG);
  });

  it("fails the wrong truck at once, naming what went wrong and nothing more", async () => {
    const rec = world({ runs: [run()] });
    const out = await submitPractice(rec.client, link, RUN, { inputs: [tap("home", [141, 223, 227, 310]), tap("list", [0, 411, 800, 497])], finish: false });
    expect(out).toMatchObject({ outcome: "failed", reason: "You confirmed the wrong truck." });
    expect(rec.writtenRows("training_practice_runs")[0]).toMatchObject({ outcome: "failed", critical: "You confirmed the wrong truck." });
  });

  it("keeps an unfinished log open, and fails it only when the driver says they are done", async () => {
    const open = world({ runs: [run()] });
    expect(await submitPractice(open.client, link, RUN, { inputs: RIGHT.slice(0, 1), finish: false })).toMatchObject({ outcome: "open" });
    expect(open.writtenRows("training_practice_runs")[0]).toEqual({ taps: RIGHT.slice(0, 1) });
    const done = world({ runs: [run()] });
    expect(await submitPractice(done.client, link, RUN, { inputs: RIGHT.slice(0, 1), finish: true })).toMatchObject({ outcome: "failed", reason: "The task was not finished." });
  });

  it("does not believe a page that skips screens: taps on a screen not showing are ignored", async () => {
    const rec = world({ runs: [run()] });
    expect(await submitPractice(rec.client, link, RUN, { inputs: [RIGHT[2]!], finish: true })).toMatchObject({ outcome: "failed", reason: "The task was not finished." });
  });

  it("never reopens a finished run", async () => {
    const rec = world({ runs: [run({ outcome: "failed", critical: "x", finished_at: "2026-11-30T11:05:00Z" })] });
    expect(await submitPractice(rec.client, link, RUN, { inputs: RIGHT, finish: true })).toMatchObject({ status: 409, code: "finished" });
  });
});
