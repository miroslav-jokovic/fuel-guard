import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { buildActionRegistry, defineAction, definePlaybook, type OpsHarmFacts, type OpsRunOutcome } from "@silvicom/shared";
import type { AuditEntry } from "../../lib/audit.js";
import { createOpsMemoryStore, type OpsMemoryStore } from "../../testing/opsMemoryStore.js";
import { factsHash, runOne, type OpsRunnerDeps } from "./runner.js";
import type { AnyPlaybookRuntime, OpsActionExecutor, OpsExecution, OpsPlannedAction, PlaybookRuntime } from "./runtime.js";
import { opsTick } from "./scheduler.js";

// ORC-K3 (OPERATIONS-ORCHESTRATOR-PLAN §8.3): "kill switch mid-run stops next action; restart replays nothing".

const T0 = new Date("2026-12-03T15:00:00Z");
const DRIVER = "00000000-0000-4000-8000-00000000d001";

const action = (key: string, risk: "reversible" | "money") =>
  defineAction({
    key, module: key.split(".")[0]!, target: "samsara.driver", intent: "message", input: z.object({}), risk,
    approval: risk === "money" ? "second_approver" : "none", idempotency: "required", timeoutMs: 1_000, auditAction: `ops.${key}`, sectionRequired: "fuel",
  });
const REGISTRY = buildActionRegistry([action("samsara.message_driver", "reversible"), action("samsara.second_message", "reversible"), action("efs.card_hold", "money")]);

interface Facts {
  position: { idle: boolean };
  fixed: boolean;
  /** Under the playbook's threshold yet: the "not yet" hold (ORC-K3b). */
  counting: boolean;
}

function world(opts: { observedAt?: string | null; plan?: OpsPlannedAction[]; idle?: boolean; harmFacts?: OpsHarmFacts } = {}) {
  let now = T0;
  const store: OpsMemoryStore = createOpsMemoryStore(() => now);
  const facts: Facts = { position: { idle: opts.idle ?? true }, fixed: false, counting: false };
  const gate = vi.fn((f: Facts) => (!f.position.idle ? ({ hold: "not_idle" } as const) : f.counting ? ({ hold: "counting" } as const) : ({ act: true } as const)));
  const contract = definePlaybook<Facts, "not_idle" | "counting">({
    key: "test_playbook", version: 1, signals: ["idle_episodes"], facts: [{ key: "position", maxAgeMs: 2 * 60_000, source: "samsara" }],
    holdReasons: ["not_idle", "counting"], recheckHolds: ["counting"], holdRecheckMin: 1, gate, actions: ["samsara.message_driver", "samsara.second_message", "efs.card_hold"],
    recheckAfterMin: 15, maxAttempts: 3, escalation: [], caseCategory: "maintenance", severityOf: () => "normal",
    weeklyReport: { metrics: [] }, limits: { perDriverPerDay: 2, perOrgPerDay: 50 },
  });
  const plan = opts.plan ?? [{ stepKey: "message_driver", capability: "samsara.message_driver", request: { text: "engine idling" }, driverId: DRIVER }];
  const runtime: PlaybookRuntime<Facts, "not_idle" | "counting"> = {
    contract,
    // Fresh as of each read unless the test pins a sample time (D-ORC6 is about the SAMPLE, not the fetch).
    gather: async (_org, _run, at) => ({ facts: { ...facts }, observedAt: { position: opts.observedAt === undefined ? at.toISOString() : opts.observedAt } }),
    resolved: (f): OpsRunOutcome | null => (f.fixed ? "fixed" : null),
    plan: () => plan,
    ...(opts.harmFacts ? { harmFacts: () => opts.harmFacts! } : {}),
  };
  const calls: Array<{ capability: string; key: string }> = [];
  let next: (() => Promise<OpsExecution>) | null = null;
  const executor = (capability: string): OpsActionExecutor => ({
    execute: async (a) => {
      calls.push({ capability, key: a.idempotencyKey });
      return next ? next() : { kind: "succeeded", result: { providerId: "msg-1" } };
    },
  });
  const audits: AuditEntry[] = [];
  const deps: OpsRunnerDeps = {
    store,
    playbooks: new Map([[contract.key, runtime as AnyPlaybookRuntime]]),
    executors: { "samsara.message_driver": executor("samsara.message_driver"), "samsara.second_message": executor("samsara.second_message"), "efs.card_hold": executor("efs.card_hold") },
    registry: REGISTRY,
    audit: async (e) => (audits.push(e), true),
    dayStart: async () => "2026-12-03T06:00:00.000Z",
    worker: "runner-a",
    now: () => now,
  };
  // One run per claim, so a test walks several runs in order.
  const claim = async () => (await store.claimRuns(deps.worker, 1, 300))[0]!;
  return {
    store, deps, facts, gate, calls, audits, claim,
    setNext: (f: (() => Promise<OpsExecution>) | null) => (next = f),
    advance: (min: number) => (now = new Date(now.getTime() + min * 60_000)),
  };
}

describe("ORC-K3 runner — kill switches are read before every action (D-ORC11)", () => {
  it("a switch thrown between two actions stops the second, and the run is cancelled", async () => {
    const w = world({
      plan: [
        { stepKey: "message_driver", capability: "samsara.message_driver", request: {}, driverId: DRIVER },
        { stepKey: "second_message", capability: "samsara.second_message", request: {}, driverId: DRIVER },
      ],
    });
    w.setNext(async () => {
      w.store.switches.globalDisabled = true; // the owner hits the switch while the first call is in flight
      return { kind: "succeeded", result: {} };
    });
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("cancelled");
    expect(w.calls.map((c) => c.capability)).toEqual(["samsara.message_driver"]);
    expect(w.store.steps.find((s) => s.stepKey === "second_message")).toMatchObject({ outcome: "skipped", detail: { why: "kill_switch" } });
    expect(w.store.runs[0]!.state).toBe("cancelled");
  });

  it("the org cap row (*) set to off stops a playbook whose own row says act", async () => {
    const w = world();
    w.store.switches.orgCap = "off";
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("cancelled");
    expect(w.calls).toEqual([]);
  });

  it("a money action never runs above confirm, even with the playbook in act (D-ORC13)", async () => {
    const w = world({ plan: [{ stepKey: "card_hold", capability: "efs.card_hold", request: {}, driverId: null }] });
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("awaiting_confirm");
    expect(w.calls).toEqual([]);
    expect(w.store.actions[0]).toMatchObject({ status: "pending", principal: "policy:test_playbook" });
  });

  it("a holdout vehicle is only ever watched", async () => {
    const w = world();
    w.store.switches.holdoutVehicleIds = ["00000000-0000-4000-8000-00000000c765"];
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toEqual([]);
    expect(w.store.steps.find((s) => s.kind === "act")).toMatchObject({ outcome: "would_act", mode: "watch" });
  });
});

describe("ORC-K3 runner — a restart replays nothing (D-ORC4, D-ORC14, D-ORC15)", () => {
  it("a run re-claimed after the process died before its settle sends nothing twice", async () => {
    const w = world();
    w.store.addRun();
    w.store.crashOn("settleRun");
    await expect(runOne(w.deps, await w.claim())).rejects.toThrow("process died");
    w.store.expireLease(w.store.runs[0]!.id);
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toHaveLength(1);
    expect(w.store.actions).toHaveLength(1);
    expect(w.store.actions[0]!.status).toBe("succeeded");
  });

  it("dying after the action is marked sent leaves it unverified for the reconcile — never resent", async () => {
    const w = world();
    w.store.addRun();
    w.setNext(async () => {
      throw new Error("process died mid-call");
    });
    // The executor throwing is an outcome we cannot know: unverified, and the run carries on.
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.store.actions[0]!.status).toBe("unverified");

    const w2 = world();
    w2.store.addRun();
    w2.store.crashOn("actionTransition"); // dies ON mark_sent: the outbox row is still pending
    await expect(runOne(w2.deps, await w2.claim())).rejects.toThrow("process died");
    expect(w2.store.actions[0]!.status).toBe("pending"); // never marked sent ⇒ provably never called
    w2.store.expireLease(w2.store.runs[0]!.id);
    expect(await runOne(w2.deps, await w2.claim())).toBe("waiting");
    expect(w2.calls).toHaveLength(1); // the one call, made by the replay
  });

  it("a run found marked sent on replay is recorded unverified, and the call is not made again", async () => {
    const w = world();
    w.store.addRun();
    let died = false;
    w.setNext(async () => {
      if (!died) {
        died = true;
        w.store.crashOn("actionTransition"); // the succeed after the call never lands
      }
      return { kind: "succeeded", result: {} };
    });
    await expect(runOne(w.deps, await w.claim())).rejects.toThrow("process died");
    expect(w.store.actions[0]!.status).toBe("sent");
    w.store.expireLease(w.store.runs[0]!.id);
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toHaveLength(1);
    expect(w.store.actions[0]!.status).toBe("unverified");
  });

  it("each cycle's action has its own key: the recheck after a wait may act again, the same cycle never", async () => {
    const w = world();
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    w.advance(15);
    await runOne(w.deps, await w.claim());
    expect(w.calls.map((c) => c.key.split(":").slice(2).join(":"))).toEqual(["message_driver:1", "message_driver:2"]);
  });
});

describe("ORC-K3 runner — stale facts never act (D-ORC6)", () => {
  it("a fact older than its declared age holds the run before the gate is asked", async () => {
    const w = world({ observedAt: new Date(T0.getTime() - 3 * 60_000).toISOString() });
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    expect(w.gate).not.toHaveBeenCalled();
    expect(w.store.steps[0]).toMatchObject({ kind: "verify", outcome: "held", holdReason: "stale_fact", detail: { fact: "position" } });
    expect(w.calls).toEqual([]);
  });

  it("a missing fact holds too", async () => {
    const w = world({ observedAt: null });
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    expect(w.store.steps[0]!.holdReason).toBe("missing_fact");
  });

  it("the gate's own hold is recorded with its reason", async () => {
    const w = world({ idle: false });
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    expect(w.store.steps[0]!.holdReason).toBe("not_idle");
  });
});

describe("ORC-K3b runner — a \"not yet\" hold keeps the run open", () => {
  it("a re-check hold is recorded, the run waits holdRecheckMin and the gate is asked again", async () => {
    const w = world();
    w.facts.counting = true;
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.store.steps).toHaveLength(1);
    expect(w.store.steps[0]).toMatchObject({ kind: "verify", outcome: "held", holdReason: "counting", detail: { recheckAt: "2026-12-03T15:01:00.000Z" } });
    expect(await w.store.claimRuns("runner-a", 1, 300)).toEqual([]);
    w.advance(1);
    w.facts.counting = false;
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.gate).toHaveBeenCalledTimes(2);
    // The act after re-checks is still cycle 1: a re-check is not one of the playbook's acted cycles.
    expect(w.calls.map((c) => c.key.split(":").slice(2).join(":"))).toEqual(["message_driver:1"]);
  });

  it("re-checks spend none of maxAttempts: an hour of \"not yet\" never escalates", async () => {
    const w = world();
    w.facts.counting = true;
    w.store.addRun();
    for (let i = 0; i < 60; i++) {
      expect(await runOne(w.deps, await w.claim())).toBe("waiting");
      w.advance(1);
    }
    expect(w.store.steps.filter((s) => s.kind === "escalate")).toEqual([]);
    expect(w.calls).toEqual([]);
  });

  it("a problem gone while re-checking resolves the run", async () => {
    const w = world();
    w.facts.counting = true;
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    w.facts.fixed = true;
    w.advance(1);
    expect(await runOne(w.deps, await w.claim())).toBe("resolved");
  });
});

describe("ORC-K3 runner — watch records, confirm waits for a person, act acts as the policy", () => {
  it("watch records what it would do and opens nothing", async () => {
    const w = world();
    w.store.switches.playbookMode = "watch";
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toEqual([]);
    expect(w.store.actions).toEqual([]);
    expect(w.store.steps.map((s) => `${s.kind}:${s.outcome}`)).toEqual(["verify:done", "act:would_act", "wait:done"]);
  });

  it("confirm prepares the action; once a person approves, the re-claimed run sends it once", async () => {
    const w = world();
    w.store.switches.playbookMode = "confirm";
    const run = w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("awaiting_confirm");
    expect(w.calls).toEqual([]);
    // Lane C's desk: the person approves the prepared action and the run is scheduled again.
    w.store.actions[0]!.approvedBy = "00000000-0000-4000-8000-0000000000b0";
    Object.assign(w.store.runs[0]!, { state: "scheduled", due_at: T0.toISOString() });
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toHaveLength(1);
    expect(w.audits[0]!.meta).toMatchObject({ approvedBy: "00000000-0000-4000-8000-0000000000b0" });
    expect(run.id).toBe(w.store.actions[0]!.runId);
  });

  it("an action taken writes its audit row as the policy, not a person (AI-NATIVE §10)", async () => {
    const w = world();
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    expect(w.audits).toEqual([
      expect.objectContaining({ actorId: null, action: "ops.action.succeeded", entity: "ops_action", meta: expect.objectContaining({ principal: "policy:test_playbook", playbookVersion: 1, mode: "act" }) }),
    ]);
    expect(w.store.steps.find((s) => s.kind === "act")).toMatchObject({ principal: "policy:test_playbook", mode: "act", factsHash: factsHash({ position: { idle: true }, fixed: false, counting: false }) });
  });

  it("a capability with no executor yet holds instead of pretending to act", async () => {
    const w = world();
    w.deps.executors = {};
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    expect(w.store.steps.find((s) => s.kind === "act")!.holdReason).toBe("no_executor");
  });
});

describe("ORC-K3 runner — limits and endings", () => {
  it("the per-driver limit holds the third action of the carrier's day", async () => {
    const w = world();
    for (let i = 0; i < 3; i++) w.store.addRun({ subject_id: `truck-${i}` });
    const verdicts = [];
    for (let i = 0; i < 3; i++) verdicts.push(await runOne(w.deps, await w.claim()));
    expect(verdicts).toEqual(["waiting", "waiting", "held"]);
    expect(w.calls).toHaveLength(2);
  });

  it("the owner's limit overrides the declared one", async () => {
    const w = world();
    w.store.switches.limits = { perOrgPerDay: 1 };
    w.store.addRun({ subject_id: "a" });
    w.store.addRun({ subject_id: "b" });
    await runOne(w.deps, await w.claim());
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    expect(w.store.steps.at(-1)!.holdReason).toBe("org_limit");
  });

  it("a problem gone by the recheck resolves the run", async () => {
    const w = world();
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    w.facts.fixed = true;
    w.advance(15);
    expect(await runOne(w.deps, await w.claim())).toBe("resolved");
  });

  it("after maxAttempts cycles the run is held for a person", async () => {
    const w = world();
    w.store.switches.limits = { perDriverPerDay: 10 };
    w.store.addRun();
    for (let i = 0; i < 3; i++) {
      expect(await runOne(w.deps, await w.claim())).toBe("waiting");
      w.advance(15);
    }
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    expect(w.store.steps.at(-1)).toMatchObject({ kind: "escalate", holdReason: "attempts_exhausted" });
  });

  it("a run for a playbook this runner does not load fails, with the reason", async () => {
    const w = world();
    w.store.addRun({ playbook_key: "not_loaded" });
    expect(await runOne(w.deps, await w.claim())).toBe("failed");
  });
});

const CLEAN: OpsHarmFacts = { optedOut: false, outsideWindow: false, driving: false, hosDriverId: DRIVER, inShop: false };

describe("ORC-K5 runner — the facts a decision stood on, and the harm check after every send (D-ORC31, D-ORC33, D-ORC34)", () => {
  it("an act step stores the facts it decided on, and a verify step stores them only when its hold or the facts changed", async () => {
    const w = world();
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    w.advance(15);
    await runOne(w.deps, await w.claim());
    expect(w.store.steps.find((s) => s.kind === "act")!.detail).toMatchObject({ facts: { position: { idle: true }, fixed: false, counting: false } });
    const verifies = w.store.steps.filter((s) => s.stepKey === "verify");
    expect(verifies).toHaveLength(2);
    expect(verifies[0]!.detail).toHaveProperty("facts");
    expect(verifies[1]!.detail).not.toHaveProperty("facts");
  });

  it("every send is judged at once: a clean one records a done harm check of its own, and a fact the playbook never read is named unchecked", async () => {
    const w = world();
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    const check = w.store.steps.find((s) => s.stepKey === "harm_message_driver")!;
    expect(check).toMatchObject({ kind: "verify", outcome: "done" });
    expect(check.detail).toMatchObject({ harm: { kinds: [], unchecked: ["after_opt_out", "quiet_hours", "driving", "wrong_driver", "in_shop"] } });
    expect(w.store.harmFlags).toEqual([]);

    const v = world({ harmFacts: CLEAN });
    v.store.addRun();
    await runOne(v.deps, await v.claim());
    expect(v.store.steps.find((s) => s.stepKey === "harm_message_driver")!.detail).toMatchObject({ harm: { kinds: [], unchecked: [] } });
  });

  it("a harmful send trips the breaker, and the cycle's next action finds the playbook in watch", async () => {
    const w = world({
      harmFacts: { ...CLEAN, outsideWindow: true },
      plan: [
        { stepKey: "message_driver", capability: "samsara.message_driver", request: {}, driverId: DRIVER },
        { stepKey: "second_message", capability: "samsara.second_message", request: {}, driverId: DRIVER },
      ],
    });
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    expect(w.calls.map((c) => c.capability)).toEqual(["samsara.message_driver"]);
    expect(w.store.harmFlags).toEqual([{ actionId: w.store.actions[0]!.id, kinds: ["quiet_hours"] }]);
    expect(w.store.breakerTrips).toEqual([{ from: "act", actionId: w.store.actions[0]!.id }]);
    expect(w.store.steps.find((s) => s.stepKey === "harm_message_driver")).toMatchObject({ outcome: "held", holdReason: "harmful_send" });
    expect(w.store.steps.find((s) => s.stepKey === "second_message")).toMatchObject({ outcome: "would_act", mode: "watch" });
  });

  it("an empty pilot is nobody: without pilot: all, a vehicle not on the list is only watched", async () => {
    const w = world();
    w.store.switches.pilotAll = false;
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    expect(w.calls).toEqual([]);
    expect(w.store.steps.find((s) => s.kind === "act")).toMatchObject({ outcome: "would_act", mode: "watch" });

    const p = world();
    p.store.switches.pilotAll = false;
    p.store.switches.pilotVehicleIds = [p.store.addRun().vehicle_id!];
    await runOne(p.deps, await p.claim());
    expect(p.calls).toHaveLength(1);
  });
});

describe("ORC-K3 tick", () => {
  it("creates partitions when due and only then (Q-ORC1 amendment, condition 3)", async () => {
    const w = world();
    await opsTick(w.deps, true);
    await opsTick(w.deps, false);
    expect(w.store.partitionCalls).toBe(1);
  });

  it("a run that throws is failed with the message, not re-claimed into the same throw", async () => {
    const w = world();
    w.deps.playbooks.get("test_playbook")!.gather = async () => {
      throw new Error("samsara read failed");
    };
    w.store.addRun();
    const r = await opsTick(w.deps, false);
    expect(r.verdicts).toEqual({ error: 1 });
    expect(w.store.runs[0]!.state).toBe("failed");
  });
});
