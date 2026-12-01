import type { SupabaseClient } from "@supabase/supabase-js";
import { graphProblems, type SimGraph, type SimTask, type TrainingPracticeInput, type TrainingTapQuestionInput } from "@silvicom/shared";
import { signPaths, TRAINING_BUCKET } from "./media.js";
import { refuse, refusalFromDb, type TrainingRefusal } from "./refusal.js";

/**
 * The office side of tap questions and practices (0675, SAMSARA-DRIVER-APP-TRAINING-PLAN §11). Both are
 * built by the authoring tools from a take on the tablet and loaded through these calls by
 * `scripts/training-load.mjs` — never drawn on a page (§11.3). A version accepts them only while it is
 * not published; 0675's triggers hold that even if this file forgets (TR010, TR040).
 *
 * ── WHERE THE SCREENS LIVE ─────────────────────────────────────────────────────────────────────
 * A captured screen is uploaded under the version's own folder, `<org>/<lesson>/<version>/sim/<name>`,
 * in the private training bucket — so it is signed per driver like the film, and goes when the org does.
 * Rows store the name relative to the version folder (`sim/<name>`); the server adds the folder, so a row
 * can never point into another carrier's or another film's files.
 */

const fail = (what: string, e: { message: string }): never => {
  throw new Error(`[training] ${what}: ${e.message}`);
};

const EDITABLE: ReadonlySet<string> = new Set(["draft", "processing", "failed", "ready"]);
/** One captured screen as uploaded: a JPEG, PNG or WebP of at most 1 MB (a screen is ~30 KB as JPEG q80). */
export const SIM_ASSET_MAX_BYTES = 1024 * 1024;
const ASSET_NAME = /^sim\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(jpg|jpeg|png|webp)$/;

interface Version { id: string; lesson_id: string; state: string; chapters: Array<{ title: string; startMs: number }> }

async function editableVersion(admin: SupabaseClient, orgId: string, versionId: string): Promise<Version | TrainingRefusal> {
  const { data, error } = await admin.from("training_versions").select("id, lesson_id, state, chapters").eq("org_id", orgId).eq("id", versionId).maybeSingle();
  if (error) fail("version not read", error);
  if (!data) return refuse(404, "not_found", "No such video.");
  const v = data as Version;
  if (!EDITABLE.has(v.state)) return refuse(409, "published", "This video is published, so it cannot change. Upload a new version instead.");
  return v;
}

/** The version's folder in the bucket. */
export const versionFolder = (orgId: string, lessonId: string, versionId: string) => `${orgId}/${lessonId}/${versionId}`;

/** A signed upload URL for one captured screen of this version. */
export async function signAssetUpload(
  admin: SupabaseClient,
  orgId: string,
  versionId: string,
  name: string,
  bytes: number,
): Promise<{ path: string; uploadUrl: string; token: string } | TrainingRefusal> {
  if (!ASSET_NAME.test(name)) return refuse(422, "asset_name", "A screen is named sim/<name>.jpg, .png or .webp.");
  if (!(bytes > 0 && bytes <= SIM_ASSET_MAX_BYTES)) return refuse(422, "asset_size", "A screen is at most 1 MB.");
  const v = await editableVersion(admin, orgId, versionId);
  if ("refused" in v) return v;
  const path = `${versionFolder(orgId, v.lesson_id, v.id)}/${name}`;
  const { data, error } = await admin.storage.from(TRAINING_BUCKET).createSignedUploadUrl(path, { upsert: true });
  if (error || !data) return fail("screen upload not signed", error ?? { message: "no url" });
  return { path: name, uploadUrl: data.signedUrl, token: data.token };
}

/** Every image name a graph or a question uses, so a missing upload is caught before it is stored. */
export function imagesOf(graph: SimGraph): string[] {
  return [...new Set(Object.values(graph.screens).flatMap((s) => [s.img, ...(s.variants ?? []).map((v) => v.img)]))];
}

async function missingAssets(admin: SupabaseClient, folder: string, names: readonly string[]): Promise<string[]> {
  const { data, error } = await admin.storage.from(TRAINING_BUCKET).list(`${folder}/sim`, { limit: 1000 });
  if (error) fail("screens not listed", error);
  const have = new Set((data ?? []).map((o) => `sim/${o.name}`));
  return names.filter((n) => !have.has(n));
}

/** Add a tap question to a draft version (the loader's call). Its screens must already be uploaded. */
export async function addTapQuestion(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  versionId: string,
  q: TrainingTapQuestionInput,
): Promise<{ id: string } | TrainingRefusal> {
  const v = await editableVersion(admin, orgId, versionId);
  if ("refused" in v) return v;
  if (q.chapter >= Math.max(1, (v.chapters ?? []).length)) return refuse(422, "question", "Pick the chapter this question comes from.");
  if (q.steps.some((st) => !ASSET_NAME.test(st.img))) return refuse(422, "asset_name", "A screen is named sim/<name>.jpg, .png or .webp.");
  const folder = versionFolder(orgId, v.lesson_id, v.id);
  const missing = await missingAssets(admin, folder, q.steps.map((st) => st.img));
  if (missing.length) return refuse(422, "asset_missing", `Upload these screens first: ${missing.join(", ")}.`);
  const { count } = await admin.from("training_questions").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("version_id", versionId);
  const { data, error } = await admin
    .from("training_questions")
    .insert({
      org_id: orgId,
      version_id: versionId,
      kind: "tap",
      chapter: q.chapter,
      point: q.point,
      prompt: q.prompt,
      choices: [],
      answer: null,
      // Stored with the version's folder, so signing never has to guess where a screen is.
      steps: q.steps.map((st) => ({ ...st, img: `${folder}/${st.img}` })),
      why: q.why,
      position: count ?? 0,
      created_by: userId,
    })
    .select("id")
    .single();
  const r = refusalFromDb(error);
  if (r) return r;
  if (error || !data) fail("tap question not added", error ?? { message: "no row" });
  return { id: (data as { id: string }).id };
}

/**
 * Put the lesson's practice on a draft version, replacing any it had. The graph is checked with the same
 * pure rules the engine plays by (`graphProblems`): every screen reachable, every box on its screen, every
 * move to a screen that exists, at least two task versions — and each task's goal reachable is the
 * authoring tool's verify step (§11.3), which plays every task before the load.
 */
export async function savePractice(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  versionId: string,
  p: TrainingPracticeInput,
): Promise<{ id: string } | TrainingRefusal> {
  const v = await editableVersion(admin, orgId, versionId);
  if ("refused" in v) return v;
  if (p.afterChapter >= Math.max(1, (v.chapters ?? []).length)) return refuse(422, "practice", "Pick the chapter the practice follows.");
  const graph = p.graph as SimGraph;
  const tasks = p.tasks as SimTask[];
  const problems = graphProblems(graph, tasks);
  if (problems.length) return refuse(422, "practice", problems.slice(0, 5).join("; "));
  const names = imagesOf(graph);
  if (names.some((n) => !ASSET_NAME.test(n))) return refuse(422, "asset_name", "A screen is named sim/<name>.jpg, .png or .webp.");
  const folder = versionFolder(orgId, v.lesson_id, v.id);
  const missing = await missingAssets(admin, folder, names);
  if (missing.length) return refuse(422, "asset_missing", `Upload these screens first: ${missing.slice(0, 10).join(", ")}.`);
  const row = {
    after_chapter: p.afterChapter,
    title: p.title,
    graph,
    tasks,
    source_app_version: p.sourceAppVersion ?? null,
    assets_prefix: folder,
  };
  const { data: existing, error: re } = await admin.from("training_practices").select("id").eq("org_id", orgId).eq("version_id", versionId).maybeSingle();
  if (re) fail("practice not read", re);
  if (existing) {
    const id = (existing as { id: string }).id;
    const { error } = await admin.from("training_practices").update(row).eq("org_id", orgId).eq("id", id);
    const r = refusalFromDb(error);
    if (r) return r;
    if (error) fail("practice not changed", error);
    return { id };
  }
  const { data, error } = await admin.from("training_practices").insert({ org_id: orgId, version_id: versionId, created_by: userId, ...row }).select("id").single();
  const r = refusalFromDb(error);
  if (r) return r;
  if (error || !data) fail("practice not added", error ?? { message: "no row" });
  return { id: (data as { id: string }).id };
}

/** The office's view of a version's practice: its tasks and screens, signed (§11.5's preview). */
export async function practiceOf(admin: SupabaseClient, orgId: string, versionId: string): Promise<{ id: string; title: string; afterChapter: number; tasks: SimTask[]; graph: SimGraph; sourceAppVersion: string | null } | null> {
  const { data, error } = await admin
    .from("training_practices")
    .select("id, title, after_chapter, tasks, graph, source_app_version, assets_prefix")
    .eq("org_id", orgId)
    .eq("version_id", versionId)
    .maybeSingle();
  if (error) fail("practice not read", error);
  if (!data) return null;
  const p = data as { id: string; title: string; after_chapter: number; tasks: SimTask[]; graph: SimGraph; source_app_version: string | null; assets_prefix: string };
  return { id: p.id, title: p.title, afterChapter: p.after_chapter, tasks: p.tasks, graph: await signedGraph(admin, p.graph, p.assets_prefix), sourceAppVersion: p.source_app_version };
}

/** A graph with each screen's image swapped for a signed URL (the page and the office both draw it). */
export async function signedGraph(admin: SupabaseClient, graph: SimGraph, folder: string, seconds?: number): Promise<SimGraph> {
  const names = imagesOf(graph);
  const signed = await signPaths(admin, names.map((n) => `${folder}/${n}`), seconds);
  const url = (n: string) => signed.get(`${folder}/${n}`) ?? "";
  const screens = Object.fromEntries(
    Object.entries(graph.screens).map(([k, s]) => [k, { ...s, img: url(s.img), ...(s.variants ? { variants: s.variants.map((v) => ({ ...v, img: url(v.img) })) } : {}) }]),
  );
  return { ...graph, screens };
}
