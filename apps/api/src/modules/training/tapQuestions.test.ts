import { describe, expect, it } from "vitest";
import type { SimGraph, SimTask } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { answer, startQuiz, type Link } from "./portal.js";
import { addTapQuestion, savePractice, signAssetUpload } from "./practices.js";

/**
 * Tap-the-screen questions (0675, SAMSARA-DRIVER-APP-TRAINING-PLAN §11): the phone gets the screens and
 * never the right area; the server grades where the driver tapped and the first answer counts; a tap
 * question is answered with taps and a choice question with a letter. The office side: screens live in
 * the version's own folder and must be uploaded first, and a practice is checked by the engine's rules.
 */

const ORG = "33333333-3333-4333-8333-333333333333";
const A_ID = "44444444-4444-4444-8444-444444444444";
const COURSE = "55555555-5555-4555-8555-555555555555";
const LESSON = "66666666-6666-4666-8666-666666666666";
const VERSION = "77777777-7777-4777-8777-777777777777";
const ATTEMPT = "88888888-8888-4888-8888-888888888888";
const TAPQ = "99999999-9999-4999-8999-999999999991";
const USER = "11111111-1111-4111-8111-111111111111";
const DUR = 60_000;
const FOLDER = `${ORG}/${LESSON}/${VERSION}`;

const link: Link = {
  orgId: ORG,
  assignment: { id: A_ID, driver_id: "d1", recipient_name: null, recipient_phone: null, course_id: COURSE, lesson_ids: null, due_on: null, link_expires_at: new Date(Date.now() + 86_400_000).toISOString(), last_sent_at: null, last_sent_via: null, first_opened_at: "2026-11-30T10:00:00Z", completed_at: null, revoked_at: null, created_at: "2026-11-30T09:00:00Z" },
};
const tapQuestion = {
  id: TAPQ, version_id: VERSION, chapter: 0, point: 0, kind: "tap", prompt: "Start adding your truck.", choices: [], answer: null,
  steps: [{ img: `${FOLDER}/sim/home.jpg`, w: 800, h: 1226, target: [141, 223, 227, 310], label: "Vehicles" }], why: "Vehicles opens the Assets sheet.",
};
const version = { id: VERSION, lesson_id: LESSON, version_no: 1, state: "ready", duration_ms: DUR, chapters: [{ title: "Whole", startMs: 0 }], renditions: [{ height: 360, path: "p/360.mp4", bytes: 1 }], poster_path: "p/poster.jpg", captions_path: null, serve_count: 3, pass_count: 3 };
const openAttempt = (over: Record<string, unknown> = {}) => ({ id: ATTEMPT, assignment_id: A_ID, version_id: VERSION, served: [{ questionId: TAPQ, order: [] }], answers: null, answered_at: null, taps: null, correct: null, passed: null, missed_chapters: null, started_at: "2026-11-30T11:00:00Z", submitted_at: null, ...over });

function world(attempts: unknown[] = [openAttempt()], storageNames: string[] = ["home.jpg", "list.jpg", "confirm.jpg"]) {
  return createSupabaseRecorder({
    tables: {
      training_lessons: [{ id: LESSON, course_id: COURSE, title: "Start of shift", position: 0, retired_at: null }],
      training_versions: [version],
      training_progress: [{ assignment_id: A_ID, version_id: VERSION, watched: [[0, DUR]], watched_since: [], position_ms: 0, updated_at: new Date().toISOString() }],
      training_attempts: attempts,
      training_questions: (q: RecordedQuery) => (q.write ? [{ id: TAPQ }] : [tapQuestion]),
      training_practices: (q: RecordedQuery) => (q.write ? [{ id: "p1" }] : []),
      training_practice_runs: [],
    },
    storage: {
      createSignedUrls: (paths: string[]) => ({ data: paths.map((path) => ({ path, signedUrl: `https://signed/${path}` })), error: null }),
      list: () => ({ data: storageNames.map((name) => ({ name })), error: null }),
      createSignedUploadUrl: (path: string) => ({ data: { signedUrl: `https://upload/${path}`, token: "t" }, error: null }),
    },
  });
}

describe("a tap question on the driver's phone", () => {
  it("arrives with its screens signed and without its right area", async () => {
    const rec = world();
    const quiz = await startQuiz(rec.client, link, VERSION);
    if ("refused" in quiz) throw new Error(quiz.message);
    expect(quiz.questions).toEqual([{ id: TAPQ, prompt: "Start adding your truck.", kind: "tap", choices: [], steps: [{ imgUrl: `https://signed/${FOLDER}/sim/home.jpg`, w: 800, h: 1226, label: "Vehicles" }] }]);
    expect(JSON.stringify(quiz)).not.toContain("223");
    expectOrgScoped(rec, ORG);
  });

  it("is graded on the server by where the driver tapped", async () => {
    const right = world();
    const r = await answer(right.client, link, { attemptId: ATTEMPT, questionId: TAPQ, taps: [{ x: 184, y: 266 }] });
    expect(r).toMatchObject({ feedback: { right: true, answer: null, why: "Vehicles opens the Assets sheet." }, result: { correct: 1, total: 1, passed: true } });
    expect(right.writtenRows("training_attempts")[0]).toMatchObject({ answers: { [TAPQ]: "tap" }, taps: { [TAPQ]: [{ x: 184, y: 266 }] }, passed: true });

    const wrong = world();
    const w = await answer(wrong.client, link, { attemptId: ATTEMPT, questionId: TAPQ, taps: [{ x: 600, y: 900 }] });
    expect(w).toMatchObject({ feedback: { right: false, answer: null, why: null }, result: { passed: false, missedChapters: [0] } });
    expectOrgScoped(wrong, ORG);
  });

  it("keeps the first taps: a second answer after a miss does not grade the reveal", async () => {
    const rec = world([openAttempt({ answers: { [TAPQ]: "tap" }, taps: { [TAPQ]: [{ x: 600, y: 900 }] }, served: [{ questionId: TAPQ, order: [] }, { questionId: "x", order: [] }] })]);
    await answer(rec.client, link, { attemptId: ATTEMPT, questionId: TAPQ, taps: [{ x: 184, y: 266 }] });
    expect(rec.writtenRows("training_attempts")[0]).toMatchObject({ taps: { [TAPQ]: [{ x: 600, y: 900 }] } });
  });

  it("is answered with taps, one per screen — never with a letter", async () => {
    const rec = world();
    expect(await answer(rec.client, link, { attemptId: ATTEMPT, questionId: TAPQ, choiceId: "a" })).toMatchObject({ status: 422, code: "wrong_kind" });
    expect(await answer(rec.client, link, { attemptId: ATTEMPT, questionId: TAPQ, taps: [{ x: 1, y: 1 }, { x: 2, y: 2 }] })).toMatchObject({ status: 422, code: "wrong_steps" });
    expect(rec.writtenRows("training_attempts")).toEqual([]);
  });
});

describe("the office loads them from a take", () => {
  const graph: SimGraph = {
    start: "home",
    screens: {
      home: { img: "sim/home.jpg", w: 800, h: 1226, els: [{ id: "assets", box: [141, 223, 227, 310], go: "list" }] },
      list: { img: "sim/list.jpg", w: 800, h: 1226, els: [{ id: "row-683", box: [0, 223, 800, 341], go: "confirm" }] },
      confirm: { img: "sim/confirm.jpg", w: 800, h: 1226, els: [{ id: "confirm", box: [21, 1050, 779, 1125], set: { vehicle: "683" }, go: "home" }] },
    },
  };
  const tasks: SimTask[] = [{ text: "Put 683 on.", goal: { vehicle: "683" } }, { text: "Put 683 on again.", goal: { vehicle: "683" } }];

  it("signs a screen upload into the version's own folder, and only a screen", async () => {
    const rec = world();
    expect(await signAssetUpload(rec.client, ORG, VERSION, "sim/home.jpg", 30_000)).toMatchObject({ path: "sim/home.jpg", uploadUrl: `https://upload/${FOLDER}/sim/home.jpg` });
    expect(await signAssetUpload(rec.client, ORG, VERSION, "../other/home.jpg", 30_000)).toMatchObject({ status: 422, code: "asset_name" });
    expect(await signAssetUpload(rec.client, ORG, VERSION, "sim/clip.mp4", 30_000)).toMatchObject({ status: 422 });
    expect(await signAssetUpload(rec.client, ORG, VERSION, "sim/huge.jpg", 2_000_000)).toMatchObject({ status: 422, code: "asset_size" });
    expectOrgScoped(rec, ORG);
  });

  it("stores a tap question with its screen inside the version's folder, once the screen is uploaded", async () => {
    const rec = world();
    const q = { kind: "tap" as const, chapter: 0, point: 0, prompt: "Start adding your truck.", why: "Vehicles opens Assets.", steps: [{ img: "sim/home.jpg", w: 800, h: 1226, target: [141, 223, 227, 310] as [number, number, number, number] }] };
    expect(await addTapQuestion(rec.client, ORG, USER, VERSION, q)).toEqual({ id: TAPQ });
    expect(rec.writtenRows("training_questions")[0]).toMatchObject({ org_id: ORG, kind: "tap", choices: [], answer: null, steps: [{ img: `${FOLDER}/sim/home.jpg` }] });
    const missing = world([], []);
    expect(await addTapQuestion(missing.client, ORG, USER, VERSION, q)).toMatchObject({ status: 422, code: "asset_missing" });
  });

  it("stores a practice the engine can play, and names what is wrong with one it cannot", async () => {
    const rec = world();
    expect(await savePractice(rec.client, ORG, USER, VERSION, { afterChapter: 0, title: "Put your truck on", graph, tasks, sourceAppVersion: "2643.101.566665" })).toEqual({ id: "p1" });
    expect(rec.writtenRows("training_practices")[0]).toMatchObject({ org_id: ORG, version_id: VERSION, assets_prefix: FOLDER, source_app_version: "2643.101.566665" });

    const lost = { ...graph, screens: { ...graph.screens, orphan: { img: "sim/home.jpg", w: 800, h: 1226, els: [] } } };
    expect(await savePractice(world().client, ORG, USER, VERSION, { afterChapter: 0, title: "Put your truck on", graph: lost, tasks })).toMatchObject({ status: 422, message: expect.stringContaining('screen "orphan" cannot be reached') });
    expect(await savePractice(world([], ["home.jpg"]).client, ORG, USER, VERSION, { afterChapter: 0, title: "Put your truck on", graph, tasks })).toMatchObject({ status: 422, code: "asset_missing" });
    expectOrgScoped(rec, ORG);
  });
});
