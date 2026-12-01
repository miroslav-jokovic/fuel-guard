#!/usr/bin/env node
/**
 * Load the first five safety films and their 84 questions (SEGMENT-QUIZ-2026-11-25.md §5–§6) into a
 * carrier's Safety › Training, through the same office API the page uses — so every check the page's
 * forms get (`checkChapters`, `checkQuestion`, `publishBlockers`, the audit rows) is applied here too,
 * and nothing is written to a table directly.
 *
 * Why a script and not the page: §5 is 84 questions, each a form of a prompt, four answers, a reason, a
 * chapter and a point. Typed by hand, one slip leaves a stop asking the wrong right answer; read from the
 * document, the document is what drivers get (`scripts/lib/training-bank.mjs`).
 *
 * Idempotent: a course, film, upload or question that is already there is reused, so a run that stops
 * half way is simply run again. A published cut is never edited (0648's triggers freeze it); a changed
 * question after publishing means a new cut, uploaded on the page.
 *
 *   node scripts/training-load.mjs --check                 parse and check the bank only, no network
 *   TRAINING_LOAD_EMAIL=… TRAINING_LOAD_PASSWORD=… \
 *   node scripts/training-load.mjs --target staging [--publish] [--films 1,2]
 *
 *   TRAINING_LOAD_EMAIL=you@… node scripts/training-load.mjs --target production --yes-production --publish
 *
 * Production (D-TR18, owner 2026-11-27: a pilot with real drivers, the safety review of all 84 done in
 * production, corrections as new cuts) needs `--yes-production` as well as the target, so a staging
 * command edited by one word cannot write there. Run it in a Terminal, by the member who signs in: it
 * asks for the password and, for an office account, the 6-digit code it emails, with typing hidden,
 * so neither sits in shell history, a file or a chat. On staging the password may come from the
 * environment instead (a test member's, from the Keychain).
 */
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { chaptersOf, parseBank, questionsOf } from "./lib/training-bank.mjs";
import { catalogueOf, connect, putSigned, resolveTarget, waitAllReady } from "./lib/training-api.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const BANK = join(ROOT, "docs/plans/training/SEGMENT-QUIZ-2026-11-25.md");
/** The approved cuts (SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS §1). Company material: never in the repo. */
const FILMS_DIR = process.env.TRAINING_FILMS_DIR ?? join(homedir(), "Projects/Silvicom-360-Videos/output/Locked");
const FILE_OF = {
  1: "FILM-01-FOLLOWING-TOO-CLOSE-v13.mp4",
  2: "FILM-02-EYES-UP-v3.mp4",
  3: "FILM-03-BOXED-IN-v2.mp4",
  4: "FILM-04-FOUR-TIMES-v4.mp4",
  5: "FILM-05-PLAIN-SIGHT-v10.mp4",
};
const COURSE = { title: "Defensive driving, Act I", description: "Five short films: space, vision, position, speed, being seen. Three questions after each part." };
const filmTitle = (f) => `${String(f.no).padStart(2, "0")} ${f.title}`;

const args = process.argv.slice(2);
const flag = (n) => args.includes(n);
const opt = (n) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};

const films = parseBank(readFileSync(BANK, "utf8"));
const only = opt("--films")?.split(",").map(Number);
const chosen = only ? films.filter((f) => only.includes(f.no)) : films;
console.log(`Bank: ${films.length} films, ${films.reduce((n, f) => n + questionsOf(f).length, 0)} questions; loading ${chosen.map((f) => f.no).join(", ")}.`);
if (flag("--check")) process.exit(0);

const targetName = opt("--target") ?? "";
const isProduction = targetName === "production";
if (isProduction && !flag("--yes-production")) {
  console.error("Production needs --yes-production as well: this publishes films real drivers are sent.");
  process.exit(2);
}
const target = resolveTarget(targetName);
for (const f of chosen) statSync(join(FILMS_DIR, FILE_OF[f.no]));
const { api, signOut } = await connect({ target, targetName, isProduction });
const { ensureCourse: ensureCourseOf, ensureLesson: ensureLessonOf, versionOf } = catalogueOf(api);

const ensureCourse = () => ensureCourseOf(COURSE);
const ensureLesson = (courseId, f) => ensureLessonOf(courseId, filmTitle(f));

async function upload(lessonId, f) {
  const path = join(FILMS_DIR, FILE_OF[f.no]);
  const bytes = readFileSync(path);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const place = await api("/uploads", { method: "POST", body: { lessonId, fileName: basename(path), bytes: bytes.length, sha256 } });
  const put = await putFilm(place.uploadUrl, bytes, basename(path));
  if (!put.ok) throw new Error(`${basename(path)} did not upload: ${put.status} ${(await put.text()).slice(0, 200)}`);
  await api(`/versions/${place.versionId}/uploaded`, { method: "POST" });
  console.log(`  ${filmTitle(f)}: uploaded ${basename(path)} (${(bytes.length / 1e6).toFixed(1)} MB); preparing for phones`);
}

const putFilm = (url, bytes, name) => putSigned(url, bytes, name, "video/mp4");

async function ensureUpload(lessonId, f) {
  const have = await versionOf(lessonId);
  // ⚠ A draft is an upload that was given a place but never confirmed (a run stopped mid-PUT). It is NOT
  // confirmed here: `/uploaded` does not look for the bytes, so confirming a draft whose PUT failed queues a
  // conversion of nothing, which fails and leaves the film with no live version. A new upload is started
  // instead; the old draft stays a draft, which drivers never see.
  if (!have || have.state === "draft") await upload(lessonId, f);
}

async function load(f, lessonId) {
  console.log(`Film ${filmTitle(f)}`);
  const v = await versionOf(lessonId);
  const versionId = v.id;
  if (v.state === "published") {
    console.log(`  already published (${v.questionCount} questions) — left as it is`);
    return;
  }
  const chapters = chaptersOf(f);
  if (chapters[chapters.length - 1].startMs >= v.durationMs) throw new Error(`Closing at ${chapters.at(-1).startMs} ms is past the film's ${v.durationMs} ms`);
  if (JSON.stringify(v.chapters) !== JSON.stringify(chapters)) {
    await api(`/versions/${versionId}`, { method: "PATCH", body: { chapters } });
    console.log(`  chapters: ${chapters.map((c) => `${c.title} ${Math.round(c.startMs / 1000)}s`).join(" · ")}`);
  }
  const existing = (await api(`/versions/${versionId}/questions`)).questions;
  const key = (q) => `${q.chapter}|${q.point}|${q.prompt.trim()}`;
  const have = new Set(existing.map(key));
  let added = 0;
  for (const q of questionsOf(f)) {
    if (have.has(key(q))) continue;
    await api(`/versions/${versionId}/questions`, { method: "POST", body: q });
    added++;
  }
  console.log(`  questions: ${added} added, ${questionsOf(f).length - added} already there`);
  if (flag("--publish")) {
    const out = await api(`/versions/${versionId}/publish`, { method: "POST" });
    console.log(`  published${out.withdrew ? " (withdrew the older cut)" : ""}`);
  }
}

let failed = 0;
try {
  const courseId = await ensureCourse();
  const lessons = [];
  for (const f of chosen) {
    const lessonId = await ensureLesson(courseId, f);
    await ensureUpload(lessonId, f);
    lessons.push({ f, lessonId });
  }
  await waitAllReady(api, versionOf, lessons.map(({ f, lessonId }) => ({ label: filmTitle(f), lessonId })));
  for (const { f, lessonId } of lessons) {
    try {
      await load(f, lessonId);
    } catch (e) {
      failed++;
      console.error(`  ✗ ${e.message}`);
    }
  }
} catch (e) {
  failed = chosen.length;
  console.error(`✗ ${e.message}`);
} finally {
  await signOut();
}
console.log(failed ? `${failed} film(s) not finished — fix and run again; done steps are skipped.` : "All films loaded.");
process.exit(failed ? 1 : 0);
