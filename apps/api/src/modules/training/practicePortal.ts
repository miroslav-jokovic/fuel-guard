import { randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { assignmentComplete, replay, type SimInput, type TrainingPortalPractice, type TrainingPracticeResult, type TrainingPracticeSubmit } from "@silvicom/shared";
import { signedGraph } from "./practices.js";
import { refuse, type TrainingRefusal } from "./refusal.js";
import { RUN_COLS, standings, type FilmStanding, type PracticeRunRow } from "./standing.js";
import type { Link } from "./portal.js";

/**
 * The driver's practice step (0678, SAMSARA-DRIVER-APP-TRAINING-PLAN §11.4, D-ST11–D-ST13): after every
 * stop of the film is passed, the lesson's task on the app replica.
 *
 * ── THE SERVER DECIDES (§11.1) ─────────────────────────────────────────────────────────────────
 * The page runs the engine to draw the next screen and to stop at a critical error, but it never says it
 * passed. It sends the whole tap log; this file replays it with the SAME pure `replay` from the start of
 * the task it served, and writes the outcome. A page that lies about its taps can only lie about where
 * it tapped — the replay still has to reach the goal through the real graph.
 *
 * ── A RETRY IS A DIFFERENT TASK (D-TR15) ───────────────────────────────────────────────────────
 * Each run serves the task version this driver has been given LEAST so far, a tie broken at random —
 * the same rule as the film's questions (`drawSegment`). A failed run says what went wrong, never how to
 * do it right (D-ST13).
 */

const fail = (what: string, e: { message: string }): never => {
  throw new Error(`[training] ${what}: ${e.message}`);
};

async function filmOf(admin: SupabaseClient, link: Link, versionId: string): Promise<FilmStanding | TrainingRefusal> {
  const films = (await standings(admin, link.orgId, [link.assignment])).get(link.assignment.id) ?? [];
  const film = films.find((f) => f.version.id === versionId);
  if (!film) return refuse(404, "not_found", "That video is not part of your training.");
  if (film.status === "locked") return refuse(409, "locked", "Finish the video before this one first.");
  return film;
}

/** The task version to serve: least given so far, a tie broken by crypto randomness. */
export function nextTask(taskCount: number, runs: readonly Pick<PracticeRunRow, "task_no">[], pick: (n: number) => number): number {
  const given = Array.from({ length: taskCount }, (_, i) => runs.filter((r) => r.task_no === i).length);
  const least = Math.min(...given);
  const ties = given.flatMap((n, i) => (n === least ? [i] : []));
  return ties[pick(ties.length)] ?? 0;
}

/** Start the practice, or resume the open run (a driver who lost signal continues where they were). */
export async function startPractice(admin: SupabaseClient, link: Link, versionId: string): Promise<TrainingPortalPractice | TrainingRefusal> {
  const film = await filmOf(admin, link, versionId);
  if ("refused" in film) return film;
  const p = film.practice;
  if (!p) return refuse(404, "no_practice", "This video has no practice.");
  if (film.status === "passed") return refuse(409, "passed", "You already passed this video.");
  if (film.status !== "practice") return refuse(409, "watch_first", "Finish the video and its questions first.");
  let run = film.runs.find((r) => !r.finished_at);
  if (!run) {
    const taskNo = nextTask(p.tasks.length, film.runs, (n) => randomInt(0, n));
    const { data, error } = await admin
      .from("training_practice_runs")
      .insert({ org_id: link.orgId, assignment_id: link.assignment.id, practice_id: p.id, task_no: taskNo, taps: [] })
      .select(RUN_COLS)
      .single();
    if (error?.code === "23505") return startPractice(admin, link, versionId); // a second tap raced the first
    if (error || !data) fail("practice not started", error ?? { message: "no row" });
    run = data as PracticeRunRow;
  }
  const task = p.tasks[run.task_no];
  if (!task) return fail("task not in practice", { message: `${run.task_no}` });
  return { runId: run.id, title: p.title, task, graph: (await signedGraph(admin, p.graph, p.assets_prefix)) as TrainingPortalPractice["graph"], inputs: run.taps ?? [] };
}

/**
 * The run's tap log so far. Kept as sent while the run is open; with `finish`, or as soon as the replay
 * reaches the goal or a critical error, the run is closed with the server's own verdict.
 */
export async function submitPractice(admin: SupabaseClient, link: Link, runId: string, body: TrainingPracticeSubmit): Promise<TrainingPracticeResult | TrainingRefusal> {
  const { data, error } = await admin.from("training_practice_runs").select(RUN_COLS).eq("org_id", link.orgId).eq("assignment_id", link.assignment.id).eq("id", runId).maybeSingle();
  if (error) fail("practice run not read", error);
  const run = data as PracticeRunRow | null;
  if (!run) return refuse(404, "not_found", "That practice is not yours.");
  if (run.finished_at) return refuse(409, "finished", "This practice is already finished.");
  const { data: pd, error: pe } = await admin.from("training_practices").select("id, version_id, graph, tasks").eq("org_id", link.orgId).eq("id", run.practice_id).maybeSingle();
  if (pe) fail("practice not read", pe);
  const practice = pd as { id: string; version_id: string; graph: Parameters<typeof replay>[0]; tasks: Array<Parameters<typeof replay>[1]> } | null;
  const task = practice?.tasks[run.task_no];
  if (!practice || !task) return refuse(404, "not_found", "That practice is gone.");

  const inputs = body.inputs as SimInput[];
  const verdict = replay(practice.graph, task, inputs);
  const closing = verdict.outcome !== "open" || body.finish;
  const patch: Record<string, unknown> = { taps: inputs };
  if (closing) {
    // `finish` on a run that reached neither end is a fail with that reason: the task was not done.
    const passed = verdict.outcome === "passed";
    const critical = verdict.outcome === "failed" ? verdict.reason : passed ? null : "The task was not finished.";
    Object.assign(patch, { outcome: passed ? "passed" : "failed", critical, finished_at: new Date().toISOString() });
  }
  const { error: ue } = await admin.from("training_practice_runs").update(patch).eq("org_id", link.orgId).eq("id", run.id).is("finished_at", null);
  if (ue) fail("practice run not kept", ue);

  const films = (await standings(admin, link.orgId, [link.assignment])).get(link.assignment.id) ?? [];
  const film = films.find((f) => f.version.id === practice.version_id);
  if (patch.outcome === "passed" && !link.assignment.completed_at && assignmentComplete(films)) {
    const { error: ce } = await admin.from("training_assignments").update({ completed_at: new Date().toISOString() }).eq("org_id", link.orgId).eq("id", link.assignment.id).is("completed_at", null);
    if (ce) fail("completion not kept", ce);
  }
  return {
    outcome: closing ? (patch.outcome as "passed" | "failed") : "open",
    reason: closing ? ((patch.critical as string | null) ?? null) : null,
    status: film?.status ?? "locked",
  };
}
