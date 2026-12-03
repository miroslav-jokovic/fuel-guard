// An in-memory OpsStore (ORC-K3) for runner, playbook (lane P) and route (ORC-K4) tests. It enforces the SAME
// rules 0691 enforces in SQL, by calling the same shared reducers: a settle that `transitionRun` refuses throws,
// an action move `transitionAction` refuses throws, and a step key is unique per (run, step, attempt). So a
// runner bug that SQL would refuse fails here too — the SQL itself is proven by ops-engine.test.mjs.
import { randomUUID } from "node:crypto";
import { transitionAction, transitionRun, type OpsActionEventType, type OpsActionStatus, type OpsRunEvent, type OpsStepOutcome } from "@silvicom/shared";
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
}

export interface OpsMemoryStore extends OpsStore {
  runs: OpsRunRow[];
  steps: Array<OpsStepInput & { stepId: string; createdAt: string }>;
  actions: MemoryAction[];
  switches: OpsSwitches;
  /** 0703's `harm_flagged` events, one per harmful check recorded (a replay adds none). */
  harmFlags: Array<{ actionId: string; kinds: readonly string[] }>;
  /** 0703's breaker: each demotion it made, as `policy:ops-breaker` would record it. */
  breakerTrips: Array<{ from: string; actionId: string }>;
  partitionCalls: number;
  /** Adds a due run as a detector would; returns it. */
  addRun(partial?: Partial<OpsRunRow>): OpsRunRow;
  /** As 0691's claim: due scheduled/waiting runs, or running ones whose lease lapsed (`expireLease`). */
  expireLease(runId: string): void;
  /** Throws from this method's next call, once — how a test kills the process at an exact point. */
  crashOn(method: keyof OpsStore): void;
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
      const row: MemoryAction = { id: randomUUID(), orgId: a.orgId, runId: a.run.id, key, capability: a.capability, principal: a.principal, request: a.request, status: "pending", approvedBy: null, events: [] };
      actions.push(row);
      return { actionId: row.id, status: row.status, replayed: false };
    },
    async readAction(org, id) {
      const a = actions.find((x) => x.id === id && x.orgId === org);
      return a ? { status: a.status, approvedBy: a.approvedBy } : null;
    },
    async actionTransition(org, id, event) {
      maybeCrash("actionTransition");
      const a = actions.find((x) => x.id === id && x.orgId === org);
      if (!a) throw new Error("P0002 no such action");
      const t = transitionAction(a.status, event);
      if (!t.ok) throw new Error(`OP002 ${t.reason}`);
      a.status = t.status;
      a.events.push(event);
      return a.status;
    },
    async readSwitches() {
      return { ...store.switches };
    },
    async countSteps(org, playbookKey, outcomes, since, driverId) {
      return steps.filter(
        (s) => s.orgId === org && s.kind === "act" && (outcomes as readonly OpsStepOutcome[]).includes(s.outcome) && s.createdAt >= since &&
          s.detail?.playbook === playbookKey && (driverId === null || s.detail?.driverId === driverId),
      ).length;
    },
    async countWaits(org, run, at) {
      return steps.filter((s) => s.orgId === org && s.run.id === run.id && s.kind === "wait" && String(s.detail?.dueAt) <= at.toISOString()).length;
    },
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
      return steps
        .filter((x) => x.orgId === org && x.kind === "act" && outcomes.includes(x.outcome) && x.createdAt >= since && x.detail?.playbook === playbookKey)
        .map((x) => ({ runId: x.run.id, sourceId: runs.find((r) => r.id === x.run.id)?.source_id ?? null, stepKey: x.stepKey, driverId: (x.detail?.driverId as string | null | undefined) ?? null, at: x.createdAt }));
    },
    async lastVerify(org, run) {
      const v = steps.filter((x) => x.orgId === org && x.run.id === run.id && x.kind === "verify" && x.stepKey === "verify").at(-1);
      return v ? { holdReason: v.holdReason ?? null, factsHash: v.factsHash ?? null } : null;
    },
    async countSends(org, run, stepKey, exceptActionId) {
      return actions.filter((x) => x.orgId === org && x.runId === run.id && x.key.startsWith(`run:${run.id}:${stepKey}:`) && x.id !== exceptActionId && ["sent", "succeeded", "unverified"].includes(x.status)).length;
    },
    async recordHarmCheck(h) {
      maybeCrash("recordHarmCheck");
      const bad = h.harmful.length > 0;
      const { replayed } = await store.recordStep({
        orgId: h.orgId, run: h.run, stepKey: h.stepKey, attempt: h.attempt, kind: "verify", outcome: bad ? "held" : "done", principal: h.principal,
        holdReason: bad ? "harmful_send" : null, actionId: h.actionId, detail: { playbook: h.run.playbook_key, harm: { kinds: [...h.harmful], unchecked: [...h.unchecked], actionId: h.actionId } },
      });
      if (replayed || !bad) return { replayed, demoted: false };
      store.harmFlags.push({ actionId: h.actionId, kinds: [...h.harmful] });
      const from = store.switches.playbookMode;
      if (from !== "confirm" && from !== "act") return { replayed, demoted: false };
      store.switches.playbookMode = "watch";
      store.breakerTrips.push({ from, actionId: h.actionId });
      return { replayed, demoted: true };
    },
    async runsForSources(org, playbookKey, sourceKind, sourceIds, since) {
      return runs
        .filter((x) => x.org_id === org && x.playbook_key === playbookKey && x.source_kind === sourceKind && x.source_id !== null && sourceIds.includes(x.source_id) && x.created_at >= since)
        .map((x) => ({ sourceId: x.source_id!, state: x.state, reason: x.state === "resolved" ? null : (reasons.get(x.id) ?? null) }));
    },
  };
  return store;
}
