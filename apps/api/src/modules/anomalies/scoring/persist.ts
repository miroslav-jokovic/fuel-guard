/** Scoring persistence: atomic anomaly reconciliation + transaction outcome, then vehicle learning. */
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  RULESET_HASH,
  correlateSignals,
  computedMpg,
  tankLevelScaleGal,
  computeFillConfidence,
  effectiveBaseline,
  milesSinceLast,
  summarizeFillGates,
  type AttributionCheck,
  type RuleContext,
  type RuleResult,
  type TxnView,
  type VehicleView,
  SCORING_VERSION,
} from "@silvicom/shared";
import { getBuildInfo } from "../../../lib/buildInfo.js";
import type { ReconResult } from "./reconcile.js";
import { learnVehicleValues } from "./learnVehicle.js";
import type { ScoreOpts } from "./loaders.js";

type Assessment = ReturnType<typeof correlateSignals>;

export interface TxnOutcomeArgs {
  txn: TxnView;
  previousTxn: TxnView | null;
  intermediateGallons: number;
  assessment: Assessment;
  ruleCtx: RuleContext;
  recon: ReconResult;
  /** WP-ATTR — the fill's logbook attribution check, persisted for the UI/data-quality surfaces. */
  attribution: AttributionCheck;
  /**
   * The fill is before the org's detection start date (0439, D-CF9): no case is raised, so the fill is
   * not flagged either. The verdict's level, score and signals are still stored: they are what the
   * engine measured, and a flag with no case behind it is the Fuel Log dead end `anomalyFlagReconcile`
   * exists to clear.
   */
  beforeReset?: boolean;
}

export interface ScoringAttempt {
  id: string;
  engineVersion: string;
  resultHash: string;
}

/** Current deployed code identity, used to make persisted scoring results reproducible. */
/**
 * What produced this score: the DETECTION CONTRACT first, the build second.
 *
 * This used to return the git commit alone (or the literal string "unknown" when build info was
 * absent, which is every local run). That answers "which deploy" and not "which logic" — a README
 * typo minted a new engine version, while the Stage 3 rule corrections were indistinguishable from
 * any other push. After a rule changes, the only question that matters about a historical score is
 * "was this produced by the old logic or the new?", and a commit SHA cannot answer it without a
 * commit-to-logic map nobody maintains.
 *
 * RULESET_HASH is a content hash of the rule catalogue (ids + axes + weights + suppression), so it
 * changes when and only when the detection contract does. The commit is kept alongside it because it
 * still identifies the exact build for everything the hash deliberately excludes — context loaders,
 * capacity resolution, reconciliation. Format: `rs-<hash>+<commit>`.
 */
export function scoringEngineVersion(): string {
  return `rs-${RULESET_HASH}+${getBuildInfo().commit ?? "nocommit"}`;
}

function canonicalJson(value: unknown): string {
  const normalize = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(normalize);
    if (v && typeof v === "object") {
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(v as Record<string, unknown>).sort()) {
        out[key] = normalize((v as Record<string, unknown>)[key]);
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(normalize(value));
}

/** Stable digest of the exact persistence payload sent to the database RPC. */
export function scoringResultHash(value: unknown): string {
  return `sha256:${createHash("sha256").update(canonicalJson(value)).digest("hex")}`;
}

/**
 * DB numeric(p,s) capacity for every numeric column persist_scoring_outcome writes, keyed by outcome
 * field. `limit` is 10^(p-s): Postgres raises `numeric field overflow` when the value, ROUNDED to the
 * column's scale, reaches it.
 *
 * WHY (incident 2026-08-11). One fill with garbage input — an odometer typo or an OBD span glitch —
 * yields a computed_mpg like 14,000; `computed_mpg numeric(6,2)` caps at 9,999.99, the RPC raises
 * "numeric field overflow" (Postgres names no column), the whole nightly self-heal chain dies on that
 * single row, and it dies again every night because the poisoned row sits inside the bounded rebuild
 * window. A physically impossible value carries no information worth crashing for: it is nulled here,
 * and the field is NAMED in case_gates.out_of_range so the UI's "why" surface and any query can see
 * exactly what was dropped and why detection was limited. Rules still see the raw in-memory values —
 * this touches only what is persisted.
 */
const OUTCOME_NUMERIC_BOUNDS: Record<string, { limit: number; scale: number }> = {
  miles_since_last: { limit: 1e9, scale: 1 }, // numeric(10,1) — 0003
  computed_mpg: { limit: 1e4, scale: 2 }, // numeric(6,2)  — 0003
  samsara_odometer: { limit: 1e9, scale: 1 }, // numeric(10,1) — 0012
  samsara_nearest_station_miles: { limit: 1e6, scale: 1 }, // numeric(7,1)  — 0040
  station_lat: { limit: 1e3, scale: 6 }, // numeric(9,6)  — 0018
  station_lng: { limit: 1e3, scale: 6 }, // numeric(9,6)  — 0018
  samsara_tank_short_gal: { limit: 1e9, scale: 1 }, // numeric(10,1) — 0013
  samsara_tank_observed_gal: { limit: 1e9, scale: 1 }, // numeric(10,1) — 0013
  samsara_fuel_pct_before: { limit: 1e4, scale: 1 }, // numeric(5,1)  — 0020
  samsara_fuel_pct_after: { limit: 1e4, scale: 1 }, // numeric(5,1)  — 0028
  samsara_observed_lat: { limit: 1e3, scale: 6 }, // numeric(9,6)  — 0028
  samsara_observed_lng: { limit: 1e3, scale: 6 }, // numeric(9,6)  — 0028
};

/** Does `value` fit its column? Checked the way Postgres does: rounded to the column scale first. */
function fitsColumn(value: number, bound: { limit: number; scale: number }): boolean {
  const factor = 10 ** bound.scale;
  const rounded = Math.round(Math.abs(value) * factor) / factor;
  return rounded < bound.limit;
}

/**
 * Null every numeric outcome field its DB column cannot store (or that is not a finite number), and
 * name the dropped fields in `case_gates.out_of_range`. Exported for tests.
 */
export function sanitizeOutcomePatch(patch: Record<string, unknown>): Record<string, unknown> {
  const dropped: string[] = [];
  for (const [field, bound] of Object.entries(OUTCOME_NUMERIC_BOUNDS)) {
    const value = patch[field];
    if (value == null) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || !fitsColumn(value, bound)) {
      patch[field] = null;
      dropped.push(field);
    }
  }
  if (dropped.length) {
    const gates = (patch.case_gates ?? {}) as Record<string, unknown>;
    patch.case_gates = { ...gates, out_of_range: dropped };
  }
  return patch;
}

/**
 * Convert the computed outcome to the snake_case JSON contract consumed by Postgres, in TWO halves.
 *
 * ── WHY IT IS SPLIT (migration 0356, DATA-LIFECYCLE-PLAN Q6d) ───────────────────────────────────
 * `result_hash` hashes this whole patch, and the patch contains `samsara_recon_checked_at` — a wall
 * clock, stamped on every pass that is not `skipRecon`. So two attempts on one fill under one
 * engine version can never share a `result_hash` unless both skipped reconciliation, and the column
 * reports how often we re-asked Samsara rather than whether the judgement moved. Q6 was analysed
 * three times off that number and was wrong each time; one of those analyses rejected a real fix.
 *
 * `verdict` is the judgement and the measurements it rests on. `evidence` is everything persisted
 * alongside it: the telematics record, the reconciliation status, and the derivation stamp. When
 * evidence changes and the verdict does not, that is exactly the case `verdict_hash` exists to make
 * visible.
 *
 * ⚠ THE KEY SET COMES FROM THE `verdict` LITERAL ITSELF — `Object.keys(verdict)` below — and not
 * from a list of verdict field names kept somewhere nearby. A second list is a copy with a delay
 * fuse: the day someone adds a rule output to the patch and forgets the list, `verdict_hash` stops
 * covering it and nothing fails. There is one definition of what a verdict is, and it is the shape
 * of that object.
 *
 * ⚠ `sanitizeOutcomePatch` runs on the MERGED patch, before the verdict is read back out, because it
 * can move a field name into `case_gates.out_of_range` — and that annotation is itself part of the
 * verdict (it records why detection was limited). Sanitising the halves separately would lose it
 * from whichever half did not carry `case_gates`.
 */
export function buildTxnOutcomePatch(a: TxnOutcomeArgs): {
  patch: Record<string, unknown>;
  verdict: Record<string, unknown>;
} {
  const { txn, previousTxn, intermediateGallons, assessment, ruleCtx, recon, attribution } = a;

  /** The judgement about this fill, and the derived measurements the judgement rests on. */
  const verdict: Record<string, unknown> = {
    miles_since_last: milesSinceLast(txn, previousTxn),
    computed_mpg: computedMpg(txn, previousTxn, intermediateGallons, tankLevelScaleGal(ruleCtx.vehicle)),
    has_anomaly: !a.beforeReset && assessment.level !== "clear",
    max_severity: a.beforeReset ? null : assessment.severity,
    // WP2 "why" surface: persist the outcome even when clear, so sub-threshold signals stay visible.
    case_level: assessment.level,
    case_score: assessment.score,
    case_signals: assessment.signals,
    // Q-FUI17 (0323). Kept in its OWN column rather than folded into `case_signals`: that column is
    // counted per rule by `entityRisk` to rank trucks and drivers, and a weightless rule must not
    // move anybody up a risk list. Here it is evidence a reviewer can see and nothing more.
    case_signals_unscored: assessment.unscoredSignals,
    // WP6: WHY detection was limited on this fill (ineligible rules + the gating inputs). A verdict
    // about the verdict, so it belongs on this side of the split.
    case_gates: {
      ...summarizeFillGates(computeFillConfidence(ruleCtx)),
      fuel_balance: ruleCtx.fuelBalance ?? null,
    },
    // WP-ATTR: the logbook attribution verdict (+ the contradicting logbook truck when suspect).
    attribution_verdict: attribution.verdict,
    logbook_vehicle_id: attribution.verdict === "suspect" ? attribution.logbookVehicleId : null,
  };

  /**
   * Everything persisted alongside the judgement: the telematics record, the reconciliation status,
   * and the derivation stamp.
   *
   * `scoring_version` sits HERE and not in the verdict, which is the one placement worth arguing.
   * It identifies which generation of the rules produced the verdict — a producer stamp, not a
   * judgement — and `engineVersion` is already in the tuple both hashes are taken over. Putting a
   * second producer stamp inside the verdict half would make every SCORING_VERSION bump look like
   * every fill's verdict changing, which is precisely the failure `verdict_hash` exists to end.
   * (The nightly sweep claims the lowest stamps first, so a derivation change converges over several
   * passes instead of the three-hour full-history sweep it used to take — 0318.)
   */
  const evidence: Record<string, unknown> = {
    scoring_version: SCORING_VERSION,
    samsara_odometer: recon.crossSourceOdometer,
    samsara_odometer_at: recon.crossSourceOdometerAt,
    samsara_odometer_source: recon.crossSourceOdometerSource,
    samsara_location_matched: recon.samsaraLocationMatched,
    samsara_location_confidence: recon.locationConfidence,
    samsara_nearest_station_miles: recon.nearestStationMiles,
    station_lat: recon.stationLat,
    station_lng: recon.stationLng,
    samsara_tank_short_gal: recon.tankFillShortGal,
    samsara_tank_observed_gal: recon.tankObservedRiseGal,
    samsara_fuel_pct_before: recon.tankPctBefore,
    samsara_fuel_pct_after: recon.tankPctAfter,
    samsara_observed_state: recon.observedState,
    samsara_observed_city: recon.observedCity,
    samsara_observed_address: recon.observedAddress,
    samsara_observed_lat: recon.observedLat,
    samsara_observed_lng: recon.observedLng,
    fueling_time_basis: recon.fuelingTimeBasis,
    // The telematics-recovered instant is stored here, never over fueled_at.
    samsara_recon_at: recon.reconAt,
    samsara_recon_checked_at: recon.reconCheckedAt,
    samsara_recon_status: recon.reconStatus,
    samsara_recon_error: recon.reconError,
    samsara_recon_evidence_version: recon.reconEvidenceVersion,
  };

  const patch = sanitizeOutcomePatch({ ...verdict, ...evidence });
  // Read the verdict back OUT of the sanitised patch, by its own keys — so a value the numeric
  // bounds nulled (and named in `case_gates.out_of_range`) is hashed as the null that was actually
  // persisted, not the 14,000 MPG that was computed.
  const sanitizedVerdict = Object.fromEntries(Object.keys(verdict).map((k) => [k, patch[k]]));
  return { patch, verdict: sanitizedVerdict };
}

function casePayload(caseFired: RuleResult[]): Record<string, unknown> | null {
  const result = caseFired[0];
  if (!result) return null;
  return {
    rule_id: result.ruleId,
    severity: result.severity,
    message: result.message,
    evidence: result.evidence,
  };
}

/** Create the durable attempt before the atomic persistence call begins. */
export async function startScoringAttempt(
  admin: SupabaseClient,
  input: { orgId: string; txnId: string; engineVersion: string; resultHash: string; verdictHash: string },
): Promise<ScoringAttempt> {
  const id = randomUUID();
  const { data, error } = await admin
    .from("scoring_attempts")
    .insert({
      id,
      org_id: input.orgId,
      transaction_id: input.txnId,
      engine_version: input.engineVersion,
      result_hash: input.resultHash,
      // 0356. The payload identity above changes on every live reconciliation because the payload
      // carries a wall clock; this one changes when and only when the judgement does.
      verdict_hash: input.verdictHash,
      status: "running",
    })
    .select("id")
    .single();
  if (error) throw new Error(`[scoring] could not start attempt ${id}: ${error.message}`);
  if (!data?.id) throw new Error(`[scoring] could not start attempt ${id}: no attempt id returned`);
  return {
    id: data.id as string,
    engineVersion: input.engineVersion,
    resultHash: input.resultHash,
  };
}

/** Mark a failed persistence attempt. The original scoring error remains the primary failure. */
export async function failScoringAttempt(
  admin: SupabaseClient,
  attemptId: string,
  errorMessage: string,
): Promise<void> {
  const { data, error } = await admin
    .from("scoring_attempts")
    .update({ status: "failed", error: errorMessage, completed_at: new Date().toISOString() })
    .eq("id", attemptId)
    .eq("status", "running")
    .select("id")
    .maybeSingle();
  if (error)
    throw new Error(`[scoring] could not record failed attempt ${attemptId}: ${error.message}`);
  if (!data?.id) throw new Error(`[scoring] failed attempt ${attemptId} was not in running state`);
}

/**
 * Persist one score through the database transaction boundary. The RPC locks the transaction, reconciles
 * anomalies, updates the outcome, and marks the attempt succeeded in one commit. Repeating the same attempt
 * after a lost response is idempotent: a succeeded attempt returns without reapplying the writes.
 */
export async function persistScoringOutcome(
  admin: SupabaseClient,
  input: {
    attempt: ScoringAttempt;
    orgId: string;
    txnId: string;
    vehicleId: string | null;
    fueledAt: string;
    caseFired: RuleResult[];
    outcome: Record<string, unknown>;
  },
): Promise<{ idempotent: boolean; anomalyId: string | null }> {
  const { data, error } = await admin.rpc("persist_scoring_outcome_v2", {
    p_attempt_id: input.attempt.id,
    p_org_id: input.orgId,
    p_transaction_id: input.txnId,
    p_vehicle_id: input.vehicleId,
    p_fueled_at: input.fueledAt,
    p_engine_version: input.attempt.engineVersion,
    p_result_hash: input.attempt.resultHash,
    p_case: casePayload(input.caseFired),
    p_outcome: input.outcome,
    p_recon_checked_at: input.outcome.samsara_recon_checked_at ?? null,
    p_recon_status: input.outcome.samsara_recon_status ?? null,
    p_recon_error: input.outcome.samsara_recon_error ?? null,
    p_recon_evidence_version: input.outcome.samsara_recon_evidence_version ?? 1,
  });
  if (error)
    throw new Error(`[scoring] atomic persistence failed for ${input.txnId}: ${error.message}`);
  const result = (data ?? {}) as { idempotent?: boolean; anomaly_id?: string | null };
  return { idempotent: result.idempotent === true, anomalyId: result.anomaly_id ?? null };
}

/** Learn per-vehicle values after the atomic score commit. */
export async function learnAndUpdateVehicle(
  admin: SupabaseClient,
  txn: TxnView,
  vehicle: VehicleView,
  samsaraVehicleId: string | null,
  odometerOffsetSource: string,
  recentTxns: TxnView[],
  opts: ScoreOpts,
): Promise<void> {
  if (!txn.vehicleId) return;
  const vehUpdate: Record<string, unknown> = {};
  // vehicles.current_odometer:
  //  - Samsara-linked truck → the periodic sync owns it (OBD reading, authoritative). Never
  //    overwrite it with a driver-entered value.
  //  - Unlinked truck → LATEST entered odometer, not MAX.
  if (!samsaraVehicleId) {
    const { data: lastRow, error } = await admin
      .from("fuel_transactions")
      .select("odometer")
      .eq("vehicle_id", txn.vehicleId)
      .not("odometer", "is", null)
      .order("fueled_at", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error)
      throw new Error(
        `[scoring] could not load latest odometer for ${txn.vehicleId}: ${error.message}`,
      );
    if (lastRow?.odometer != null) vehUpdate.current_odometer = lastRow.odometer;
  }

  if (vehicle.baselineMpg == null) {
    const base = effectiveBaseline(vehicle, recentTxns);
    if (base != null) vehUpdate.baseline_mpg = base;
  }

  if (Object.keys(vehUpdate).length) {
    const { error } = await admin.from("vehicles").update(vehUpdate).eq("id", txn.vehicleId);
    if (error)
      throw new Error(`[scoring] could not update vehicle ${txn.vehicleId}: ${error.message}`);
  }

  if (!opts.skipLearn) {
    await learnVehicleValues(admin, txn.vehicleId, {
      odometerOffset: vehicle.odometerOffset ?? 0,
      odometerOffsetSource,
    });
  }
}

export { casePayload };
