/**
 * `pnpm --filter @silvicom/api orc:idling-replay -- --org <org uuid> [--sheet <file.csv>] [--since 2026-12-03] [--until <ISO>] [--rows 40]`
 *
 * ORC-I0 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC76): exports the idling worker's replay corpus and the labelling sheet.
 *
 *  · Fixtures: every ENDED idling run since `--since` (default P1's first day, 2026-12-03) → one anonymised JSON in
 *    `../fixtures/` (corpus.ts says how and why: this repository is public), and `fixtures/manifest.json` saying
 *    when and under which anonymisation. Re-running rewrites the same names with the same content, and adds the
 *    runs that ended since — the corpus grows by re-running it. `--until` bounds it instead: only runs that had
 *    ENDED by then, which re-exports a past corpus exactly (the labelled set, D-ORC88, is the corpus of
 *    2026-12-04T14:59:06.695Z, so a re-anonymisation passes that instant and adds no unlabelled run).
 *  · Sheet: the `--rows` most recent runs at which the gate said "text now" (`would_text`), with the REAL truck,
 *    driver, place and facts, for the person who labels them (Q-ORC37). It names drivers, so it is written only
 *    OUTSIDE this repository; a path inside it is refused. Without `--sheet` no sheet is written and HERE is not
 *    called.
 *
 * ── WHAT IT NEVER DOES ─────────────────────────────────────────────────────────────────────────────────────
 * Writes to no database. Every read filters on `--org` (the service role bypasses RLS). The one outside call is
 * HERE's reverse geocoder for the sheet's place column (`hereReverseGeocode`, the provider that already places
 * our trucks), at most `--rows` calls.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AT_STOP_METERS, formatDisplayDateTime, metersBetween, type IdlingFacts } from "@silvicom/shared";
import { loadEnv } from "../../../../env.js";
import { getSupabaseAdmin } from "../../../../lib/supabaseAdmin.js";
import { hereReverseGeocode } from "../../../../lib/hereGeocode.js";
import { ANONYMISATION_VERSION, compactSteps, fixtureFromRun, makeAnonymiser, MANIFEST_FILE, type EpisodeRow, type IdleTextSent, type RunRow, type StepRow } from "./corpus.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = path.resolve(here, "../fixtures");
const REPO_ROOT = path.resolve(here, "../../../../../../..");
const P1_FIRST_DAY = "2026-12-03";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

/** Every row of a filtered select, 1,000 at a time (PostgREST's page). */
async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if ((data ?? []).length < 1000) return out;
  }
}

/** `ids` in slices, so no `.in()` list outgrows a URL (the 2026-12-03 follow-ups outage was an unchunked `.in()`). */
async function inChunks<T>(ids: readonly string[], read: (slice: string[]) => Promise<T[]>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) out.push(...(await read(ids.slice(i, i + 100))));
  return out;
}

async function readCorpus(sb: SupabaseClient, org: string, since: string, until: string | null) {
  const runs = await all<RunRow>((a, b) => {
    const q = sb.from("ops_playbook_runs")
      .select("id, created_at, state, outcome, reason, source_id, vehicle_id, ended_at, playbook_version")
      .eq("org_id", org).eq("playbook_key", "idling").gte("created_at", since).not("ended_at", "is", null);
    return (until ? q.lte("ended_at", until) : q).order("created_at").range(a, b);
  });
  const steps = await inChunks(runs.map((r) => r.id), (ids) => all<StepRow & { run_id: string }>((a, b) => sb.from("ops_playbook_steps")
    .select("run_id, kind, outcome, hold_reason, step_key, attempt, detail, created_at")
    .eq("org_id", org).in("run_id", ids).order("created_at").range(a, b)));
  const episodeIds = [...new Set(runs.flatMap((r) => (r.source_id ? [r.source_id] : [])))];
  const episodes = await inChunks(episodeIds, (ids) => all<EpisodeRow>((a, b) => sb.from("idle_episodes")
    .select("id, ended_at, end_reason, idle_minutes, state").eq("org_id", org).in("id", ids).range(a, b)));
  const texts = await inChunks(episodeIds, (ids) => all<IdleTextSent & { episode_id: string }>((a, b) => sb.from("idle_texts")
    .select("episode_id, kind, mode").eq("org_id", org).in("episode_id", ids).range(a, b)));
  return { runs, steps, episodes: new Map(episodes.map((e) => [e.id, e])), texts };
}

type Corpus = Awaited<ReturnType<typeof readCorpus>>;

/** The labeller's columns, in order (the sheet's header row). */
export const SHEET_COLUMNS = [
  "Case", "When (Central)", "Truck", "Driver", "Where", "Map", "Idling when the text was due (min)", "Whole stop (min)",
  "Outside air (°F)", "Driver status (HOS)", "APU", "Near its own load stop", "What the system wanted to do",
  "What happened", "Was a real text sent", "Your call: fine to leave it / should have been texted / not sure",
  "What should have happened", "Notes",
] as const;

const END_WORDS: Record<string, string> = { engine_off: "engine turned off", moved: "truck drove on", engine_on: "engine left idle (running)", stale: "data stopped (unknown)" };
const DUTY_WORDS: Record<string, string> = { off_duty: "off duty", sleeper: "sleeper berth", on_duty: "on duty", driving: "driving", yard_move: "yard move", personal_conveyance: "personal conveyance" };
const central = (iso: string) => formatDisplayDateTime(iso, "", "America/Chicago");

async function sheetRows(sb: SupabaseClient, org: string, c: Corpus, rows: number, env: ReturnType<typeof loadEnv>): Promise<string[][]> {
  const cases = c.runs.flatMap((run) => {
    const points = compactSteps(c.steps.filter((s) => s.run_id === run.id));
    const sends = points.filter((p) => p.recorded.startsWith("send:"));
    return sends.length ? [{ run, first: sends[0]!, kinds: sends.map((p) => p.recorded.slice(5)) }] : [];
  }).sort((a, b) => b.first.step.created_at.localeCompare(a.first.step.created_at)).slice(0, rows);
  const vehicleIds = [...new Set(cases.flatMap((k) => (k.run.vehicle_id ? [k.run.vehicle_id] : [])))];
  const units = new Map((await inChunks(vehicleIds, async (ids) => (await sb.from("vehicles").select("id, unit_number").eq("org_id", org).in("id", ids)).data ?? [])).map((v) => [v.id as string, v.unit_number as string]));
  const driverIds = [...new Set(cases.flatMap((k) => ((k.first.step.detail?.facts as IdlingFacts).driverId ?? [])))];
  const names = new Map((await inChunks(driverIds, async (ids) => (await sb.from("drivers").select("id, full_name").eq("org_id", org).in("id", ids)).data ?? [])).map((d) => [d.id as string, d.full_name as string]));
  const out: string[][] = [];
  for (const [i, k] of cases.entries()) {
    const f = k.first.step.detail!.facts as IdlingFacts;
    const g = f.gate!;
    const ep = k.run.source_id ? c.episodes.get(k.run.source_id) : undefined;
    const p = g.episode.latest;
    const place = (await hereReverseGeocode(env, p.lat, p.lng)) ?? `${g.episode.state ?? "?"} (no place name)`;
    const nearStop = g.stops.some((s) => s.lat !== null && s.lng !== null && metersBetween(p, { lat: s.lat, lng: s.lng }) <= AT_STOP_METERS);
    const after = ep?.ended_at ? Math.round((Date.parse(ep.ended_at) - Date.parse(k.first.step.created_at)) / 60_000) : null;
    const sent = c.texts.filter((t) => t.episode_id === k.run.source_id && t.mode === "sent").map((t) => t.kind);
    out.push([
      String(i + 1), central(k.first.step.created_at), units.get(k.run.vehicle_id ?? "") ?? f.unitNumber, names.get(f.driverId ?? "") ?? "(no driver matched)",
      place, `https://maps.google.com/?q=${p.lat},${p.lng}`, String(Math.round(f.idleMinutes)), String(ep?.idle_minutes ?? ""),
      g.airTempF === null ? "unknown" : String(Math.round(g.airTempF)), g.hos ? (DUTY_WORDS[g.hos.dutyStatus] ?? g.hos.dutyStatus) : "unknown",
      g.hasApu === null ? "unknown" : g.hasApu ? "yes" : "no", nearStop ? "yes" : "no",
      `Text the driver (${k.kinds.join(", then ")})`,
      ep?.end_reason ? `${END_WORDS[ep.end_reason]}${after === null ? "" : `, ${after} min after the text was due`}` : "still open at export",
      sent.length ? `yes (${sent.join(", ")})` : "no", "", "", "",
    ]);
  }
  return out;
}

const csv = (rows: readonly (readonly string[])[]) => rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(",")).join("\n") + "\n";

async function main(): Promise<void> {
  const org = arg("org");
  const sheet = arg("sheet");
  if (!org || !/^[0-9a-f-]{36}$/i.test(org)) throw new Error("--org <org uuid> [--sheet <file.csv>] [--since YYYY-MM-DD] [--until <ISO>] [--rows 40]");
  const sheetPath = sheet ? path.resolve(sheet) : null;
  if (sheetPath?.startsWith(REPO_ROOT + path.sep)) throw new Error(`--sheet must be outside the repository (it names drivers; the repository is public): ${sheetPath}`);
  const until = arg("until") ?? null;
  if (until !== null && !Number.isFinite(Date.parse(until))) throw new Error(`--until must be an ISO instant: ${until}`);
  const env = loadEnv();
  const key = process.env.ORC_REPLAY_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("ORC_REPLAY_KEY or SUPABASE_SERVICE_ROLE_KEY is required (the pseudonym key)");
  const sb = getSupabaseAdmin(env);
  const corpus = await readCorpus(sb, org, arg("since") ?? P1_FIRST_DAY, until);
  const anon = makeAnonymiser(key);
  mkdirSync(FIXTURES_DIR, { recursive: true });
  let written = 0;
  let wouldText = 0;
  for (const run of corpus.runs) {
    const ep = run.source_id ? (corpus.episodes.get(run.source_id) ?? null) : null;
    const fx = fixtureFromRun(run, corpus.steps.filter((s) => s.run_id === run.id), ep, corpus.texts.filter((t) => t.episode_id === run.source_id), anon);
    if (!fx) continue;
    writeFileSync(path.join(FIXTURES_DIR, `${fx.name}.json`), JSON.stringify(fx, null, 1) + "\n");
    written += 1;
    if (fx.expect === "would_text") wouldText += 1;
  }
  // When it was exported is said once, here, not per fixture (a re-export then changes one line, not 194 files).
  const manifest = { exported_at: until ?? new Date().toISOString(), anonymisation: ANONYMISATION_VERSION, fixtures: written };
  writeFileSync(path.join(FIXTURES_DIR, MANIFEST_FILE), JSON.stringify(manifest, null, 1) + "\n");
  const rows = sheetPath ? await sheetRows(sb, org, corpus, Number(arg("rows") ?? 40), env) : [];
  if (sheetPath) writeFileSync(sheetPath, csv([SHEET_COLUMNS, ...rows]));
  console.log(JSON.stringify({ runs: corpus.runs.length, steps: corpus.steps.length, fixtures: written, would_text: wouldText, sheet: sheetPath, sheet_rows: rows.length }));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => { console.error(e instanceof Error ? e.message : e); process.exit(1); });
}
