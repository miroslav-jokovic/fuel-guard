/**
 * `pnpm --filter @silvicom/api orc:idling-shadow -- --org <org uuid> [--since <ISO>] [--until <ISO>] [--csv <file.csv>] [--json]`
 *
 * The Shadow comparison (ORC-I1, D-ORC50): for each Shadow day, what the idling WORKER would have done at each stop
 * against what IDLE-TEXTS did at the same stop. GREEN's operations email quotes the per-day numbers; this file is the
 * one place they are counted, so the email and anybody re-running it read the same figures.
 *
 *  · A STOP is an `idle_episodes` row: IDLE-TEXTS judges it every minute, and the idling playbook's runs carry it as
 *    their `source_id` (ORC-P1). Stops either side touched in the window are compared; a stop only one side saw is
 *    reported as such, never dropped.
 *  · A SHADOW DAY is the Central calendar day the stop began on (the carrier's day, as IDLE-TEXTS' tab shows it).
 *    The window starts by default at the worker's FIRST recorded turn on this org — read from the data, not restated
 *    — so days before the worker existed are not counted as days it was silent.
 *  · IDLE-TEXTS' side: its `idle_texts` rows (Watch's would-texts, On's sends; a refused send counts as no text) and
 *    the stop's last decision. The worker's side: its runs' steps — a `w_notify_driver_<kind>` would-act is the
 *    WORKER's message; a plain `<kind>` would-act after it was woken is its code rule's (a fallback, D-ORC54); a
 *    `decide` says legit / resolved / waiting / escalate; a run never woken was held by a rail, named by its most
 *    frequent hold.
 *
 * ── WHAT IT NEVER DOES ─────────────────────────────────────────────────────────────────────────────────────
 * Writes to no database, calls no outside service. Every read filters on `--org` (the service role bypasses RLS).
 * The per-stop sheet names trucks by unit number and carries no driver; it is still written only OUTSIDE this
 * repository (a path inside it is refused), because the repository is public. Without `--csv`, only per-day counts
 * are printed.
 */
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { IdleTextKind } from "@silvicom/shared";
import { loadEnv } from "../../../../env.js";
import { getSupabaseAdmin } from "../../../../lib/supabaseAdmin.js";
import { IDLING_WORKER_STEP_PREFIX, idlingStepKind } from "../stepKind.js";

// ─── The comparison (pure) ─────────────────────────────────────────────────────────────────────────────────────

export interface StopEpisode { id: string; vehicle_id: string; idle_since: string; ended_at: string | null; end_reason: string | null; idle_minutes: number | null; decision: string | null; hold_reason: string | null }
export interface StopText { episode_id: string; kind: IdleTextKind; mode: "watch" | "sent" | "failed"; decided_at: string }
export interface StopRun { id: string; source_id: string | null; created_at: string }
export interface StopStep { run_id: string; kind: string; outcome: string; hold_reason: string | null; step_key: string; created_at: string; decision?: { outcome?: string; reason?: string | null } | null; fallbackReason?: string | null }

/** What one side did at a stop, in a word the email can count. */
export type WorkerVerdict = "message" | "rule_message" | "legit" | "resolved" | "waiting" | "escalate" | "fallback" | "not_woken" | "no_run";
export type TextsVerdict = "text" | "no_text" | "not_judged";

export interface StopComparison {
  episodeId: string;
  vehicleId: string;
  day: string;
  startedAt: string;
  idleMinutes: number | null;
  endReason: string | null;
  texts: { verdict: TextsVerdict; kinds: IdleTextKind[]; firstAt: string | null; lastDecision: string | null; holdReason: string | null };
  worker: { verdict: WorkerVerdict; kinds: IdleTextKind[]; firstAt: string | null; turns: number; detail: string | null };
  /** both: both would text · worker_only · texts_only · neither · one_side_missing (a side never saw the stop). */
  agreement: "both" | "worker_only" | "texts_only" | "neither" | "one_side_missing";
  /** Minutes from IDLE-TEXTS' first text to the worker's first message (negative: the worker was earlier). */
  firstMessageDeltaMin: number | null;
}

/** The carrier's calendar day (Central), as IDLE-TEXTS' tab dates a stop. */
export const centralDay = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

const mostFrequent = (xs: readonly string[]) => {
  const n = new Map<string, number>();
  for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null;
};
const minutesBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 60_000);

/** The worker's side of one stop, from every step of every run on it, oldest first. */
export function workerSide(runs: readonly StopRun[], steps: readonly StopStep[]): StopComparison["worker"] {
  if (runs.length === 0) return { verdict: "no_run", kinds: [], firstAt: null, turns: 0, detail: null };
  const ordered = [...steps].sort((a, b) => a.created_at.localeCompare(b.created_at));
  const turns = ordered.filter((s) => s.kind === "turn").length;
  const acts = ordered.filter((s) => s.kind === "act" && s.outcome === "would_act" && idlingStepKind(s.step_key));
  const byWorker = acts.filter((s) => s.step_key.startsWith(IDLING_WORKER_STEP_PREFIX));
  const kinds = (xs: readonly StopStep[]) => xs.map((s) => idlingStepKind(s.step_key)!);
  if (byWorker.length) return { verdict: "message", kinds: kinds(byWorker), firstAt: byWorker[0]!.created_at, turns, detail: null };
  const firstTurn = ordered.find((s) => s.kind === "turn")?.created_at ?? null;
  // The code rule's message counts as the worker's side only once the worker had been woken (its fallback, D-ORC54).
  const byRule = firstTurn ? acts.filter((s) => s.created_at >= firstTurn) : [];
  const fallbacks = ordered.filter((s) => s.kind === "fallback").map((s) => s.fallbackReason ?? "unknown");
  if (byRule.length) return { verdict: "rule_message", kinds: kinds(byRule), firstAt: byRule[0]!.created_at, turns, detail: mostFrequent(fallbacks) };
  const decided = ordered.filter((s) => s.kind === "decide" && s.decision?.outcome).at(-1)?.decision ?? null;
  if (decided?.outcome === "legit") return { verdict: "legit", kinds: [], firstAt: null, turns, detail: decided.reason ?? null };
  if (decided?.outcome === "resolved" || decided?.outcome === "escalate" || decided?.outcome === "waiting") {
    return { verdict: decided.outcome, kinds: [], firstAt: null, turns, detail: decided.outcome === "escalate" ? (decided.reason ?? null) : null };
  }
  if (fallbacks.length) return { verdict: "fallback", kinds: [], firstAt: null, turns, detail: mostFrequent(fallbacks) };
  const holds = ordered.filter((s) => s.kind === "verify" && s.outcome === "held" && s.hold_reason).map((s) => s.hold_reason!);
  return { verdict: "not_woken", kinds: [], firstAt: null, turns, detail: mostFrequent(holds) };
}

/** IDLE-TEXTS' side of one stop. A refused send reached nobody, so it is not a text (as its tab shows it). */
export function textsSide(ep: StopEpisode | null, texts: readonly StopText[]): StopComparison["texts"] {
  const real = [...texts].filter((t) => t.mode !== "failed").sort((a, b) => a.decided_at.localeCompare(b.decided_at));
  if (!ep && real.length === 0) return { verdict: "not_judged", kinds: [], firstAt: null, lastDecision: null, holdReason: null };
  return { verdict: real.length ? "text" : "no_text", kinds: real.map((t) => t.kind), firstAt: real[0]?.decided_at ?? null, lastDecision: ep?.decision ?? null, holdReason: ep?.hold_reason ?? null };
}

const SENDS: ReadonlySet<WorkerVerdict> = new Set(["message", "rule_message"]);

export function compareStop(ep: StopEpisode, texts: readonly StopText[], runs: readonly StopRun[], steps: readonly StopStep[]): StopComparison {
  const t = textsSide(ep, texts);
  const w = workerSide(runs, steps);
  const workerSends = SENDS.has(w.verdict);
  const textsSends = t.verdict === "text";
  const agreement: StopComparison["agreement"] =
    w.verdict === "no_run" || t.verdict === "not_judged" ? "one_side_missing" : workerSends && textsSends ? "both" : workerSends ? "worker_only" : textsSends ? "texts_only" : "neither";
  return {
    episodeId: ep.id,
    vehicleId: ep.vehicle_id,
    day: centralDay(ep.idle_since),
    startedAt: ep.idle_since,
    idleMinutes: ep.idle_minutes,
    endReason: ep.end_reason,
    texts: t,
    worker: w,
    agreement,
    firstMessageDeltaMin: t.firstAt && w.firstAt ? minutesBetween(t.firstAt, w.firstAt) : null,
  };
}

export interface ShadowDay {
  day: string;
  stops: number;
  /** Stops the worker was woken on (past every rail), and its turns there. */
  workerWoken: number;
  turns: number;
  both: number;
  workerOnly: number;
  textsOnly: number;
  neither: number;
  oneSideMissing: number;
  /** Agreement on "text or not" among stops both sides judged, in whole percent; null with none. */
  agreePct: number | null;
  /** Among `both`: the same first kind (first/second/evening). */
  sameFirstKind: number;
  /** Among `both`: the median minutes from IDLE-TEXTS' first text to the worker's first message. */
  medianDeltaMin: number | null;
  /** Where the worker held back a text IDLE-TEXTS would send: legit reasons, decisions and fallbacks, counted. */
  textsOnlyBecause: Record<string, number>;
  workerOnlyIdleTextsHold: Record<string, number>;
}

const median = (xs: readonly number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  // `+ 0` turns Math.round's -0 into 0 (a tie at -0.5 printed "-0").
  return (s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2)) + 0;
};
const tally = (xs: readonly string[]) => Object.fromEntries([...new Set(xs)].sort().map((x) => [x, xs.filter((y) => y === x).length]));

export function summariseDays(stops: readonly StopComparison[]): ShadowDay[] {
  const days = [...new Set(stops.map((s) => s.day))].sort();
  return days.map((day) => {
    const d = stops.filter((s) => s.day === day);
    const n = (a: StopComparison["agreement"]) => d.filter((s) => s.agreement === a).length;
    const both = d.filter((s) => s.agreement === "both");
    const judged = d.length - n("one_side_missing");
    const textsOnly = d.filter((s) => s.agreement === "texts_only");
    return {
      day,
      stops: d.length,
      workerWoken: d.filter((s) => s.worker.turns > 0).length,
      turns: d.reduce((a, s) => a + s.worker.turns, 0),
      both: both.length,
      workerOnly: n("worker_only"),
      textsOnly: textsOnly.length,
      neither: n("neither"),
      oneSideMissing: n("one_side_missing"),
      agreePct: judged ? Math.round(((both.length + n("neither")) / judged) * 100) : null,
      sameFirstKind: both.filter((s) => s.texts.kinds[0] === s.worker.kinds[0]).length,
      medianDeltaMin: median(both.flatMap((s) => (s.firstMessageDeltaMin === null ? [] : [s.firstMessageDeltaMin]))),
      textsOnlyBecause: tally(textsOnly.map((s) => (s.worker.detail ? `${s.worker.verdict}:${s.worker.detail}` : s.worker.verdict))),
      workerOnlyIdleTextsHold: tally(d.filter((s) => s.agreement === "worker_only").map((s) => s.texts.holdReason ?? s.texts.lastDecision ?? "unknown")),
    };
  });
}

// ─── The reads (read-only, org-filtered) ─────────────────────────────────────────────────────────────────────────

/** Every row of a filtered select, 1,000 at a time (PostgREST's page). */
async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as T[]));
    if ((data ?? []).length < 1000) return out;
  }
}

/** `ids` in slices, so no `.in()` list outgrows a URL (the 2026-12-03 follow-ups outage was an unchunked `.in()`). */
async function inChunks<T>(ids: readonly string[], read: (slice: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(await read(ids.slice(i, i + 100))));
  return out;
}

/** The worker's first recorded turn on this org: Shadow's first instant, read rather than restated. */
async function firstTurnAt(sb: SupabaseClient, org: string): Promise<string | null> {
  const { data, error } = await sb.from("ops_playbook_steps").select("created_at").eq("org_id", org).eq("kind", "turn").eq("detail->>playbook", "idling").order("created_at").limit(1);
  if (error) throw new Error(error.message);
  return (data?.[0]?.created_at as string | undefined) ?? null;
}

export async function readShadow(sb: SupabaseClient, org: string, since: string, until: string): Promise<StopComparison[]> {
  // Every run OPEN during the window, not only those started in it: a stop that began before the worker's first turn
  // and was still idling when it took it is the worker's too (the first night's turns were mostly on such stops).
  const runs = await all<StopRun>((a, b) => sb.from("ops_playbook_runs").select("id, source_id, created_at").eq("org_id", org).eq("playbook_key", "idling")
    .lt("created_at", until).or(`ended_at.is.null,ended_at.gte.${since}`).order("created_at").range(a, b));
  // Steps without `detail` (a verify step carries the whole facts), then the few kinds whose detail is the answer.
  // Both sides are read INSIDE the window, the worker's steps as IDLE-TEXTS' texts below: a run open across the
  // window's start carries steps from before it, and comparing those with texts cut at the start showed the first
  // night's would-texts as "worker only" (the 12-05 morning report, two stops of 12-04).
  const steps = await inChunks(runs.map((r) => r.id), (ids) => all<StopStep>((a, b) => sb.from("ops_playbook_steps")
    .select("run_id, kind, outcome, hold_reason, step_key, created_at").eq("org_id", org).in("run_id", ids).gte("created_at", since).lt("created_at", until).order("created_at").range(a, b)));
  const said = await inChunks(runs.map((r) => r.id), (ids) => all<{ run_id: string; kind: string; created_at: string; detail: { decision?: StopStep["decision"]; reason?: string } | null }>((a, b) => sb.from("ops_playbook_steps")
    .select("run_id, kind, created_at, detail").eq("org_id", org).in("run_id", ids).in("kind", ["decide", "fallback"]).gte("created_at", since).lt("created_at", until).order("created_at").range(a, b)));
  const saidKey = (s: { run_id: string; kind: string; created_at: string }) => `${s.run_id}|${s.kind}|${s.created_at}`;
  const detail = new Map(said.map((s) => [saidKey(s), s.detail]));
  for (const s of steps) {
    const d = detail.get(saidKey(s));
    if (s.kind === "decide") s.decision = d?.decision ?? null;
    if (s.kind === "fallback") s.fallbackReason = d?.reason ?? null;
  }
  // IDLE-TEXTS' texts decided INSIDE the window only: one decided before the worker's first turn has nothing of the
  // worker's to be compared with (a stop texted at 01:00 and messaged by both at 03:00 compares the 03:00 kinds).
  const texts = await all<StopText>((a, b) => sb.from("idle_texts").select("episode_id, kind, mode, decided_at").eq("org_id", org)
    .gte("decided_at", since).lt("decided_at", until).range(a, b));
  const episodeIds = [...new Set([...runs.flatMap((r) => (r.source_id ? [r.source_id] : [])), ...texts.map((t) => t.episode_id)])];
  const episodes = await inChunks(episodeIds, (ids) => all<StopEpisode>((a, b) => sb.from("idle_episodes")
    .select("id, vehicle_id, idle_since, ended_at, end_reason, idle_minutes, decision, hold_reason").eq("org_id", org).in("id", ids).range(a, b)));
  // A stop that began before the window but was judged inside it is compared too, dated by when it began.
  return episodes
    .map((ep) => {
      const its = runs.filter((r) => r.source_id === ep.id);
      const ids = new Set(its.map((r) => r.id));
      return compareStop(ep, texts.filter((t) => t.episode_id === ep.id), its, steps.filter((s) => ids.has(s.run_id)));
    })
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
}

// ─── The command ─────────────────────────────────────────────────────────────────────────────────────────────────

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(here, "../../../../../../..");
const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

export const SHEET_COLUMNS = [
  "Day (Central)", "Stop began (UTC)", "Truck", "Idle minutes", "Stop ended by", "IDLE-TEXTS", "IDLE-TEXTS kinds", "IDLE-TEXTS hold",
  "Worker", "Worker kinds", "Worker why", "Worker turns", "Agreement", "Worker minus IDLE-TEXTS (min)",
] as const;

function sheetRow(s: StopComparison, unit: string): string[] {
  return [
    s.day, s.startedAt, unit, s.idleMinutes === null ? "" : String(Math.round(s.idleMinutes)), s.endReason ?? "still open",
    s.texts.verdict, s.texts.kinds.join(" "), s.texts.holdReason ?? "", s.worker.verdict, s.worker.kinds.join(" "), s.worker.detail ?? "",
    String(s.worker.turns), s.agreement, s.firstMessageDeltaMin === null ? "" : String(s.firstMessageDeltaMin),
  ];
}

const csv = (rows: readonly (readonly string[])[]) => rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(",")).join("\n") + "\n";

async function main(): Promise<void> {
  const org = arg("org");
  if (!org || !/^[0-9a-f-]{36}$/i.test(org)) throw new Error("--org <org uuid> [--since <ISO>] [--until <ISO>] [--csv <file.csv>] [--json]");
  const sheet = arg("csv");
  const sheetPath = sheet ? path.resolve(sheet) : null;
  if (sheetPath?.startsWith(REPO_ROOT + path.sep)) throw new Error(`--csv must be outside the repository (the repository is public): ${sheetPath}`);
  const sb = getSupabaseAdmin(loadEnv());
  const since = arg("since") ?? (await firstTurnAt(sb, org));
  if (!since) throw new Error("the idling worker has taken no turn on this org yet: there is no Shadow day to compare (pass --since to compare anyway)");
  const until = arg("until") ?? new Date().toISOString();
  for (const [k, v] of [["since", since], ["until", until]] as const) if (!Number.isFinite(Date.parse(v))) throw new Error(`--${k} must be an ISO instant: ${v}`);
  const stops = await readShadow(sb, org, since, until);
  const days = summariseDays(stops);
  if (sheetPath) {
    const ids = [...new Set(stops.map((s) => s.vehicleId))];
    const units = new Map((await inChunks(ids, async (slice) => (await sb.from("vehicles").select("id, unit_number").eq("org_id", org).in("id", slice)).data ?? [])).map((v) => [v.id as string, v.unit_number as string]));
    writeFileSync(sheetPath, csv([SHEET_COLUMNS, ...stops.map((s) => sheetRow(s, units.get(s.vehicleId) ?? ""))]));
  }
  // D-ORC118's wrong-fact check over the same window (loaded here: it reads this file's `readShadow`).
  const { readIdlingFactFindings } = await import("../shadowComparison.js");
  const findings = await readIdlingFactFindings(sb, org, since, until);
  const wrong = findings.filter((f) => f.verdict === "wrong");
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ since, until, days, wrongFacts: wrong.length, findings, sheet: sheetPath }, null, 1));
    return;
  }
  console.log(`Idling Shadow comparison, ${since} → ${until}${sheetPath ? ` (per stop: ${sheetPath})` : ""}`);
  // The two "why" tallies are objects: printed per day below, not squeezed into a table cell.
  const TALLIES = new Set(["textsOnlyBecause", "workerOnlyIdleTextsHold"]);
  console.table(days.map((d) => Object.fromEntries(Object.entries(d).filter(([k]) => !TALLIES.has(k)))));
  console.log(`Wrong facts (D-ORC118, bar zero): ${wrong.length}; unverified: ${findings.length - wrong.length}`);
  for (const f of findings) console.log(`  ${f.verdict} ${f.at} run ${f.runId} ${f.stepKey} ${f.fact}: used ${f.used} (${f.usedSource}) — recorded ${f.recorded} (${f.recordedSource})`);
  for (const d of days) {
    if (d.textsOnly) console.log(`${d.day} IDLE-TEXTS texted, worker did not:`, d.textsOnlyBecause);
    if (d.workerOnly) console.log(`${d.day} worker messaged, IDLE-TEXTS did not (its hold):`, d.workerOnlyIdleTextsHold);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
