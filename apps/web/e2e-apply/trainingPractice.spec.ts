import { expect, test, type Page } from "@playwright/test";
import { ORIGIN, STORAGE_ORIGIN } from "./stubApi";

/**
 * Tap-the-screen questions and the practice step on the driver's training link (0678,
 * SAMSARA-DRIVER-APP-TRAINING-PLAN §11.4), the BUILT page against a stubbed API.
 *
 * What only a browser shows:
 * · a tap is sent in the CAPTURED screen's own pixels, whatever the phone's size — that is what the
 *   server grades, so a 390-px phone and an 800-px tablet answer the same;
 * · a tap question walks its screens one at a time and says nothing on the phone about right or wrong;
 * · the practice is a working replica: taps move between screens, the phone's own keyboard types into a
 *   search, and the whole log goes to the server, which gives the verdict;
 * · a critical error stops the practice at once and shows the reason only;
 * · with no signal the log waits on the phone, and opening the link again resumes it.
 *
 * The screens here are blank stand-ins: real captures are company material of a third party's app and
 * never go in this repository (it is public); only their geometry matters to the page.
 */

const TOKEN = "e2eTrainingTaps_0123-abc";
const V1 = "11111111-1111-4111-8111-111111111111";
const ATTEMPT = "33333333-3333-4333-8333-333333333333";
const TAPQ = "44444444-4444-4444-8444-444444444441";
const RUN = "55555555-5555-4555-8555-555555555555";
const W = 800;
const H = 1226;
const img = (n: string) => `${STORAGE_ORIGIN}/storage/v1/object/sign/training-media/sim/${n}.png?token=t`;

const graph = {
  start: "home",
  screens: {
    home: { img: img("home"), w: W, h: H, els: [{ id: "action-button-assets", box: [141, 223, 227, 310], label: "Vehicles", go: "list" }] },
    list: {
      img: img("list"), w: W, h: H,
      els: [
        { id: "search", box: [69, 77, 758, 142], label: "Search", input: { field: "search", on: { "683": "found" } } },
        { id: "row-512", box: [0, 411, 800, 497], label: "512", set: { vehicle: "512" }, go: "home" },
      ],
    },
    found: { img: img("found"), w: W, h: H, els: [{ id: "row-683", box: [0, 223, 800, 341], label: "683", go: "confirm" }] },
    confirm: { img: img("confirm"), w: W, h: H, els: [{ id: "confirm", box: [21, 1050, 779, 1125], label: "Confirm", set: { vehicle: "683" }, go: "home" }] },
  },
};
const task = { text: "You're taking truck 683 today. Put it on Samsara.", goal: { vehicle: "683" }, forbid: [{ key: "vehicle", not: "683", reason: "You confirmed the wrong truck." }] };

interface Stub {
  status: "quiz" | "practice" | "passed";
  answers: Array<{ questionId: string; taps?: Array<{ x: number; y: number }> }>;
  logs: Array<{ inputs: Array<Record<string, unknown>>; finish: boolean }>;
  /** What the stub's "server" decides; the real one replays the log. */
  verdict: "passed" | "failed" | "open";
  offline: boolean;
  /** The run's log as the server last kept it (a resumed run is served with it). */
  kept: Array<Record<string, unknown>>;
}

async function stubPractice(page: Page, status: Stub["status"]): Promise<Stub> {
  const stub: Stub = { status, answers: [], logs: [], verdict: "passed", offline: false, kept: [] };
  const base = `/api/public/training/${TOKEN}`;
  await page.route((url) => url.origin !== ORIGIN && url.origin !== STORAGE_ORIGIN, (route) => route.abort("blockedbyclient"));
  // A 1×1 PNG: the page sizes each screen from the captured w × h, never from the image file.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  await page.route(`${STORAGE_ORIGIN}/**`, (route) => route.fulfill({ status: 200, contentType: "image/png", body: png }));
  await page.route(`${ORIGIN}/api/public/training/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    const json = (body: unknown, code = 200) => route.fulfill({ status: code, contentType: "application/json", body: JSON.stringify(body) });
    if (path === base) {
      return json({
        carrier: "Silvicom Inc", firstName: "Dana", courseTitle: "Samsara Course", dueOn: null, complete: stub.status === "passed",
        lessons: [{ lessonId: V1, versionId: V1, title: "Start of shift", durationMs: 8000, posterUrl: img("poster"), status: stub.status, positionMs: 0 }],
      });
    }
    if (path === `${base}/films/${V1}`) {
      return json({
        versionId: V1, title: "Start of shift", durationMs: 8000, posterUrl: img("poster"), captionsUrl: null, positionMs: 8000,
        watched: [[0, 8000]], status: stub.status, chapters: [{ title: "Your truck", startMs: 0 }],
        renditions: [{ height: 360, url: `${STORAGE_ORIGIN}/storage/v1/object/sign/training-media/${V1}/360.mp4?token=t`, bytes: 10_000 }],
        rewatch: [], stop: stub.status === "quiz" ? { chapter: 0, title: "Your truck", startMs: 0, endMs: 8000 } : null,
      });
    }
    if (path === `${base}/films/${V1}/quiz`) {
      return json({
        attemptId: ATTEMPT, chapter: 0, chapterTitle: "Your truck", answered: {},
        questions: [{
          id: TAPQ, prompt: "Your truck is 683. Select it, then confirm.", kind: "tap", choices: [],
          steps: [{ imgUrl: img("found"), w: W, h: H, label: "Select Vehicle" }, { imgUrl: img("confirm"), w: W, h: H, label: "Confirm Vehicle Selection" }],
        }],
      });
    }
    if (path === `${base}/answers`) {
      const a = req.postDataJSON() as Stub["answers"][number];
      stub.answers.push(a);
      stub.status = "practice";
      return json({ feedback: { right: true, answer: null, why: "Check the number, then confirm.", chapter: 0 }, result: { correct: 1, total: 1, passed: true, missedChapters: [] } });
    }
    if (path === `${base}/films/${V1}/practice`) {
      return json({ runId: RUN, title: "Put your truck on", task, graph, inputs: stub.kept });
    }
    if (path === `${base}/practice-runs/${RUN}`) {
      if (stub.offline) return route.abort("internetdisconnected");
      const body = req.postDataJSON() as Stub["logs"][number];
      stub.logs.push(body);
      stub.kept = body.inputs;
      const ended = body.finish || stub.verdict !== "open";
      const last = body.inputs.at(-1) as { kind?: string; s?: string } | undefined;
      // The stub decides on the LAST input as the real replay would: the confirm tap ends it, the 512 row fails it.
      const goal = last?.s === "confirm";
      const wrong = last?.s === "list" && (last as { y?: number }).y! > 400;
      if (!body.finish && !goal && !wrong) return json({ outcome: "open", reason: null, status: "practice" });
      void ended;
      if (wrong) return json({ outcome: "failed", reason: "You confirmed the wrong truck.", status: "practice" });
      if (goal) {
        stub.status = "passed";
        return json({ outcome: "passed", reason: null, status: "passed" });
      }
      return json({ outcome: "failed", reason: "The task was not finished.", status: "practice" });
    }
    return json({ error: { code: "e2e_unstubbed", message: path } }, 503);
  });
  return stub;
}

const byTest = (page: Page, t: string) => page.locator(`[data-test="${t}"]`);
/** Tap the CENTRE of a box given in captured-screen pixels, on whatever size the phone draws it. */
async function tapBox(page: Page, box: number[]): Promise<void> {
  const frame = page.locator(".shot").last();
  const r = (await frame.boundingBox())!;
  await page.mouse.click(r.x + (((box[0]! + box[2]!) / 2) / W) * r.width, r.y + (((box[1]! + box[3]!) / 2) / H) * r.height);
}

test.use({ viewport: { width: 390, height: 844 } });

test("a tap question walks its screens and sends each tap in the captured screen's pixels", async ({ page }) => {
  const stub = await stubPractice(page, "quiz");
  await page.goto(`/t/${TOKEN}`);
  await page.getByRole("button", { name: /Start of shift/ }).click();
  await expect(page.getByRole("heading", { name: "Your truck is 683. Select it, then confirm." })).toBeVisible();
  await expect(byTest(page, "tap-step")).toHaveText("Screen 1 of 2");
  await tapBox(page, [0, 223, 800, 341]);
  await expect(byTest(page, "tap-step")).toHaveText("Screen 2 of 2");
  await tapBox(page, [21, 1050, 779, 1125]);
  await expect(byTest(page, "why")).toContainText("Check the number, then confirm.");
  const taps = stub.answers[0]!.taps!;
  expect(taps).toHaveLength(2);
  // A 390-px phone, an 800-px capture: the tap still lands on the row and the button in capture pixels.
  expect(taps[0]!.x).toBeGreaterThan(380);
  expect(taps[0]!.x).toBeLessThan(420);
  expect(taps[0]!.y).toBeGreaterThan(223);
  expect(taps[0]!.y).toBeLessThan(341);
  expect(taps[1]!.y).toBeGreaterThan(1050);
  expect(taps[1]!.y).toBeLessThan(1125);
});

test("the practice is a working replica; the server's verdict ends it", async ({ page }) => {
  const stub = await stubPractice(page, "practice");
  await page.goto(`/t/${TOKEN}`);
  await page.getByRole("button", { name: /Start of shift/ }).click();
  await expect(byTest(page, "task")).toHaveText(task.text);
  await tapBox(page, [141, 223, 227, 310]); // Vehicles
  await tapBox(page, [69, 77, 758, 142]); // the search field: the phone's keyboard
  await page.getByRole("textbox", { name: "Search" }).fill("683");
  await tapBox(page, [0, 223, 800, 341]); // 683
  await tapBox(page, [21, 1050, 779, 1125]); // Confirm
  await expect(byTest(page, "practice-verdict")).toHaveText("✓ Done");
  const last = stub.logs.at(-1)!;
  expect(last.finish).toBe(true);
  expect(last.inputs.map((i) => `${i.kind}:${i.s}`)).toEqual(["tap:home", "tap:list", "type:list", "tap:found", "tap:confirm"]);
});

test("a critical error stops the practice and shows the reason, nothing more", async ({ page }) => {
  const stub = await stubPractice(page, "practice");
  stub.verdict = "open";
  await page.goto(`/t/${TOKEN}`);
  await page.getByRole("button", { name: /Start of shift/ }).click();
  await tapBox(page, [141, 223, 227, 310]);
  await tapBox(page, [0, 411, 800, 497]); // truck 512
  await expect(byTest(page, "practice-verdict")).toHaveText("Not yet");
  await expect(byTest(page, "practice-reason")).toHaveText("You confirmed the wrong truck.");
  // No reveal (D-TR15, D-ST13): the verdict names what went wrong, never the truck that was right.
  await expect(page.locator("main")).not.toContainText("683");
  await expect(byTest(page, "practice-next")).toHaveText("Try a new task");
});

test("with no signal the log waits on the phone, and the link picks it up again", async ({ page }) => {
  const stub = await stubPractice(page, "practice");
  stub.offline = true;
  await page.goto(`/t/${TOKEN}`);
  await page.getByRole("button", { name: /Start of shift/ }).click();
  await tapBox(page, [141, 223, 227, 310]); // Vehicles, with no signal
  const saved = await page.evaluate((k) => localStorage.getItem(k), `training:${TOKEN}:practice:${RUN}`);
  expect(JSON.parse(saved!).inputs).toEqual([expect.objectContaining({ kind: "tap", s: "home" })]);
  stub.offline = false;
  await page.reload();
  await page.getByRole("button", { name: /Start of shift/ }).click();
  // Resumed on the list screen: the search field is where the next tap goes.
  await tapBox(page, [69, 77, 758, 142]);
  await expect(page.getByRole("textbox", { name: "Search" })).toBeVisible();
});
