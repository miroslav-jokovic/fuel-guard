/**
 * `pnpm --filter @silvicom/api orc:tires-replay -- --org <org uuid> [--until <ISO>] [--days 30] [--controls 8] [--control-days 10]`
 *
 * ORC-T1 v2 T1-7: exports the tire playbook's labelled replay corpus (`corpus.ts` says what a fixture is and how it is
 * anonymised: this repository is public).
 *
 *  · Labelled trucks: every truck with tire sensors and a FleetPal tire job opened in the `--days` before `--until`
 *    (default: now) → one fixture from six days before its first job to two days after its last, so the fold has
 *    learned the truck before the shop's day.
 *  · Controls: `--controls` trucks with tire sensors and NO tire job in the window, chosen by pseudonym (so the same
 *    ones on every re-export), over the last `--control-days` — what the fold opens where the shop saw nothing.
 *  · `fixtures/manifest.json`: when, under which anonymisation, how many.
 *
 * Re-running with the same `--until` rewrites the same names with the same content. A later `--until` is a new
 * corpus: the replay test's expectations follow the labels, never the recording, so it needs no hand edit.
 *
 * ── WHAT IT NEVER DOES ─────────────────────────────────────────────────────────────────────────────────────
 * Writes to no database. Reads go through the owning modules (samsara's tire positions and history read, fleetpal's
 * work orders), each org-scoped. Samsara is read on the backfill lane: a few requests per reading id.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TIRE_BAROMETER_READING_ID, TIRE_POSITIONS, tireReadingId, tireTemperatureReadingId } from "@silvicom/shared";
import { loadEnv } from "../../../../env.js";
import { getSupabaseAdmin } from "../../../../lib/supabaseAdmin.js";
import { readWorkOrdersOnUnits } from "../../../../modules/fleetpal/index.js";
import { fetchReadingHistory, loadSamsaraToken, readTirePositions } from "../../../../modules/samsara/index.js";
import { ANONYMISATION_VERSION, jobAxles, jobKind, makeAnonymiser, MANIFEST_FILE, packBaro, packTire, type PackedReading, type TireJob, type TireReplayFixture } from "./corpus.js";

const here = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES_DIR = path.resolve(here, "../fixtures");
const DAY = 86_400_000;
/** A tire job: the job's own name or words say tire, flat or TPMS (an order's description lists every job on it). */
const TIRE_JOB = /tire|flat|tpms/i;
/** The barometer moves slowly; one reading in this many minutes keeps the fixture small and the gauge correction whole. */
const BARO_EVERY_MS = 30 * 60_000;

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const dayFloor = (ms: number) => Math.floor(ms / DAY) * DAY;

interface Truck { vehicleId: string; sid: string; make: string | null; model: string | null; year: number | null }
interface Job { at: number; kind: TireJob["kind"]; axles: TireJob["axles"] }

async function main(): Promise<void> {
  const orgId = arg("org");
  if (!orgId) throw new Error("--org <org uuid> is required");
  const until = arg("until") ? Date.parse(arg("until")!) : Date.now();
  const days = Number(arg("days") ?? 30);
  const controls = Number(arg("controls") ?? 8);
  const controlDays = Number(arg("control-days") ?? 10);
  const from = until - days * DAY;
  const env = loadEnv();
  const admin = getSupabaseAdmin(env);
  const key = process.env.ORC_REPLAY_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) throw new Error("ORC_REPLAY_KEY or SUPABASE_SERVICE_ROLE_KEY is needed for the pseudonyms");
  const anon = makeAnonymiser(key);
  const token = await loadSamsaraToken(admin, env, orgId);
  if (!token) throw new Error("no Samsara token for this org");

  // Trucks with tire sensors: every truck the poll keeps a tire for.
  const tpms = [...new Set((await readTirePositions(admin, orgId)).map((p) => p.vehicleId))];
  const { data: vrows, error } = await admin.from("vehicles").select("id, samsara_vehicle_id, make, model, year").eq("org_id", orgId).in("id", tpms);
  if (error) throw new Error(`vehicles: ${error.message}`);
  const trucks: Truck[] = (vrows ?? []).flatMap((v) => (v.samsara_vehicle_id ? [{ vehicleId: v.id as string, sid: v.samsara_vehicle_id as string, make: v.make, model: v.model, year: v.year }] : []));

  // The shop's tire jobs on them.
  const wo = await readWorkOrdersOnUnits(admin, orgId, { vehicleIds: trucks.map((t) => t.vehicleId), trailerIds: [] }, new Date(from).toISOString(), new Date(until).toISOString());
  const jobsOf = new Map<string, Job[]>();
  for (const o of wo.orders) {
    if (!o.vehicleId) continue;
    o.jobs.forEach((name, i) => {
      const text = `${name} ${o.jobDescriptions[i] ?? ""}`;
      if (!TIRE_JOB.test(text)) return;
      jobsOf.set(o.vehicleId!, [...(jobsOf.get(o.vehicleId!) ?? []), { at: Date.parse(o.openedAt), kind: jobKind(text), axles: jobAxles(text) }]);
    });
  }

  const windows: Array<{ truck: Truck; start: number; end: number; jobs: Job[] }> = [];
  for (const t of trucks) {
    const jobs = (jobsOf.get(t.vehicleId) ?? []).sort((a, b) => a.at - b.at);
    if (!jobs.length) continue;
    windows.push({ truck: t, start: Math.max(dayFloor(from), dayFloor(jobs[0]!.at - 6 * DAY)), end: Math.min(until, dayFloor(jobs.at(-1)!.at + 3 * DAY)), jobs });
  }
  const clean = trucks.filter((t) => !jobsOf.has(t.vehicleId)).sort((a, b) => anon.truck(a.vehicleId).localeCompare(anon.truck(b.vehicleId))).slice(0, controls);
  for (const t of clean) windows.push({ truck: t, start: dayFloor(until - controlDays * DAY), end: until, jobs: [] });

  // Samsara: each reading id once, for every truck in the corpus, over the span all windows cover.
  const sids = windows.map((w) => w.truck.sid);
  const spanFrom = Math.min(...windows.map((w) => w.start));
  const spanTo = Math.max(...windows.map((w) => w.end));
  const pressure = new Map<string, PackedReading[]>();
  for (const p of TIRE_POSITIONS) {
    const temps = new Map<string, number>();
    for (const r of await fetchReadingHistory(env, token, tireTemperatureReadingId(p), sids, spanFrom, spanTo)) if (typeof r.value === "number") temps.set(`${r.entityId}|${r.at}`, r.value);
    for (const r of await fetchReadingHistory(env, token, tireReadingId(p), sids, spanFrom, spanTo)) {
      if (typeof r.value !== "number") continue;
      const k = `${r.entityId}|${p}`;
      pressure.set(k, [...(pressure.get(k) ?? []), { t: r.at, kpa: r.value, tempC: temps.get(`${r.entityId}|${r.at}`) ?? null }]);
    }
    console.log(`  ${p}: ${[...pressure.keys()].filter((k) => k.endsWith(`|${p}`)).length} trucks`);
  }
  const baro = new Map<string, Array<{ t: number; kpa: number }>>();
  for (const r of await fetchReadingHistory(env, token, TIRE_BAROMETER_READING_ID, sids, spanFrom, spanTo)) {
    if (typeof r.value !== "number") continue;
    const rows = baro.get(r.entityId) ?? baro.set(r.entityId, []).get(r.entityId)!;
    if (!rows.length || r.at - rows.at(-1)!.t >= BARO_EVERY_MS) rows.push({ t: r.at, kpa: r.value });
  }

  mkdirSync(FIXTURES_DIR, { recursive: true });
  for (const f of readdirSync(FIXTURES_DIR)) if (f.endsWith(".json")) rmSync(path.join(FIXTURES_DIR, f));
  let written = 0;
  for (const w of windows) {
    const shift = anon.shiftMs(w.truck.vehicleId);
    const start = w.start - shift;
    const inWindow = (t: number) => t >= w.start && t < w.end;
    const shifted = <T extends { t: number }>(rows: T[]) => rows.filter((r) => inWindow(r.t)).sort((a, b) => a.t - b.t).map((r) => ({ ...r, t: r.t - shift }));
    const tires: Record<string, string> = {};
    for (const p of TIRE_POSITIONS) {
      const rows = shifted(pressure.get(`${w.truck.sid}|${p}`) ?? []);
      if (rows.length) tires[p] = packTire(rows, start);
    }
    if (!Object.keys(tires).length) continue; // no tire spoke in the window: nothing to replay
    const name = `${anon.truck(w.truck.vehicleId)}-w${Math.floor(start / (7 * DAY))}`;
    const kinds = new Set(w.jobs.map((j) => j.kind));
    const fx: TireReplayFixture = {
      name,
      about: w.jobs.length
        ? `A ${w.truck.make ?? "truck"} over ${Math.round((w.end - w.start) / DAY)} days around the shop's tire job${w.jobs.length > 1 ? "s" : ""} on it (${[...kinds].join(", ")})`
        : `A ${w.truck.make ?? "truck"} over ${Math.round((w.end - w.start) / DAY)} days with no tire job in the shop's record (a control)`,
      expect: kinds.has("flat") ? "flat" : w.jobs.length ? "shop" : "clean",
      recorded: { source: "production", anonymisation: ANONYMISATION_VERSION },
      input: {
        vehicle: { make: w.truck.make, model: w.truck.model, year: w.truck.year },
        start: new Date(start).toISOString(),
        days: Math.round((w.end - w.start) / DAY),
        baro: packBaro(shifted(baro.get(w.truck.sid) ?? []), start),
        tires,
        jobs: w.jobs.map((j) => ({ atMin: Math.round((j.at - w.start) / 60_000), kind: j.kind, axles: j.axles })),
      },
    };
    writeFileSync(path.join(FIXTURES_DIR, `${name}.json`), `${JSON.stringify(fx, null, 1)}\n`);
    written++;
  }
  const manifest = { exported_at: new Date().toISOString(), anonymisation: ANONYMISATION_VERSION, fixtures: written, days, controls, control_days: controlDays };
  writeFileSync(path.join(FIXTURES_DIR, MANIFEST_FILE), `${JSON.stringify(manifest, null, 1)}\n`);
  console.log(`wrote ${written} fixtures (${windows.filter((w) => w.jobs.length).length} with tire jobs, ${clean.length} controls)`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
