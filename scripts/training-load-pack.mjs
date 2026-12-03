#!/usr/bin/env node
/**
 * Load Samsara Driver course packs — a film, its multiple-choice AND tap-the-screen questions, the captured
 * screens those use, and the lesson's practice — into a carrier's Safety › Training, through the same office
 * API the page uses (SAMSARA-DRIVER-APP-TRAINING-PLAN §11.3 / §11.7 S4). Every check the API makes
 * (`checkQuestion`, `graphProblems`, `publishBlockers`, missing screens, the audit rows) applies here too;
 * nothing is written to a table directly.
 *
 * A pack is a folder the authoring tools write in the videos workspace, never in this repo (it is public;
 * the screens are a third party's app):
 *
 *   <pack>/pack.json   { course: {title, description}, lesson: {title}, film, chapters: [{title, startMs}],
 *                        questions: [{kind:"mc", chapter, point, prompt, choices, answerIndex, why}
 *                                  | {kind:"tap", chapter, point, prompt, steps:[{img:"sim/…", w, h, target}], why}],
 *                        practice?: "practice.json", sourceAppVersion? }
 *   <pack>/sim/*.jpg   every screen a question or the practice names
 *
 * Idempotent like `training-load.mjs`: a course, film, upload, screen or question already there is reused, so
 * a run that stops half way is run again. A published cut is never edited (0678's triggers freeze it too).
 *
 *   node scripts/training-load-pack.mjs --check <pack> [<pack>…]
 *   TRAINING_LOAD_EMAIL=… TRAINING_LOAD_PASSWORD=… node scripts/training-load-pack.mjs --target staging [--publish] <pack>…
 *   TRAINING_LOAD_EMAIL=you@… node scripts/training-load-pack.mjs --target production --yes-production --samsara-ok --publish <pack>…
 *   … add --prepare-again to make an unpublished film's phone copies again with the current encode
 *   … add --new-film to upload the pack's film as a NEW version of a lesson whose unpublished cut is an older film
 *   … add --link-to "Name,+1 312 555 0188" to get a test link to the course after it is published
 *
 * `--samsara-ok` is plan §11.6's gate (Q-ST15): the packs show Samsara's own app screens, so production needs
 * the carrier's confirmation that it may — the owner, as the org's Samsara admin, gave it on 2026-12-01
 * (D-ST15). The flag is still asked on every production run, so a staging command edited by one word cannot
 * put screens there by accident.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, resolve } from "node:path";
import { catalogueOf, connect, putSigned, resolveTarget, waitAllReady } from "./lib/training-api.mjs";
// The engine the API and the driver's page play by, so a practice the API would refuse fails here, offline.
// `sim.ts` imports nothing; Node strips its types (Node >= 22.18, the repo's floor is 22).
import { graphProblems } from "../packages/shared/src/training/sim.ts";
// Imports nothing either: the API's own chapter rule (in order, at least 5 s apart, at most 20).
import { checkChapters } from "../packages/shared/src/training/watching.ts";

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};
const valued = new Set(["--target", "--link-to"]);
const packDirs = args.filter((a, i) => !a.startsWith("--") && !valued.has(args[i - 1])).map((p) => resolve(p));

/** The segment rule (`publishBlockers`, D-TR14/D-TR15), checked before any network call. */
const SEGMENT_POINTS = 3;
const POINT_VERSIONS = 2;
const CONTENT = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };

function readPack(dir) {
  const p = JSON.parse(readFileSync(join(dir, "pack.json"), "utf8"));
  const film = isAbsolute(p.film) ? p.film : join(dir, p.film);
  const practice = p.practice ? JSON.parse(readFileSync(join(dir, p.practice), "utf8")) : null;
  const problems = [];
  if (!existsSync(film)) problems.push(`film missing: ${film}`);
  if (!p.course?.title || !p.lesson?.title) problems.push("course.title and lesson.title are required");
  if (!Array.isArray(p.chapters) || p.chapters.length < 2) problems.push("chapters: at least one segment and the closing");
  // The film's length is known only once the server has prepared it; `load` checks the last chapter
  // against it. Everything else the PATCH would refuse is caught here, before an upload: on 2026-12-02 an
  // "Opening" chapter 3.2 s before the first segment passed this check and all six lessons stopped at 422.
  else {
    const wrong = checkChapters(p.chapters, Number.MAX_SAFE_INTEGER);
    if (wrong) problems.push(`chapters: ${wrong}`);
  }
  const images = new Set();
  for (const q of p.questions ?? []) {
    if (q.kind !== "mc" && q.kind !== "tap") problems.push(`"${q.prompt}": kind must be mc or tap`);
    if (q.chapter >= p.chapters.length) problems.push(`"${q.prompt}": chapter ${q.chapter} does not exist`);
    if (q.kind === "mc" && !(q.answerIndex >= 0 && q.answerIndex < (q.choices ?? []).length)) problems.push(`"${q.prompt}": answerIndex outside its choices`);
    for (const st of q.kind === "tap" ? q.steps : []) {
      images.add(st.img);
      const [x1, y1, x2, y2] = st.target;
      if (!(x2 > x1 && y2 > y1 && x2 <= st.w && y2 <= st.h)) problems.push(`"${q.prompt}": right area outside ${st.img}`);
    }
  }
  for (const s of Object.values(practice?.graph.screens ?? {})) {
    images.add(s.img);
    for (const v of s.variants ?? []) images.add(v.img);
  }
  for (const img of images) {
    const f = join(dir, img);
    if (!existsSync(f)) problems.push(`screen missing: ${img}`);
    else if (statSync(f).size > 1024 * 1024) problems.push(`screen over 1 MB: ${img}`);
  }
  for (const c of new Set((p.questions ?? []).map((q) => q.chapter))) {
    const mine = p.questions.filter((q) => q.chapter === c);
    const points = [...new Set(mine.map((q) => q.point))];
    if (points.length !== SEGMENT_POINTS) problems.push(`chapter ${c} tests ${points.length} points; each stop asks exactly ${SEGMENT_POINTS}`);
    for (const pt of points) if (mine.filter((q) => q.point === pt).length < POINT_VERSIONS) problems.push(`chapter ${c}, point ${pt + 1} has one version`);
  }
  if (practice) {
    if (practice.afterChapter >= p.chapters.length) problems.push(`practice follows chapter ${practice.afterChapter}, which does not exist`);
    for (const x of graphProblems(practice.graph, practice.tasks)) problems.push(`practice: ${x}`);
  }
  return { dir, ...p, film, practice, images: [...images], problems };
}

if (!packDirs.length) {
  console.error("Name at least one pack folder.");
  process.exit(2);
}
const packs = packDirs.map(readPack);
for (const p of packs) {
  const mc = p.questions.filter((q) => q.kind === "mc").length;
  console.log(`${p.lesson.title}: ${p.questions.length} questions (${mc} choice, ${p.questions.length - mc} tap), ${p.images.length} screens, practice ${p.practice ? `"${p.practice.title}" (${p.practice.tasks.length} tasks)` : "none"}`);
  for (const x of p.problems) console.log(`  ✗ ${x}`);
}
if (packs.some((p) => p.problems.length)) process.exit(1);
if (new Set(packs.map((p) => p.course.title)).size !== 1) {
  console.error("All packs of one run belong to one course.");
  process.exit(2);
}
if (flag("--check")) process.exit(0);

const targetName = opt("--target") ?? "";
const isProduction = targetName === "production";
if (isProduction && !(flag("--yes-production") && flag("--samsara-ok"))) {
  console.error("Production needs --yes-production and --samsara-ok (plan §11.6): this publishes Samsara's screens to real drivers.");
  process.exit(2);
}
const target = resolveTarget(targetName);
const { api, signOut } = await connect({ target, targetName, isProduction });
const { catalogue, ensureCourse, ensureLesson, versionOf } = catalogueOf(api);

/**
 * `--new-film` (2026-12-03): the re-recorded films replace cuts that were loaded on 2026-12-02 and never
 * published. Such a cut is `ready`, and `versionOf` prefers a ready cut, so the loader kept the old film and
 * only topped up its questions; and only a PUBLISHED cut can be withdrawn (`withdrawVersion`). So the new
 * film goes up as the lesson's next version, and the version it made is remembered beside the pack, in
 * `.uploaded.json`, keyed by target and by the film's sha256: a rerun finds that version again instead of
 * uploading twice, and a film changed since makes another. The old unpublished cut stays as it was — no
 * driver can be sent an unpublished cut, and publishing the new one is what the office acts on.
 */
const NEW_FILM = flag("--new-film");
const sentFile = (p) => join(p.dir, ".uploaded.json");
const shaOf = (bytes) => createHash("sha256").update(bytes).digest("hex");
const readSent = (p) => (existsSync(sentFile(p)) ? JSON.parse(readFileSync(sentFile(p), "utf8")) : {});
function remember(p, versionId, sha256) {
  writeFileSync(sentFile(p), JSON.stringify({ ...readSent(p), [targetName]: { sha256, versionId } }, null, 2) + "\n");
}
async function versionFor(lessonId, p) {
  if (!NEW_FILM) return versionOf(lessonId);
  const sent = readSent(p)[targetName];
  if (!sent || sent.sha256 !== shaOf(readFileSync(p.film))) return null;
  for (const c of await catalogue())
    for (const l of c.lessons)
      if (l.id === lessonId) return l.versions.find((v) => v.id === sent.versionId && v.state !== "withdrawn" && v.state !== "failed") ?? null;
  return null;
}

async function ensureUpload(lessonId, p) {
  const have = await versionFor(lessonId, p);
  // A draft is an upload that was never confirmed; it is replaced, never confirmed (see training-load.mjs).
  if (have && have.state !== "draft") return;
  const bytes = readFileSync(p.film);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const place = await api("/uploads", { method: "POST", body: { lessonId, fileName: basename(p.film), bytes: bytes.length, sha256 } });
  const put = await putSigned(place.uploadUrl, bytes, basename(p.film), "video/mp4");
  if (!put.ok) throw new Error(`${basename(p.film)} did not upload: ${put.status} ${(await put.text()).slice(0, 200)}`);
  if (NEW_FILM) remember(p, place.versionId, sha256);
  await api(`/versions/${place.versionId}/uploaded`, { method: "POST" });
  console.log(`  ${p.lesson.title}: uploaded ${basename(p.film)} (${(bytes.length / 1e6).toFixed(1)} MB); preparing for phones`);
}

async function load(p, lessonId) {
  console.log(`Lesson ${p.lesson.title}`);
  const v = await versionFor(lessonId, p);
  if (v.state === "published") {
    console.log(`  already published (${v.questionCount} questions) — left as it is`);
    return;
  }
  if (p.chapters.at(-1).startMs >= v.durationMs) throw new Error(`the last chapter at ${p.chapters.at(-1).startMs} ms is past the film's ${v.durationMs} ms`);
  if (JSON.stringify(v.chapters) !== JSON.stringify(p.chapters)) {
    await api(`/versions/${v.id}`, { method: "PATCH", body: { chapters: p.chapters } });
    console.log(`  chapters: ${p.chapters.map((c) => `${c.title} ${Math.round(c.startMs / 1000)}s`).join(" · ")}`);
  }
  // Screens first: the API refuses a question or practice that names a screen not yet uploaded.
  // `upsert` signing makes a second upload of the same name a replacement, so a rerun is safe.
  for (const img of p.images) {
    const bytes = readFileSync(join(p.dir, img));
    const place = await api(`/versions/${v.id}/sim-assets`, { method: "POST", body: { name: img, bytes: bytes.length } });
    const put = await putSigned(place.uploadUrl, bytes, img, CONTENT[img.split(".").pop().toLowerCase()]);
    if (!put.ok) throw new Error(`${img} did not upload: ${put.status} ${(await put.text()).slice(0, 200)}`);
  }
  console.log(`  screens: ${p.images.length} uploaded`);
  const key = (q) => `${q.chapter}|${q.point}|${q.prompt.trim()}`;
  const have = new Set((await api(`/versions/${v.id}/questions`)).questions.map(key));
  let added = 0;
  for (const q of p.questions) {
    if (have.has(key(q))) continue;
    if (q.kind === "tap") await api(`/versions/${v.id}/tap-questions`, { method: "POST", body: q });
    else {
      const { kind: _kind, ...mc } = q;
      await api(`/versions/${v.id}/questions`, { method: "POST", body: mc });
    }
    added++;
  }
  console.log(`  questions: ${added} added, ${p.questions.length - added} already there`);
  if (p.practice) {
    await api(`/versions/${v.id}/practice`, { method: "PUT", body: { ...p.practice, ...(p.sourceAppVersion ? { sourceAppVersion: p.sourceAppVersion } : {}) } });
    console.log(`  practice "${p.practice.title}": saved`);
  }
  if (flag("--publish")) {
    const out = await api(`/versions/${v.id}/publish`, { method: "POST" });
    console.log(`  published${out.withdrew ? " (withdrew the older cut)" : ""}`);
  }
}

let failed = 0;
try {
  const courseId = await ensureCourse(packs[0].course);
  const lessons = [];
  for (const p of packs) {
    const lessonId = await ensureLesson(courseId, p.lesson.title);
    await ensureUpload(lessonId, p);
    lessons.push({ p, lessonId, label: p.lesson.title });
  }
  // `--prepare-again`: a film prepared before the 2026-12-02 encode (sized by height, softer) is made again
  // from the upload it has. Unpublished only — the API refuses a published one, as drivers saw it.
  if (flag("--prepare-again")) {
    for (const { lessonId, label } of lessons) {
      const v = await versionFor(lessonId, lessons.find((x) => x.lessonId === lessonId).p);
      if (v?.state !== "ready") continue;
      await api(`/versions/${v.id}/prepare-again`, { method: "POST" });
      console.log(`  ${label}: preparing again`);
    }
  }
  await waitAllReady(api, (id) => versionFor(id, lessons.find((x) => x.lessonId === id).p), lessons);
  for (const { p, lessonId } of lessons) {
    try {
      await load(p, lessonId);
    } catch (e) {
      failed++;
      console.error(`  ✗ ${e.message}`);
    }
  }
  // `--link-to "Name,phone"`: the office's "send by phone number" (0663) with no texting agreement, so the
  // link comes back to copy (D-TR11) — how the owner walks the published course as a driver would.
  const to = opt("--link-to");
  if (to && !failed) {
    const [name, phone] = to.split(",").map((x) => x.trim());
    const out = (await api("/assignments/phone", { method: "POST", body: { name, phone, courseId, textsAgreed: false } })).sent;
    console.log(out.link ? `Test link for ${name}: ${out.link}` : `Sent to ${name} by ${out.via}${out.detail ? ` (${out.detail})` : ""}`);
  }
} catch (e) {
  failed = packs.length;
  console.error(`✗ ${e.message}`);
} finally {
  await signOut();
}
console.log(failed ? `${failed} lesson(s) not finished — fix and run again; done steps are skipped.` : "All lessons loaded.");
process.exit(failed ? 1 : 0);
