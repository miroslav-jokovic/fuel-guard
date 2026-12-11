// src/orchestration/ — the sanctioned home of cross-module chains (program step P1.8). This one is the
// warning desk's tick (WARNING-DESK-PLAN WD2/WD3): the desk's rules (followups) decide what the Samsara
// collector reads, the collector writes its staging, and the desk turns it into follow-ups. Composed
// from each owner's exported interface; no table is named here.
import type { SupabaseClient } from "@supabase/supabase-js";
import { alertRuleKey, isEvidenceOnlyAlert, resolveFollowUpRules, SAMSARA_WARNINGS_INTERVAL_MS, type WarningSource } from "@silvicom/shared";
import type { Env } from "../env.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import {
  listActiveWarnings,
  listSubjectWarnings,
  listWarningsUpdatedSince,
  NoSamsaraTokenError,
  readAlertConfigurations,
  syncSamsaraWarnings,
  type WarningsSyncResult,
} from "../modules/samsara/index.js";
import { evaluateFollowUps, readRuleOverrides, type EvaluateResult } from "../modules/followups/index.js";
import { readSharedLoginSamsaraIds } from "../modules/roster/index.js";
import { finishJob, lastDoneJob, startJob, startJobHeartbeat, JobConflictError } from "../modules/org/index.js";
import { enqueueJob } from "../queue/enqueue.js";
import { orgsToSync } from "../modules/samsara/lib/tierRunner.js";
import { ringUrgentFollowUps } from "./warningDeskBell.js";
import { supabaseOpsStore } from "../modules/ops/index.js";
import { startTireRuns, tiresWorldReader, trailerTiresWorldReader } from "./playbooks/tires/index.js";
import {
  detectRepairSignals,
  detectTireHandoffs,
  repairsDetectorReaders,
  repairsTireReaders,
  startRepairsRunsForOrg,
  type RepairsDetectorResult,
  type TireDetectorResult,
} from "./playbooks/repairs/index.js";

/**
 * Every five minutes (D-WD2): a call made about a warning an hour old is a call about the past. Read from shared
 * since ORC-P3, because the trailer tire lamps are read inside this tick and the feed catalogue states their
 * cadence (`SAMSARA_WARNINGS_INTERVAL_MS`, feed `atis`) — one number, not two.
 */
export const WARNING_DESK_INTERVAL_MS = SAMSARA_WARNINGS_INTERVAL_MS;
/** First tick after the deploy window (docs/MIGRATION-DISCIPLINE.md §the-deploy-window). */
const FIRST_DELAY_MS = 6 * 60_000;
/** Re-evaluate what changed since the last good pass, less this overlap; at most this far back. */
const EVALUATE_OVERLAP_MS = 10 * 60_000;
const EVALUATE_MAX_LOOKBACK_MS = 8 * 86_400_000;

export interface WarningDeskResult {
  sync: WarningsSyncResult;
  evaluate: EvaluateResult;
  /** Bell notifications written for follow-ups opened urgent this pass (D-WD14). */
  rang: number;
  /** Tire runs started this pass (ORC-T1); null when the detector failed, which never fails the pass. */
  tireRuns: { tires: number; trailerTires: number } | null;
  /**
   * Breakdown cases opened or updated this pass: from stop lamps and open DVIRs (RW-R1d) and from the tire workers'
   * hand-offs (RW-R1t). Each is null when its detector failed; `failed` counts those (0–2) — D-RW66: a detector
   * failure must be visible before any worker is on, and this count is what MAIN's alarm reads.
   */
  repairCases: { signals: RepairsDetectorResult | null; tires: TireDetectorResult | null; failed: number };
  /** RW-R3: road-worker runs started over this org's open breakdown cases; null when starting them failed (logged). */
  repairRuns: number | null;
}

/**
 * ORC-T1: start a run per open truck tire episode and per lit trailer lamp. Here because this pass already reads the
 * lamps every five minutes (feed `atis`), and the TPMS poll folds episodes on the same five minutes — no new
 * scheduler (docs/WORKER-DEPLOYMENT.md). It runs after the desk's own work and never fails it: the desk's follow-ups
 * are the system of record, and the tire playbooks only watch beside them.
 */
async function detectTireRuns(admin: SupabaseClient, orgId: string, now: Date): Promise<WarningDeskResult["tireRuns"]> {
  try {
    const store = supabaseOpsStore(admin);
    const [trucks, trailers] = await Promise.all([tiresWorldReader(admin, store)(orgId, now), trailerTiresWorldReader(admin, store)(orgId, now)]);
    return await startTireRuns(store, orgId, trucks, trailers);
  } catch (e) {
    console.error(`[warning-desk] tire detector failed for org ${orgId}:`, e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * RW-R1d (REPAIR-WORKER-PLAN D-RW15, D-RW38): every still-active red STOP lamp and open DVIR defect opens, or adds
 * one event to, its unit's ONE breakdown case; RW-R1t (D-RW42, D-RW44) does the same for the tire workers'
 * hand-offs. Here because this pass has just collected those very warnings (sources `lamp`, `dvir`) — no new
 * scheduler (docs/WORKER-DEPLOYMENT.md) — and it reads a kind only when this pass collected its source cleanly (R#7),
 * so a failed Samsara read never opens a case from a lamp that may have gone dark since. Like the tire detector it
 * runs after the desk's own work and never fails it; a detector that throws is logged and counted (`failed`,
 * D-RW66). It ships off three ways (`repairs/detector.ts`): `repairs_cases` has no settings row, so it is in Shadow;
 * `roadrepair` is off; and below `act` it writes nothing. While off it costs one settings read per org per pass.
 */
async function detectRepairCases(admin: SupabaseClient, env: Env, orgId: string, now: Date, sync: WarningsSyncResult): Promise<WarningDeskResult["repairCases"]> {
  const store = supabaseOpsStore(admin);
  // RW-R1t: the tire hand-offs ride the same pass — the TPMS poll folds episodes on the same five minutes, and the
  // trailers' standing is a daily fact the door dedups by its streak key (D-RW42). R#7: the signal detector reads
  // only the kinds whose source this pass collected cleanly (`collectedSources`).
  return runRepairDetectors(orgId, {
    signal: () => detectRepairSignals(repairsDetectorReaders(admin, store, env), orgId, collectedSources(sync)),
    tire: () => detectTireHandoffs(repairsTireReaders(admin, store, env), orgId, now),
  });
}

/**
 * RW-R3 (MAIN, 2026-12-11): start the road worker's runs over the org's open breakdown cases, right after the
 * detectors that open and update them, so a case a lamp opened this pass gets its run this pass. Nothing while
 * `roadrepair` is off (`startRepairsRunsForOrg`'s own gate, D-RW18); one run per case version (`startRepairsRuns`).
 * Like the detectors it never fails the desk's pass.
 */
async function startRepairRuns(admin: SupabaseClient, orgId: string): Promise<number | null> {
  try {
    return (await startRepairsRunsForOrg(admin, supabaseOpsStore(admin), orgId)).started;
  } catch (e) {
    console.error(`[warning-desk] repairs run start failed for org ${orgId}:`, e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * Each detector fails alone (T1#1): one that throws is logged, its result is null, the other still runs, and the pass
 * goes on. `failed` counts them for D-RW66's alarm.
 */
export async function runRepairDetectors(
  orgId: string,
  run: { signal: () => Promise<RepairsDetectorResult>; tire: () => Promise<TireDetectorResult> },
): Promise<WarningDeskResult["repairCases"]> {
  const guarded = async <T>(what: string, go: () => Promise<T>): Promise<T | null> => {
    try {
      return await go();
    } catch (e) {
      console.error(`[warning-desk] repairs ${what} detector failed for org ${orgId}:`, e instanceof Error ? e.message : e);
      return null;
    }
  };
  const signals = await guarded("signal", run.signal);
  const tires = await guarded("tire", run.tire);
  const signal = signals === null ? 1 : 0;
  const tire = tires === null ? 1 : 0;
  // D-RW66: ONE JSON line per pass with a failure — the CloudWatch metric filter in
  // infra/server/cloudwatch/repair-detectors.sh counts it. Written only on a failure: a clean pass writes nothing, and
  // the alarm treats no data as fine (the desk's own dead-man is the job ledger's, not this alarm's).
  if (signal + tire > 0) console.log(JSON.stringify({ opsMetric: "repairDetector", orgId, failed: signal + tire, signal, tire }));
  return { signals, tires, failed: signal + tire };
}

/**
 * The warning sources this pass's sync read without an error (R#7): a source it never ran (its desk rule is off)
 * or one that failed leaves its stored `still_active` rows as old as its last good read. `not due` (HOS's own
 * interval) still counts as collected — the source is current by its own cadence.
 */
export function collectedSources(sync: WarningsSyncResult): ReadonlySet<WarningSource> {
  const out = new Set<WarningSource>();
  for (const [source, r] of Object.entries(sync) as [WarningSource, NonNullable<WarningsSyncResult[WarningSource]>][]) {
    if (!r.error && (r.skipped === undefined || r.skipped === "not due")) out.add(source);
  }
  return out;
}

/** One org's pass: rules → collect → evaluate. A collector failure still evaluates what was collected. */
export async function runWarningDesk(admin: SupabaseClient, env: Env, orgId: string, now: Date): Promise<WarningDeskResult> {
  const configs = await readAlertConfigurations(admin, env, orgId);
  const rules = resolveFollowUpRules(configs, await readRuleOverrides(admin, orgId));
  const enabled = rules.filter((r) => r.enabled);
  const sources = new Set<WarningSource>(enabled.map((r) => r.source));
  // Samsara's idle alerts are collected though their desk rule is off: the idle-text detector attaches
  // each incident to its own episode as evidence (IDLE-TEXTS D-IT1). With the rule off, `decideOpen`
  // opens no follow-up for them, so collecting them changes nothing on the desk.
  const alertConfigs = configs.filter((c) => isEvidenceOnlyAlert(c) || enabled.some((r) => r.key === alertRuleKey(c.id)));
  if (alertConfigs.length > 0) sources.add("alert");

  let sync: WarningsSyncResult;
  let syncError: Error | null = null;
  try {
    sync = await syncSamsaraWarnings(admin, env, orgId, { now, sources, alertConfigs });
  } catch (e) {
    if (e instanceof NoSamsaraTokenError) throw e;
    syncError = e instanceof Error ? e : new Error(String(e));
    sync = (e as { result?: WarningsSyncResult }).result ?? {};
  }

  const lastGood = await lastDoneJob(admin, orgId, "warning_desk");
  const lastMs = lastGood?.started_at ? Date.parse(lastGood.started_at) : NaN;
  const sinceMs = Math.max(
    now.getTime() - EVALUATE_MAX_LOOKBACK_MS,
    Number.isFinite(lastMs) ? lastMs - EVALUATE_OVERLAP_MS : -Infinity,
  );
  const evaluate = await evaluateFollowUps(admin, orgId, {
    now,
    rules,
    sinceIso: new Date(sinceMs).toISOString(),
    sharedLogins: await readSharedLoginSamsaraIds(admin, orgId),
    readers: {
      updatedSince: (since) => listWarningsUpdatedSince(admin, orgId, since),
      active: (kinds) => listActiveWarnings(admin, orgId, kinds),
      subject: (q) => listSubjectWarnings(admin, orgId, q),
    },
  });

  // The bell never fails the pass: the follow-up is open and on the list either way.
  let rang = 0;
  try {
    rang = await ringUrgentFollowUps(admin, orgId, evaluate.urgentOpened, rules);
  } catch (e) {
    console.error(`[warning-desk] urgent bell failed for org ${orgId}:`, e instanceof Error ? e.message : e);
  }

  const tireRuns = await detectTireRuns(admin, orgId, now);
  const repairCases = await detectRepairCases(admin, env, orgId, now, sync);
  const repairRuns = await startRepairRuns(admin, orgId);

  if (syncError) {
    const err = new Error(`${syncError.message} (evaluated: ${evaluate.opened} opened, ${evaluate.refreshed} refreshed)`);
    throw err;
  }
  return { sync, evaluate, rang, tireRuns, repairCases, repairRuns };
}

/** The tick, in-process or queued, through the jobs ledger like every Samsara tier (one run per org at a time). */
export function startWarningDeskScheduler(env: Env): void {
  if (env.SAMSARA_SYNC_HOURS === 0) return; // the Samsara kill switch stops this tier too
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const admin = getSupabaseAdmin(env);
      for (const orgId of await orgsToSync(admin, env)) {
        if (env.JOB_EXECUTION_MODE === "queue") {
          try {
            await enqueueJob(admin, "warning_desk", { orgId });
          } catch (e) {
            if (!(e instanceof JobConflictError)) console.error(`[warning-desk] enqueue failed for org ${orgId}:`, e instanceof Error ? e.message : e);
          }
          continue;
        }
        let jobId: string;
        try {
          jobId = await startJob(admin, orgId, "warning_desk");
        } catch (e) {
          if (e instanceof JobConflictError) continue;
          throw e;
        }
        const stopHeartbeat = startJobHeartbeat(admin, jobId);
        try {
          const r = await runWarningDesk(admin, env, orgId, new Date());
          await finishJob(admin, jobId, { status: "done", stats: { ...r } });
        } catch (e) {
          if (e instanceof NoSamsaraTokenError) {
            await finishJob(admin, jobId, { status: "done", stats: { skipped: "no token" } });
          } else {
            await finishJob(admin, jobId, { status: "failed", error: e instanceof Error ? e.message : String(e) });
            console.error(`[warning-desk] org ${orgId} failed:`, e instanceof Error ? e.message : e);
          }
        } finally {
          stopHeartbeat();
        }
      }
    } catch (e) {
      console.error("[warning-desk] tick failed:", e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, FIRST_DELAY_MS);
  setInterval(tick, WARNING_DESK_INTERVAL_MS);
  console.log("[warning-desk] enabled — Samsara warnings → follow-ups every 5m");
}
