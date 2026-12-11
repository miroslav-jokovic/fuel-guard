// An in-memory OpsStore (ORC-K3) for runner, playbook (lane P) and route (ORC-K4) tests. It enforces the SAME
// rules 0691 enforces in SQL, by calling the same shared reducers: a settle that `transitionRun` refuses throws,
// an action move `transitionAction` refuses throws, and a step key is unique per (run, step, attempt). So a
// runner bug that SQL would refuse fails here too — the SQL itself is proven by ops-engine.test.mjs.
import { randomUUID } from "node:crypto";
import { OPS_WAKE_STEP_PREFIX, transitionAction, transitionRun, type OpsActionEventType, type OpsActionStatus, type OpsRunEvent, type OpsStepOutcome } from "@silvicom/shared";
import type { OpsRunRow, OpsSettle, OpsStepInput, OpsStore, OpsSwitches } from "../modules/ops/store.js";

export interface MemoryAction {
  id: string;
  orgId: string;
  runId: string;
  key: string;
  capability: string;
  principal: string;
  request: Record<string, unknown>;
  status: OpsActionStatus;
  approvedBy: string | null;
  events: OpsActionEventType[];
  /** 0704: set by a deferral; a send before it is refused, as `ops_action_transition` refuses it. */
  notBefore: string | null;
  /** 0704: when the first deferral was recorded — `maxDeferMin` runs from it. */
  firstDeferredAt: string | null;
  error: string | null;
  /** What the capability answered when the action settled (`ops_actions.result`), as `ops_action_transition` stores it. */
  result?: Record<string, unknown> | null;
}

export interface OpsMemoryStore extends OpsStore {
  runs: OpsRunRow[];
  steps: Array<OpsStepInput & { stepId: string; createdAt: string }>;
  actions: MemoryAction[];
  switches: OpsSwitches;
  /** 0703's `harm_flagged` events, one per harmful check recorded (a replay adds none). */
  harmFlags: Array<{ actionId: string; kinds: readonly string[]; at?: string }>;
  /** 0703's breaker: each demotion it made, as `policy:ops-breaker` would record it. */
  breakerTrips: Array<{ from: string; actionId: string }>;
  partitionCalls: number;
  /** Adds a due run as a detector would; returns it. */
  addRun(partial?: Partial<OpsRunRow>): OpsRunRow;
  /** As 0691's claim: due scheduled/waiting runs, or running ones whose lease lapsed (`expireLease`). */
  expireLease(runId: string): void;
  /** Throws from this method's next call, once — how a test kills the process at an exact point. */
  crashOn(method: keyof OpsStore): void;
  /**
   * ORC-W2: the ledger events `wakeFromEvents` sweeps — an event of `kind` (under `key`, default `k:<eventId>`) on a
   * communication run `runId` placed, recorded at `at` (default now), `optedOut` as its detail says. Stands in for
   * `communication_events` joined to `communications.run_id` (0725).
   */
  answers: Array<{ eventId: string; runId: string; kind: string; key?: string; optedOut?: boolean; at?: string }>;
}

const settleEvent = (s: OpsSettle): OpsRunEvent =>
  s.event === "wait" ? { type: "wait", dueAt: s.dueAt }
  : s.event === "resolve" ? { type: "resolve", outcome: s.outcome }
  : s.event === "fail" ? { type: "fail", error: s.reason }
  : s.event === "request_confirm" ? { type: "request_confirm" }
  : { type: s.event, reason: s.reason };

export function createOpsMemoryStore(now: () => Date, orgId = "00000000-0000-4000-8000-0000000000a1"): OpsMemoryStore {
  const runs: OpsRunRow[] = [];
  const steps: OpsMemoryStore["steps"] = [];
  const actions: MemoryAction[] = [];
  const leases = new Map<string, number>();
  const reasons = new Map<string, string>();
  let crash: keyof OpsStore | null = null;
  const maybeCrash = (m: keyof OpsStore) => {
    if (crash === m) {
      crash = null;
      throw new Error(`process died in ${m}`);
    }
  };
  const findRun = (id: string) => {
    const r = runs.find((x) => x.id === id);
    if (!r) throw new Error(`no run ${id}`);
    return r;
  };

  const store: OpsMemoryStore = {
    runs,
    steps,
    actions,
    harmFlags: [],
    breakerTrips: [],
    answers: [],
    partitionCalls: 0,
    // `pilotAll: true`: a runner test is about the runner, so its vehicle is in reach unless the test says
    // otherwise. An empty pilot list is nobody (D-ORC34), and tests of THAT set `pilotAll: false`.
    switches: { globalDisabled: false, playbookMode: "act", orgCap: null, pilotVehicleIds: [], holdoutVehicleIds: [], pilotAll: true, limits: null },

    addRun(partial = {}) {
      const run: OpsRunRow = {
        id: randomUUID(), created_at: now().toISOString(), org_id: orgId, playbook_key: "test_playbook", playbook_version: 1,
        subject_kind: "vehicle", subject_id: "truck-765", vehicle_id: "00000000-0000-4000-8000-00000000c765", source_kind: null, source_id: null,
        state: "scheduled", due_at: now().toISOString(), locked_by: null, attempts: 0, version: 0, ...partial,
      };
      runs.push(run);
      return run;
    },
    expireLease(runId) {
      leases.set(runId, 0);
    },
    crashOn(m) {
      crash = m;
    },

    async ensurePartitions() {
      store.partitionCalls += 1;
      return [];
    },
    async claimRuns(worker, limit, leaseSeconds) {
      maybeCrash("claimRuns");
      const t = now().getTime();
      const due = runs.filter((r) => ((r.state === "scheduled" || r.state === "waiting") && Date.parse(r.due_at) <= t) || (r.state === "running" && (leases.get(r.id) ?? 0) < t));
      return due.slice(0, limit).map((r) => {
        r.state = "running";
        r.locked_by = worker;
        r.attempts += 1;
        r.version += 1;
        leases.set(r.id, t + leaseSeconds * 1000);
        return { ...r };
      });
    },
    async settleRun(claimed, worker, s) {
      maybeCrash("settleRun");
      const r = findRun(claimed.id);
      if (r.version !== claimed.version || r.locked_by !== worker) throw new Error(`OP002 stale settle of ${r.id}`);
      const t = transitionRun(r.state, settleEvent(s));
      if (!t.ok) throw new Error(`OP002 ${t.reason}`);
      r.state = t.state;
      r.version += 1;
      r.locked_by = null;
      if (s.event === "wait") r.due_at = s.dueAt;
      if ("reason" in s) reasons.set(r.id, s.reason);
    },
    async turnCostSince(_orgId, since) {
      return steps.filter((x) => x.kind === "turn" && x.createdAt >= since).reduce((n, x) => n + (Number((x.ai as { costMicroUsd?: number } | null)?.costMicroUsd) || 0), 0);
    },
    async recordStep(s) {
      maybeCrash("recordStep");
      const hit = steps.find((x) => x.run.id === s.run.id && x.stepKey === s.stepKey && x.attempt === s.attempt);
      if (hit) return { stepId: hit.stepId, replayed: true };
      if ((s.outcome === "held") !== Boolean(s.holdReason)) throw new Error("23514 a held step needs its reason, and only a held one");
      const row = { ...s, stepId: randomUUID(), createdAt: now().toISOString() };
      steps.push(row);
      return { stepId: row.stepId, replayed: false };
    },
    async openAction(a) {
      maybeCrash("openAction");
      const key = `run:${a.run.id}:${a.stepKey}:${a.attempt}`;
      const hit = actions.find((x) => x.orgId === a.orgId && x.key === key);
      if (hit) return { actionId: hit.id, status: hit.status, replayed: true };
      const row: MemoryAction = {
        id: randomUUID(), orgId: a.orgId, runId: a.run.id, key, capability: a.capability, principal: a.principal, request: a.request, status: "pending", approvedBy: null, events: [],
        notBefore: null, firstDeferredAt: null, error: null,
      };
      actions.push(row);
      return { actionId: row.id, status: row.status, replayed: false };
    },
    async readAction(org, id) {
      const a = actions.find((x) => x.id === id && x.orgId === org);
      return a ? { status: a.status, approvedBy: a.approvedBy } : null;
    },
    async actionTransition(org, id, event, result, error) {
      maybeCrash("actionTransition");
      const a = actions.find((x) => x.id === id && x.orgId === org);
      if (!a) throw new Error("P0002 no such action");
      if (event === "defer") throw new Error("22023 a deferral goes through deferAction");
      const t = transitionAction(a.status, event);
      if (!t.ok) throw new Error(`OP002 ${t.reason}`);
      if (event === "mark_sent" && a.notBefore && a.notBefore > now().toISOString()) throw new Error(`OP002 deferred until ${a.notBefore}`);
      a.status = t.status;
      a.events.push(event);
      if (error) a.error = error;
      if (result) a.result = result;
      return a.status;
    },
    ...memoryRails({ actions, steps, runs, now, maybeCrash, store: () => store }),
    async readSwitches() {
      return { ...store.switches };
    },
    async countSteps(org, playbookKey, outcomes, since, driverId) {
      return steps.filter(
        (s) => s.orgId === org && s.kind === "act" && (outcomes as readonly OpsStepOutcome[]).includes(s.outcome) && s.createdAt >= since &&
          s.detail?.playbook === playbookKey && (driverId === null || s.detail?.driverId === driverId),
      ).length;
    },
    ...memoryWakes({ steps, runs, now, maybeCrash, store: () => store }),
    async readStep(org, run, stepKey, attempt) {
      const s = steps.find((x) => x.orgId === org && x.run.id === run.id && x.stepKey === stepKey && x.attempt === attempt);
      return s ? { outcome: s.outcome, actionId: s.actionId ?? null } : null;
    },
    async startRun(r) {
      const open = runs.find((x) => x.org_id === r.orgId && x.playbook_key === r.playbookKey && x.subject_id === r.subjectId && !["resolved", "held", "failed", "cancelled"].includes(x.state));
      if (open) return { runId: open.id, created: false };
      return { runId: store.addRun({ org_id: r.orgId, playbook_key: r.playbookKey, playbook_version: r.version, subject_kind: r.subjectKind, subject_id: r.subjectId, vehicle_id: r.vehicleId ?? null, source_kind: r.sourceKind ?? null, source_id: r.sourceId ?? null }).id, created: true };
    },
    async recentActs(org, playbookKey, outcomes, since) {
      // As the store reads it (ORC-K6, D-ORC39): `acted` also answers a confirmed action still waiting to run.
      const approvedPending = (x: OpsMemoryStore["steps"][number]) =>
        outcomes.includes("acted") && x.outcome === "awaiting_confirm" && actions.some((a) => a.id === x.actionId && a.status === "pending" && a.approvedBy !== null);
      return steps
        .filter((x) => x.orgId === org && x.kind === "act" && (outcomes.includes(x.outcome) || approvedPending(x)) && x.createdAt >= since && x.detail?.playbook === playbookKey)
        .map((x) => ({
          runId: x.run.id, sourceId: runs.find((r) => r.id === x.run.id)?.source_id ?? null, stepKey: (x.detail?.decisionStepKey as string | undefined) ?? x.stepKey,
          driverId: (x.detail?.driverId as string | null | undefined) ?? null, at: x.createdAt,
        }));
    },
    async lastVerify(org, run) {
      const v = steps.filter((x) => x.orgId === org && x.run.id === run.id && x.kind === "verify" && x.stepKey === "verify").at(-1);
      return v ? { holdReason: v.holdReason ?? null, factsHash: v.factsHash ?? null, at: v.createdAt } : null;
    },
    async countExpiredLeases() {
      const t = now().getTime();
      return runs.filter((r) => r.state === "running" && (leases.get(r.id) ?? 0) < t).length;
    },
    async countSends(org, run, stepKey, attempt, exceptActionId) {
      return actions.filter((x) => x.orgId === org && x.runId === run.id && x.key === `run:${run.id}:${stepKey}:${attempt}` && x.id !== exceptActionId && ["sent", "succeeded", "unverified"].includes(x.status)).length;
    },
    async recordHarmCheck(h) {
      maybeCrash("recordHarmCheck");
      const bad = h.harmful.length > 0;
      const { replayed } = await store.recordStep({
        orgId: h.orgId, run: h.run, stepKey: h.stepKey, attempt: h.attempt, kind: "verify", outcome: bad ? "held" : "done", principal: h.principal,
        holdReason: bad ? "harmful_send" : null, actionId: h.actionId, detail: { playbook: h.run.playbook_key, harm: { kinds: [...h.harmful], unchecked: [...h.unchecked], actionId: h.actionId } },
      });
      if (replayed || !bad) return { replayed, demoted: false };
      store.harmFlags.push({ actionId: h.actionId, kinds: [...h.harmful], at: now().toISOString() });
      const from = store.switches.playbookMode;
      if (from !== "confirm" && from !== "act") return { replayed, demoted: false };
      store.switches.playbookMode = "watch";
      store.breakerTrips.push({ from, actionId: h.actionId });
      return { replayed, demoted: true };
    },
    async runsForSources(org, playbookKey, sourceKind, sourceIds, since) {
      return runs
        .filter((x) => x.org_id === org && x.playbook_key === playbookKey && x.source_kind === sourceKind && x.source_id !== null && sourceIds.includes(x.source_id) && x.created_at >= since)
        .map((x) => {
          const reason = x.state === "resolved" ? null : (reasons.get(x.id) ?? null);
          // As storeReads.ts `readShadowOnlyRuns` (D-RW62): used up having only recorded would_act.
          const acts = steps.filter((st) => st.orgId === org && st.run.id === x.id && st.kind === "act").map((st) => st.outcome);
          const shadowExhausted = x.state === "held" && reason === "attempts_exhausted" && acts.includes("would_act") && !acts.some((o) => o === "acted" || o === "awaiting_confirm");
          return { sourceId: x.source_id!, state: x.state, reason, createdAt: x.created_at, shadowExhausted };
        });
    },
  };
  return store;
}

/** The engine rails' store methods (ORC-K6), as `storeRails.ts` and 0704 answer them; apart so the store stays in budget. */
function memoryRails(ctx: {
  actions: MemoryAction[];
  steps: OpsMemoryStore["steps"];
  runs: OpsRunRow[];
  now: () => Date;
  maybeCrash: (m: keyof OpsStore) => void;
  store: () => OpsMemoryStore;
}): Pick<OpsStore, "deferAction" | "pendingActions" | "countActs" | "harmCasesDue"> {
  return {
    async deferAction(org, id, until, reason, maxDeferMin) {
      ctx.maybeCrash("deferAction");
      const a = ctx.actions.find((x) => x.id === id && x.orgId === org);
      if (!a) throw new Error("P0002 no such action");
      if (!transitionAction(a.status, "defer").ok) throw new Error(`OP002 cannot defer a ${a.status} action`);
      const first = a.firstDeferredAt ?? ctx.now().toISOString();
      a.firstDeferredAt = first;
      const expired = Date.parse(until) > Date.parse(first) + maxDeferMin * 60_000;
      a.status = expired ? "expired" : "pending";
      a.events.push(expired ? "expire" : "defer");
      if (expired) a.error = `deferred past ${maxDeferMin} min: ${reason}`;
      else a.notBefore = until;
      return a.status;
    },
    async pendingActions(org, run) {
      return ctx.actions.filter((x) => x.orgId === org && x.runId === run.id && x.status === "pending").map((x) => x.id);
    },
    async countActs(org, playbookKey, since, driverId) {
      const mine = (s: OpsMemoryStore["steps"][number]) =>
        s.orgId === org && s.kind === "act" && s.createdAt >= since && s.detail?.playbook === playbookKey && (driverId === null || s.detail?.driverId === driverId);
      const prepared = ctx.steps.filter((s) => mine(s) && s.outcome === "awaiting_confirm").map((s) => ctx.actions.find((x) => x.id === s.actionId)).filter((x) => x?.status === "pending");
      const approved = prepared.filter((x) => x!.approvedBy !== null).length;
      // Given back: an acted step whose action ended cancelled or expired (storeRails.ts `countActs`).
      const givenBack = (s: OpsMemoryStore["steps"][number]) => ["cancelled", "expired"].includes(ctx.actions.find((x) => x.id === s.actionId)?.status ?? "");
      return { acted: ctx.steps.filter((s) => mine(s) && s.outcome === "acted" && !givenBack(s)).length, approvedPending: approved, unapprovedPending: prepared.length - approved };
    },
    async harmCasesDue(since) {
      const due: Awaited<ReturnType<OpsStore["harmCasesDue"]>> = [];
      for (const f of ctx.store().harmFlags) {
        const a = ctx.actions.find((x) => x.id === f.actionId);
        const run = a ? ctx.runs.find((r) => r.id === a.runId) : undefined;
        if (!a || !run || (f.at ?? ctx.now().toISOString()) < since) continue;
        const attempt = Number(a.key.split(":").at(-1));
        const kind = ctx.store().breakerTrips.some((t) => t.actionId === a.id) ? "breaker_tripped" : "harmful_send";
        if (ctx.actions.some((x) => x.orgId === a.orgId && x.key === `run:${run.id}:case_${kind}:${attempt}`)) continue;
        if (due.some((x) => x.run.id === run.id && x.kind === kind && x.attempt === attempt)) continue;
        due.push({ run: { ...run }, actionId: a.id, attempt, kind, flaggedAt: f.at ?? ctx.now().toISOString() });
      }
      return due;
    },
  };
}

/** ORC-W2's store methods (wakes.ts, 0725), as the SQL answers them; apart so the store stays in its function budget. */
function memoryWakes(ctx: {
  steps: OpsMemoryStore["steps"];
  runs: OpsRunRow[];
  now: () => Date;
  maybeCrash: (m: keyof OpsStore) => void;
  store: () => OpsMemoryStore;
}): Pick<OpsStore, "countWaits" | "wakeFromEvents" | "lastActAt"> {
  const { steps, runs, now, maybeCrash } = ctx;
  return {
    async countWaits(org, run, at) {
      // As wakes.ts `elapsedWaits`: due time passed, or cut short by a later wake step.
      const mine = steps.filter((s) => s.orgId === org && s.run.id === run.id);
      const lastWake = mine.filter((s) => s.kind === "recheck" && s.stepKey.startsWith(OPS_WAKE_STEP_PREFIX)).reduce((m, s) => Math.max(m, Date.parse(s.createdAt)), Number.NEGATIVE_INFINITY);
      return mine.filter((s) => s.kind === "wait" && (String(s.detail?.dueAt) <= at.toISOString() || Date.parse(s.createdAt) < lastWake)).length;
    },
    async wakeFromEvents(since, events) {
      // 0725's rules, as ops-wake-on-call-end.test.mjs proves them in SQL.
      maybeCrash("wakeFromEvents");
      if (events.some((e) => e.kind === "opted_out")) throw new Error("22023 an opt-out never wakes a run to act");
      const t = now();
      const woke: Awaited<ReturnType<OpsStore["wakeFromEvents"]>> = [];
      for (const a of ctx.store().answers) {
        const at = a.at ?? t.toISOString();
        const evKey = a.key ?? `k:${a.eventId}`;
        const spec = events.find((e) => e.kind === a.kind && (e.key === undefined || e.key === evKey));
        if (at < since || !spec || a.optedOut) continue;
        const r = runs.find((x) => x.id === a.runId && (x.state === "scheduled" || x.state === "waiting"));
        if (!r || at < r.created_at) continue;
        const key = `${OPS_WAKE_STEP_PREFIX}${a.eventId.replace(/-/g, "")}`;
        if (steps.some((x) => x.run.id === r.id && x.stepKey === key)) continue;
        await ctx.store().recordStep({ orgId: r.org_id, run: r, stepKey: key, attempt: r.attempts + 1, kind: "recheck", outcome: "done", principal: `policy:${r.playbook_key}`, detail: { playbook: r.playbook_key, woke: spec.key ?? a.kind, eventId: a.eventId, wasDueAt: r.due_at } });
        if (Date.parse(r.due_at) > t.getTime()) r.due_at = t.toISOString();
        r.version += 1;
        woke.push({ orgId: r.org_id, runId: r.id, eventId: a.eventId, eventKind: a.kind, eventKey: evKey, playbookKey: r.playbook_key });
      }
      return woke;
    },
    async lastActAt(org, run) {
      return steps.filter((s) => s.orgId === org && s.run.id === run.id && s.kind === "act" && (s.outcome === "acted" || s.outcome === "would_act")).at(-1)?.createdAt ?? null;
    },
  };
}
