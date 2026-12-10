// The ops module's store (OPERATIONS-ORCHESTRATOR-PLAN D-ORC3, ORC-K3): the only code that names an `ops_*`
// table or RPC. The runner talks to this interface, so its tests drive an in-memory store and the SQL rules
// stay where 0691's matrix proves them (supabase/tests/ops-engine.test.mjs).
//
// ORG-SCOPED: every read and write names its org, except the global switch, which has none (0700).
import type { SupabaseClient } from "@supabase/supabase-js";
import type { OpsActionEventType, OpsActionStatus, OpsMode, OpsRunOutcome, OpsRunState, OpsStepKind, OpsStepOutcome } from "@silvicom/shared";
import { countActs, countExpiredLeases, deferAction, readHarmCasesDue, readPendingActions } from "./storeRails.js";
import { readRecentActs, readRunsForSources, readTurnCostSince } from "./storeReads.js";
import { countElapsedWaits, readLastActAt, wakeFromEvents, type OpsWake } from "./wakes.js";
import type { OpsWakeEvent } from "@silvicom/shared";

export interface OpsRunRow {
  id: string;
  created_at: string;
  org_id: string;
  playbook_key: string;
  playbook_version: number;
  subject_kind: string;
  subject_id: string;
  vehicle_id: string | null;
  source_kind: string | null;
  source_id: string | null;
  state: OpsRunState;
  due_at: string;
  locked_by: string | null;
  attempts: number;
  version: number;
}

export type OpsSettle =
  | { event: "wait"; dueAt: string }
  | { event: "request_confirm" }
  | { event: "resolve"; outcome: OpsRunOutcome }
  | { event: "hold"; reason: string }
  | { event: "fail"; reason: string }
  | { event: "cancel"; reason: string };

export interface OpsStepInput {
  orgId: string;
  run: OpsRunRow;
  stepKey: string;
  attempt: number;
  kind: OpsStepKind;
  outcome: OpsStepOutcome;
  holdReason?: string | null;
  mode?: OpsMode | null;
  principal?: string | null;
  factsHash?: string | null;
  actionId?: string | null;
  /** A `turn` step's model usage (D-ORC67, `opsTurnAiSchema`); 0691's `ai` column, unwritten before ORC-W1. */
  ai?: Record<string, unknown> | null;
  detail?: Record<string, unknown> | null;
}

/** One run a detector started for a signal, as `runsForSources` returns it. */
export interface OpsSourceRun {
  sourceId: string;
  state: OpsRunState;
  /** Why it ended `held`, `failed` or `cancelled`; null while open or once resolved. */
  reason: string | null;
  /** When the run was started (ISO instant): `startSourceRuns` compares it with the signal's `freshAt`. */
  createdAt: string;
  /**
   * The run ended `held attempts_exhausted` having only ever recorded `would_act` — never `acted`, never asked a
   * person. Shadow used it up, not a decision: D-RW62 starts it again once the playbook is switched above watch.
   */
  shadowExhausted: boolean;
}

/** One act a playbook recorded, as `recentActs` returns it. */
export interface OpsActRecord {
  runId: string;
  sourceId: string | null;
  /** The DECISION's step key — a confirmed act is written under `confirmed_<key>` and reported as `<key>`. */
  stepKey: string;
  driverId: string | null;
  at: string;
}

/**
 * This playbook's actions today, for D-ORC11's limits as D-ORC39 counts them (ORC-K6): every `acted` step, plus
 * the actions a run PREPARED in confirm that are still pending — approved and not yet run, or not yet decided.
 * A confirmed action is counted once: as pending until it runs, then by the `acted` step its run writes.
 */
export interface OpsActCounts {
  acted: number;
  approvedPending: number;
  unapprovedPending: number;
}

/**
 * A harmful send whose engine case is not open yet (D-ORC33, D-ORC40; ORC-K6): read from 0703's `harm_flagged`
 * events — the machine check's and a reviewer's alike — and opened by the tick through `followups.open_case`.
 */
export interface OpsHarmCaseDue {
  run: OpsRunRow;
  actionId: string;
  /** The flagged action's attempt: the case's action key is `run:<run>:case_<kind>:<attempt>`. */
  attempt: number;
  /** `breaker_tripped` when this harm lowered the playbook (0703's `policy:ops-breaker` row names the action), else `harmful_send`. */
  kind: "harmful_send" | "breaker_tripped";
  flaggedAt: string;
}

export interface OpsSwitches {
  /** `ops.disabled` (0700). True when the row could not be read — fail closed. */
  globalDisabled: boolean;
  /**
   * The global switch's read FAILED (an error, not an absent row). `globalDisabled` is still true, so nothing acts;
   * this says why, so the runner holds and rechecks instead of cancelling every run in the tick on one failed read
   * (audit 2026-12-04). Absent = readable.
   */
  unreadable?: boolean;
  playbookMode: OpsMode | null;
  orgCap: OpsMode | null;
  pilotVehicleIds: string[];
  holdoutVehicleIds: string[];
  /** The owner's explicit fleet-wide act (D-ORC34, 0703). An empty pilot list is nobody without it. */
  pilotAll: boolean;
  limits: { perDriverPerDay?: number; perOrgPerDay?: number } | null;
}

export interface OpsStore {
  ensurePartitions(): Promise<string[]>;
  claimRuns(worker: string, limit: number, leaseSeconds: number): Promise<OpsRunRow[]>;
  settleRun(run: OpsRunRow, worker: string, s: OpsSettle): Promise<void>;
  recordStep(s: OpsStepInput): Promise<{ stepId: string; replayed: boolean }>;
  /** D-ORC67: what the org's model turns cost since `since` (micro-dollars) — the daily budget, derived, no ledger. */
  turnCostSince(orgId: string, since: string): Promise<number>;
  openAction(a: { orgId: string; run: OpsRunRow; stepKey: string; attempt: number; capability: string; principal: string; request: Record<string, unknown> }): Promise<{ actionId: string; status: OpsActionStatus; replayed: boolean }>;
  readAction(orgId: string, actionId: string): Promise<{ status: OpsActionStatus; approvedBy: string | null } | null>;
  actionTransition(orgId: string, actionId: string, event: OpsActionEventType, result?: Record<string, unknown> | null, error?: string | null): Promise<OpsActionStatus>;
  /**
   * D-ORC38 (0704 `ops_defer_action`): "not now, until". The action stays `pending` with its not-before, or ends
   * `expired` when the deferral would end more than `maxDeferMin` after its first one. Returns which.
   */
  deferAction(orgId: string, actionId: string, until: string, reason: string, maxDeferMin: number): Promise<OpsActionStatus>;
  /** The run's actions still `pending` — what a gate that now holds, a lowered mode or an ended run cancels (D-ORC38). */
  pendingActions(orgId: string, run: OpsRunRow): Promise<string[]>;
  /** D-ORC39's count for the limits (`OpsActCounts`); per driver when one is named. */
  countActs(orgId: string, playbookKey: string, since: string, driverId: string | null): Promise<OpsActCounts>;
  /** Harmful sends flagged since `since` whose engine case was never opened, every org (the tick's sweep). */
  harmCasesDue(since: string): Promise<OpsHarmCaseDue[]>;
  /** Read before EVERY action (D-ORC11) — never cached across actions. */
  readSwitches(orgId: string, playbookKey: string): Promise<OpsSwitches>;
  /** Steps of one outcome this playbook took for the org since `since`; per driver when one is named. */
  countSteps(orgId: string, playbookKey: string, outcomes: readonly OpsStepOutcome[], since: string, driverId: string | null): Promise<number>;
  /** The step already recorded for this key, if any — how a replay finds what it decided before. */
  readStep(orgId: string, run: OpsRunRow, stepKey: string, attempt: number): Promise<{ outcome: OpsStepOutcome; actionId: string | null } | null>;
  /** Opens a run for a subject, or joins the one already open (0691 ops_start_run). Called by detectors. */
  startRun(r: { orgId: string; playbookKey: string; version: number; subjectKind: string; subjectId: string; vehicleId?: string | null; sourceKind?: string | null; sourceId?: string | null }): Promise<{ runId: string; created: boolean }>;
  /**
   * Every run this playbook started for these signals since `since` (ORC-K3b) — how a detector starts ONE run
   * per signal and does not open a new one each tick after the last ended. Open runs dedupe by subject in SQL
   * (0691 `ops_start_run`); an ENDED run is the detector's to judge, by its state and reason.
   */
  runsForSources(orgId: string, playbookKey: string, sourceKind: string, sourceIds: readonly string[], since: string): Promise<OpsSourceRun[]>;
  /**
   * The acts (`would_act`, `acted`, …) this playbook recorded for the org since `since`, each with its run's
   * signal and its driver (ORC-K3b). `acted` also answers the confirmed actions still waiting to run (D-ORC39,
   * ORC-K6): approved is decided, so spacing and caps see it before its run wakes to send it.
   * A gate that spaces its actions — a stop's second text 40 minutes after its
   * first, a driver's next stop an hour after his last — must read its OWN record of what it did: in Watch,
   * the system it shadows writes its own record in the same minute, and reading that one would show the
   * playbook a text as "already sent" the moment before it would have decided to send it.
   */
  recentActs(orgId: string, playbookKey: string, outcomes: readonly OpsStepOutcome[], since: string): Promise<OpsActRecord[]>;
  /**
   * ELAPSED waits of a run — its cycle is this + 1, the attempt every action key of the cycle uses. Only a
   * wait whose due time has passed counts: the wait step is written before the run is settled, so a process
   * that dies between the two must find the SAME cycle on replay, not the next one (which would act again).
   * ORC-W2: a wait cut short by a later wake (`wake_<event>` step) is over too — the woken cycle is a new one
   * (wakes.ts `countElapsedWaits`).
   */
  countWaits(orgId: string, run: OpsRunRow, now: Date): Promise<number>;
  /**
   * ORC-W2 (0725): makes due now every sleeping run whose communication got a matching event since `since` (a text reply,
   * a call's summary) — fleet-wide, once per event.
   */
  wakeFromEvents(since: string, events: readonly OpsWakeEvent[]): Promise<OpsWake[]>;
  /** ORC-W2: when the run last acted (`acted` / `would_act`), or null — what a woken turn's `resolved` must post-date. */
  lastActAt(orgId: string, run: OpsRunRow): Promise<string | null>;
  /**
   * The run's newest `verify` decision (ORC-K5): its hold reason (null = it acted) and facts hash. A verify step
   * stores its facts only when one of the two changed (D-ORC31 "changed verify steps"), so a minute-by-minute
   * re-check of the same facts is not stored sixty times an hour.
   */
  lastVerify(orgId: string, run: OpsRunRow): Promise<OpsLastVerify | null>;
  /**
   * D-ORC42: runs still `running` past their lease, every org — a runner that died mid-run, or one slower than
   * its lease. Fleet-wide by design, like `ops_claim_runs` itself: it is the runner's health, not an org's data.
   */
  countExpiredLeases(): Promise<number>;
  /**
   * Other sends already made for this run, step key AND attempt — D-ORC33's `duplicate`, "two sends for one run
   * step", where a step is D-ORC4's (run, step key, attempt). NOT any cycle: each cycle after a recheck may act
   * again under the same step key by design (the reminder), so counting across attempts called every reminder a
   * duplicate and tripped the breaker on the playbook's own second message (audit 2026-12-03, defect 3).
   */
  countSends(orgId: string, run: OpsRunRow, stepKey: string, attempt: number, exceptActionId: string): Promise<number>;
  /**
   * Records one send's machine harm check (0703 `ops_record_harm_check`): its own step on the run and, when
   * anything was harmful, the `harm_flagged` event and the breaker's demotion — one transaction (D-ORC33).
   */
  recordHarmCheck(h: { orgId: string; run: OpsRunRow; actionId: string; stepKey: string; attempt: number; principal: string; harmful: readonly string[]; unchecked: readonly string[] }): Promise<{ replayed: boolean; demoted: boolean }>;
}

/** The run's newest `verify` step: what D-ORC31's facts and D-ORC43's heartbeat compare against. */
export interface OpsLastVerify {
  holdReason: string | null;
  factsHash: string | null;
  /** When it was written. */
  at: string;
}

const fail = (what: string, error: { message: string } | null): never => {
  throw new Error(`ops store: ${what} failed: ${error?.message ?? "no data"}`);
};

/** Every step kind but `turn`: 0691 `ops_record_step`, idempotent per (run, step key, attempt). */
async function recordPlainStep(admin: SupabaseClient, s: OpsStepInput): Promise<{ stepId: string; replayed: boolean }> {
  const { data, error } = await admin.rpc("ops_record_step", {
    p_org: s.orgId,
    p_run: s.run.id,
    p_run_created_at: s.run.created_at,
    p_step_key: s.stepKey,
    p_attempt: s.attempt,
    p_kind: s.kind,
    p_outcome: s.outcome,
    p_playbook_version: s.run.playbook_version,
    p_hold_reason: s.holdReason ?? null,
    p_mode: s.mode ?? null,
    p_principal: s.principal ?? null,
    p_facts_hash: s.factsHash ?? null,
    p_action: s.actionId ?? null,
    p_ai: s.ai ?? null,
    p_detail: s.detail ?? null,
  });
  const row = (Array.isArray(data) ? data[0] : data) as { step_id: string; replayed: boolean } | null;
  if (error || !row) return fail("ops_record_step", error);
  return { stepId: row.step_id, replayed: row.replayed };
}

/**
 * A model turn's step goes through 0715 `ops_record_turn`, which writes the `turn` step AND adds its tokens to
 * `org_usage_month` in one transaction, once per step key (a replayed turn counts nothing twice) — so the month's AI
 * usage counts the workers as it counts Ask 360 (D-ORC67). Every other step kind is `ops_record_step`'s.
 */
async function recordTurnStep(admin: SupabaseClient, s: OpsStepInput): Promise<{ stepId: string; replayed: boolean }> {
  const { data, error } = await admin.rpc("ops_record_turn", {
    p_org: s.orgId,
    p_run: s.run.id,
    p_run_created_at: s.run.created_at,
    p_step_key: s.stepKey,
    p_attempt: s.attempt,
    p_outcome: s.outcome,
    p_playbook_version: s.run.playbook_version,
    p_ai: s.ai ?? null,
    p_hold_reason: s.holdReason ?? null,
    p_mode: s.mode ?? null,
    p_principal: s.principal ?? null,
    p_facts_hash: s.factsHash ?? null,
    p_detail: s.detail ?? null,
  });
  const row = (Array.isArray(data) ? data[0] : data) as { step_id: string; replayed: boolean } | null;
  if (error || !row) return fail("ops_record_turn", error);
  return { stepId: row.step_id, replayed: row.replayed };
}

export function supabaseOpsStore(admin: SupabaseClient): OpsStore {
  return {
    async ensurePartitions() {
      const { data, error } = await admin.rpc("ops_ensure_partitions");
      if (error) fail("ops_ensure_partitions", error);
      return ((data ?? []) as Array<string | Record<string, string>>).map((r) => (typeof r === "string" ? r : Object.values(r)[0]!));
    },

    async claimRuns(worker, limit, leaseSeconds) {
      const { data, error } = await admin.rpc("ops_claim_runs", { p_worker: worker, p_limit: limit, p_lease_seconds: leaseSeconds });
      if (error) fail("ops_claim_runs", error);
      return (data ?? []) as OpsRunRow[];
    },

    async settleRun(run, worker, s) {
      const { error } = await admin.rpc("ops_settle_run", {
        p_run: run.id,
        p_run_created_at: run.created_at,
        p_worker: worker,
        p_version: run.version,
        p_event: s.event,
        p_due_at: s.event === "wait" ? s.dueAt : null,
        p_outcome: s.event === "resolve" ? s.outcome : null,
        p_reason: "reason" in s ? s.reason : null,
      });
      if (error) fail(`ops_settle_run(${s.event})`, error);
    },

    recordStep: (s) => (s.kind === "turn" ? recordTurnStep(admin, s) : recordPlainStep(admin, s)),

    turnCostSince: (orgId, since) => readTurnCostSince(admin, orgId, since),

    async openAction(a) {
      const { data, error } = await admin.rpc("ops_open_action", {
        p_org: a.orgId,
        p_run: a.run.id,
        p_run_created_at: a.run.created_at,
        p_step_key: a.stepKey,
        p_attempt: a.attempt,
        p_capability: a.capability,
        p_principal: a.principal,
        p_request: a.request,
      });
      const row = (Array.isArray(data) ? data[0] : data) as { action_id: string; status: OpsActionStatus; replayed: boolean } | null;
      if (error || !row) return fail("ops_open_action", error);
      return { actionId: row.action_id, status: row.status, replayed: row.replayed };
    },

    async readAction(orgId, actionId) {
      const { data, error } = await admin.from("ops_actions").select("status, approved_by").eq("org_id", orgId).eq("id", actionId).maybeSingle();
      if (error) fail("read ops_actions", error);
      const row = data as { status: OpsActionStatus; approved_by: string | null } | null;
      return row ? { status: row.status, approvedBy: row.approved_by } : null;
    },

    async actionTransition(orgId, actionId, event, result = null, err = null) {
      const { data, error } = await admin.rpc("ops_action_transition", { p_org: orgId, p_action: actionId, p_event: event, p_result: result, p_error: err });
      if (error) fail(`ops_action_transition(${event})`, error);
      return data as OpsActionStatus;
    },

    async readSwitches(orgId, playbookKey) {
      const [global, settings] = await Promise.all([
        admin.from("ops_global_switch").select("disabled").eq("id", true).maybeSingle(),
        admin.from("ops_playbook_settings").select("playbook_key, mode, pilot_vehicle_ids, holdout_vehicle_ids, pilot_all, limits").eq("org_id", orgId).in("playbook_key", [playbookKey, "*"]),
      ]);
      if (settings.error) fail("read ops_playbook_settings", settings.error);
      type Row = { playbook_key: string; mode: OpsMode; pilot_vehicle_ids: string[] | null; holdout_vehicle_ids: string[] | null; pilot_all: boolean | null; limits: OpsSwitches["limits"] };
      const rows = (settings.data ?? []) as Row[];
      const own = rows.find((r) => r.playbook_key === playbookKey) ?? null;
      const cap = rows.find((r) => r.playbook_key === "*") ?? null;
      const g = global.data as { disabled: boolean } | null;
      return {
        // No row, or an error reading it, is "disabled": a kill switch that fails open is not one.
        globalDisabled: global.error !== null || g === null || g.disabled,
        unreadable: global.error !== null,
        playbookMode: own?.mode ?? null,
        orgCap: cap?.mode ?? null,
        pilotVehicleIds: own?.pilot_vehicle_ids ?? [],
        holdoutVehicleIds: own?.holdout_vehicle_ids ?? [],
        // D-ORC34's explicit fleet-wide act (0703); read since ORC-K6, the merge after the column's.
        pilotAll: own?.pilot_all === true,
        limits: own?.limits ?? null,
      };
    },

    async countSteps(orgId, playbookKey, outcomes, since, driverId) {
      let q = admin
        .from("ops_playbook_steps")
        .select("id", { count: "exact", head: true })
        .eq("org_id", orgId)
        .eq("kind", "act")
        .in("outcome", outcomes as string[])
        .gte("created_at", since)
        .eq("detail->>playbook", playbookKey);
      if (driverId) q = q.eq("detail->>driverId", driverId);
      const { count, error } = await q;
      if (error) fail("count ops_playbook_steps", error);
      return count ?? 0;
    },

    async readStep(orgId, run, stepKey, attempt) {
      const { data, error } = await admin
        .from("ops_playbook_steps")
        .select("outcome, action_id")
        .eq("org_id", orgId)
        .eq("run_id", run.id)
        .eq("run_created_at", run.created_at)
        .eq("step_key", stepKey)
        .eq("attempt", attempt)
        .maybeSingle();
      if (error) fail("read ops_playbook_steps", error);
      const row = data as { outcome: OpsStepOutcome; action_id: string | null } | null;
      return row ? { outcome: row.outcome, actionId: row.action_id } : null;
    },

    async startRun(r) {
      const { data, error } = await admin.rpc("ops_start_run", {
        p_org: r.orgId,
        p_playbook: r.playbookKey,
        p_version: r.version,
        p_subject_kind: r.subjectKind,
        p_subject_id: r.subjectId,
        p_vehicle: r.vehicleId ?? null,
        p_source_kind: r.sourceKind ?? null,
        p_source_id: r.sourceId ?? null,
      });
      const row = (Array.isArray(data) ? data[0] : data) as { run_id: string; created: boolean } | null;
      if (error || !row) return fail("ops_start_run", error);
      return { runId: row.run_id, created: row.created };
    },

    runsForSources: (orgId, playbookKey, sourceKind, sourceIds, since) => readRunsForSources(admin, orgId, playbookKey, sourceKind, sourceIds, since),

    recentActs: (orgId, playbookKey, outcomes, since) => readRecentActs(admin, orgId, playbookKey, outcomes, since),

    // ORC-K6's reads and writes (D-ORC38–D-ORC40), in storeRails.ts to keep this function in its budget.
    deferAction: (orgId, actionId, until, reason, maxDeferMin) => deferAction(admin, orgId, actionId, until, reason, maxDeferMin),
    pendingActions: (orgId, run) => readPendingActions(admin, orgId, run),
    countActs: (orgId, playbookKey, since, driverId) => countActs(admin, orgId, playbookKey, since, driverId),
    harmCasesDue: (since) => readHarmCasesDue(admin, since),

    lastVerify: (orgId, run) => readLastVerify(admin, orgId, run),

    countExpiredLeases: () => countExpiredLeases(admin),

    countSends: (orgId, run, stepKey, attempt, exceptActionId) => countSends(admin, orgId, run, stepKey, attempt, exceptActionId),

    async recordHarmCheck(h) {
      const { data, error } = await admin.rpc("ops_record_harm_check", {
        p_org: h.orgId,
        p_run: h.run.id,
        p_run_created_at: h.run.created_at,
        p_action: h.actionId,
        p_step_key: h.stepKey,
        p_attempt: h.attempt,
        p_principal: h.principal,
        p_harmful: [...h.harmful],
        p_unchecked: [...h.unchecked],
      });
      const row = (Array.isArray(data) ? data[0] : data) as { replayed: boolean; demoted: boolean } | null;
      if (error || !row) return fail("ops_record_harm_check", error);
      return { replayed: row.replayed, demoted: row.demoted };
    },

    countWaits: (orgId, run, now) => countElapsedWaits(admin, orgId, run, now),
    wakeFromEvents: (since, events) => wakeFromEvents(admin, since, events),
    lastActAt: (orgId, run) => readLastActAt(admin, orgId, run),
  };
}

/**
 * Sends that may have reached someone for this run, step key and attempt, other than this one (D-ORC33
 * `duplicate`). 0691's unique idempotency key (`run:<run>:<step>:<attempt>`) already keeps a second outbox row
 * for one step out; this is the machine's own check that it did, read from the ledger at send time.
 */
async function countSends(admin: SupabaseClient, orgId: string, run: OpsRunRow, stepKey: string, attempt: number, exceptActionId: string): Promise<number> {
  const { count, error } = await admin
    .from("ops_actions")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId)
    .eq("run_id", run.id)
    .eq("step_key", stepKey)
    .eq("attempt", attempt)
    .in("status", ["sent", "succeeded", "unverified"])
    .neq("id", exceptActionId);
  if (error) fail("count sends", error);
  return count ?? 0;
}

/** The run's newest verify decision: whether this cycle's hold or facts changed, so its facts are stored (D-ORC31). */
async function readLastVerify(admin: SupabaseClient, orgId: string, run: OpsRunRow): Promise<OpsLastVerify | null> {
  const { data, error } = await admin
    .from("ops_playbook_steps")
    .select("hold_reason, facts_hash, created_at")
    .eq("org_id", orgId)
    .eq("run_id", run.id)
    .eq("run_created_at", run.created_at)
    .eq("kind", "verify")
    .eq("step_key", "verify")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) fail("last verify", error);
  const row = data as { hold_reason: string | null; facts_hash: string | null; created_at: string } | null;
  return row ? { holdReason: row.hold_reason, factsHash: row.facts_hash, at: row.created_at } : null;
}
