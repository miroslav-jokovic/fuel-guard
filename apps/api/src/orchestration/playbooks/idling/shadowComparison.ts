// ORC-I2, lane P's half: the idling worker's per-stop Shadow comparison, as the briefing email asks it
// (`opsShadowComparisons`, orchestrator-log/2026-12-05-orc-i2-shadow-comparison.md), with D-ORC118's wrong-fact check.
//
// ── ONE DEFINITION OF A STOP AND OF "ACTED" ────────────────────────────────────────────────────────────────
// The stops and both sides' verdicts are `readShadow`'s (replay/shadowCompare.ts), the same reader the
// `orc:idling-shadow` command prints, so the email and the command can never disagree. Mapped to the email's three:
//  · agreed      both would text, or both stayed silent ("decided alike" — silent stops ARE counted, on purpose: a
//                stop the worker rightly left alone is the measure as much as one it rightly texted);
//  · workerOnly  only the worker (or its code-rule fallback once woken) would have messaged;
//  · ruleOnly    only IDLE-TEXTS texted (Watch's would-text or On's send; a refused send is no text).
// A stop one side never saw counts on the side that acted, or as agreed when neither did.
//
// ── THE WRONG-FACT CHECK (D-ORC118) ────────────────────────────────────────────────────────────────────────
// Every would-be act recorded in the window is checked by `checkStepFacts` against the records for its instant.
// Reads only, every one filtered on the org (the service role bypasses RLS). A failed read throws: the briefing then
// stops and names the comparison (D-ORC25), never a zero.
import type { SupabaseClient } from "@supabase/supabase-js";
import { fetchAllPaged, fetchAllPagedIn, type ShadowComparison } from "@silvicom/shared";
import { readDutySegments } from "../../../modules/samsara/index.js";
import { readShadow, type StopComparison } from "./replay/shadowCompare.js";
import { checkStepFacts, type FactFinding, type FactRecords, type ShadowActStep, type StoredStepFacts } from "./shadowFacts.js";

/** `ids` in slices, so no `.in()` list outgrows a URL (the 2026-12-03 follow-ups outage was an unchunked `.in()`). */
async function inChunks<T>(ids: readonly string[], read: (slice: string[]) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await read(ids.slice(i, i + 100));
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

export function comparisonCounts(stops: readonly StopComparison[]): Pick<ShadowComparison, "agreed" | "workerOnly" | "ruleOnly"> {
  let agreed = 0;
  let workerOnly = 0;
  let ruleOnly = 0;
  for (const s of stops) {
    const worker = s.worker.verdict === "message" || s.worker.verdict === "rule_message";
    const rule = s.texts.verdict === "text";
    if (worker === rule) agreed += 1;
    else if (worker) workerOnly += 1;
    else ruleOnly += 1;
  }
  return { agreed, workerOnly, ruleOnly };
}

/** The would-be acts recorded in [start, endExclusive), each with what it rested on. */
async function readActSteps(admin: SupabaseClient, orgId: string, start: string, endExclusive: string): Promise<ShadowActStep[]> {
  // Paged to the end: PostgREST answers at most 1,000 rows whatever `.limit()` asks, and a would-be act left unread
  // is a wrong fact left unchecked (measured 2026-12-09, below).
  const steps = await fetchAllPaged<{ run_id: string; step_key: string; created_at: string; detail: { driverId?: string | null; facts?: StoredStepFacts; target?: { to?: string | null } | null } | null }>((a, b) =>
    admin
      .from("ops_playbook_steps")
      .select("run_id, step_key, created_at, detail")
      .eq("org_id", orgId)
      .eq("kind", "act")
      .eq("outcome", "would_act")
      .eq("detail->>playbook", "idling")
      .gte("created_at", start)
      .lt("created_at", endExclusive)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(a, b),
  ).catch((e: Error) => { throw new Error(`ops_playbook_steps: ${e.message}`); });
  const runs = new Map(
    (await inChunks<{ id: string; vehicle_id: string | null; source_id: string | null }>([...new Set(steps.map((s) => s.run_id))], (ids) =>
      admin.from("ops_playbook_runs").select("id, vehicle_id, source_id").eq("org_id", orgId).in("id", ids),
    )).map((r) => [r.id, r]),
  );
  return steps.map((s) => ({
    runId: s.run_id,
    stepKey: s.step_key,
    at: s.created_at,
    vehicleId: runs.get(s.run_id)?.vehicle_id ?? null,
    episodeId: runs.get(s.run_id)?.source_id ?? null,
    driverId: s.detail?.driverId ?? null,
    targetPhone: s.detail?.target?.to ?? null,
    facts: s.detail?.facts ?? null,
  }));
}

/** The records each step is checked against, read once for the window. */
async function readFactRecords(admin: SupabaseClient, orgId: string, steps: readonly ShadowActStep[], start: string, endExclusive: string): Promise<FactRecords> {
  const vehicleIds = [...new Set(steps.flatMap((s) => (s.vehicleId ? [s.vehicleId] : [])))];
  const episodeIds = [...new Set(steps.flatMap((s) => (s.episodeId ? [s.episodeId] : [])))];
  const driverIds = [...new Set(steps.flatMap((s) => [s.driverId, s.facts?.driverId ?? null].filter((x): x is string => !!x)))];
  const [vehicles, episodes, drivers] = await Promise.all([
    inChunks<{ id: string; unit_number: string | null; samsara_vehicle_id: string | null }>(vehicleIds, (ids) => admin.from("vehicles").select("id, unit_number, samsara_vehicle_id").eq("org_id", orgId).in("id", ids)),
    inChunks<{ id: string; idle_since: string; started_lat: number | null; started_lng: number | null }>(episodeIds, (ids) => admin.from("idle_episodes").select("id, idle_since, started_lat, started_lng").eq("org_id", orgId).in("id", ids)),
    inChunks<{ id: string; samsara_driver_id: string | null; phone: string | null }>(driverIds, (ids) => admin.from("drivers").select("id, samsara_driver_id, phone").eq("org_id", orgId).in("id", ids)),
  ]);
  const samsaraVehicles = [...new Set(vehicles.flatMap((v) => (v.samsara_vehicle_id ? [v.samsara_vehicle_id] : [])))];
  const [pairings, duty] = await Promise.all([
    // Paged to the end, in the primary key's order. On 2026-12-09 this read stopped at PostgREST's 1,000 rows: 70,534
    // pairings were open in the 12-06→12-09 window (65,345 rows in the table never close), so a truck's own driver
    // could be cut off the page and the check reported a wrong pairing the worker never made (truck 781, 14:15Z).
    fetchAllPagedIn<{ vehicle_samsara_id: string; driver_samsara_id: string; start_at: string; end_at: string | null }>(samsaraVehicles, (ids) => (a, b) =>
      admin.from("driver_vehicle_assignments").select("vehicle_samsara_id, driver_samsara_id, start_at, end_at").eq("org_id", orgId).in("vehicle_samsara_id", [...ids])
        .lt("start_at", endExclusive).or(`end_at.is.null,end_at.gt.${start}`)
        .order("vehicle_samsara_id", { ascending: true }).order("driver_samsara_id", { ascending: true }).order("start_at", { ascending: true })
        .range(a, b),
    ),
    readDutySegments(admin, orgId, driverIds, start, endExclusive),
  ]);
  const group = <T, K>(xs: readonly T[], key: (x: T) => K) => {
    const m = new Map<K, T[]>();
    for (const x of xs) m.set(key(x), [...(m.get(key(x)) ?? []), x]);
    return m;
  };
  return {
    vehicles: new Map(vehicles.map((v) => [v.id, { unitNumber: v.unit_number, samsaraVehicleId: v.samsara_vehicle_id }])),
    episodes: new Map(episodes.map((e) => [e.id, { idleSince: e.idle_since, startedLat: e.started_lat, startedLng: e.started_lng }])),
    drivers: new Map(drivers.map((d) => [d.id, { samsaraDriverId: d.samsara_driver_id, phone: d.phone }])),
    pairings: new Map([...group(pairings, (p) => p.vehicle_samsara_id)].map(([k, v]) => [k, v.map((p) => ({ driverSamsaraId: p.driver_samsara_id, startAt: p.start_at, endAt: p.end_at }))])),
    duty: new Map([...group(duty, (d) => d.driverId)].map(([k, v]) => [k, v.map((d) => ({ status: d.status, startedAt: d.startedAt, endedAt: d.endedAt, writtenAt: d.writtenAt }))])),
  };
}

/** Every wrong or unverified fact behind the window's would-be acts: the detail the day's log entry quotes. */
export async function readIdlingFactFindings(admin: SupabaseClient, orgId: string, start: string, endExclusive: string): Promise<FactFinding[]> {
  const steps = await readActSteps(admin, orgId, start, endExclusive);
  if (steps.length === 0) return [];
  const records = await readFactRecords(admin, orgId, steps, start, endExclusive);
  return steps.flatMap((s) => checkStepFacts(s, records));
}

/** The email's reader (registered in `opsShadowComparisons`). */
export async function readIdlingShadowComparison(admin: SupabaseClient, orgId: string, start: string, endExclusive: string): Promise<ShadowComparison> {
  const [stops, findings] = await Promise.all([readShadow(admin, orgId, start, endExclusive), readIdlingFactFindings(admin, orgId, start, endExclusive)]);
  return {
    ...comparisonCounts(stops),
    wrongFacts: findings.filter((f) => f.verdict === "wrong").length,
    unverifiedFacts: findings.filter((f) => f.verdict === "unverified").length,
  };
}
