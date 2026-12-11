import { describe, expect, it } from "vitest";
import type { OpsHarmFacts } from "@silvicom/shared";
import { DRIVER, T0, opsRunnerWorld as world, type WorldFacts } from "../../testing/opsRunnerWorld.js";
import type { OpsWorkerRuntime } from "./runtime.js";
import { factsHash, runOne } from "./runner.js";
import { OPS_ERROR_WAIT_CLAIMS, OPS_TICK_BUDGET_MS, opsTick } from "./scheduler.js";

// ORC-K3 (OPERATIONS-ORCHESTRATOR-PLAN §8.3): "kill switch mid-run stops next action; restart replays nothing".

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

  it("a switch that cannot be read holds the run and rechecks: nothing acts, nothing is cancelled (audit 2026-12-04)", async () => {
    const w = world();
    w.store.switches.globalDisabled = true; // as the store answers a failed read: fail closed…
    w.store.switches.unreadable = true; // …and says it was a failure, not an "off"
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toEqual([]);
    expect(w.store.runs[0]!.state).toBe("waiting");
    expect(w.store.steps.filter((s) => s.kind === "wait")).toEqual([]); // a re-check, not a cycle
  });

  it("a switch read that throws between two actions stops the second and the run waits, not cancelled", async () => {
    const w = world({
      plan: [
        { stepKey: "message_driver", capability: "samsara.message_driver", request: {}, driverId: DRIVER },
        { stepKey: "second_message", capability: "samsara.second_message", request: {}, driverId: DRIVER },
      ],
    });
    const read = w.store.readSwitches.bind(w.store);
    let reads = 0;
    w.store.readSwitches = async (o, k) => {
      reads += 1;
      if (reads === 3) throw new Error("connection reset"); // run start, first action, then the second action's read
      return read(o, k);
    };
    w.store.addRun();
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls.map((c) => c.capability)).toEqual(["samsara.message_driver"]);
    expect(w.store.runs[0]!.state).toBe("waiting");
    expect(w.store.steps.find((s) => s.stepKey === "second_message")).toBeUndefined();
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

  it("an action taken writes its audit row as the policy and its version, not a person (AI-NATIVE §10, D-ORC39)", async () => {
    const w = world();
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    expect(w.audits).toEqual([
      expect.objectContaining({ actorId: null, action: "ops.action.succeeded", entity: "ops_action", meta: expect.objectContaining({ principal: "policy:test_playbook@1", playbookVersion: 1, mode: "act" }) }),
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
    // Two messages; the breach is not a third — it opens the engine's own case (D-ORC40, runnerRails.test.ts).
    expect(w.calls.map((c) => c.capability)).toEqual(["samsara.message_driver", "samsara.message_driver", "followups.open_case"]);
  });

  it("the owner's limit overrides the declared one", async () => {
    const w = world();
    w.store.switches.limits = { perOrgPerDay: 1 };
    w.store.addRun({ subject_id: "a" });
    w.store.addRun({ subject_id: "b" });
    await runOne(w.deps, await w.claim());
    expect(await runOne(w.deps, await w.claim())).toBe("held");
    expect(w.store.steps.find((s) => s.kind === "act" && s.outcome === "held")!.holdReason).toBe("org_limit");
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
    expect(w.store.harmFlags).toEqual([{ actionId: w.store.actions[0]!.id, kinds: ["quiet_hours"], at: T0.toISOString() }]);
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

describe("D-RW65 — the pilot list is read for the vehicle each action names (REPAIR-WORKER-PLAN §4e)", () => {
  const TRUCK = "00000000-0000-4000-8000-00000000d001";
  const msg = (pilotVehicleId?: string | null) => ({
    stepKey: "message_driver", capability: "samsara.message_driver", request: {}, driverId: DRIVER, ...(pilotVehicleId === undefined ? {} : { pilotVehicleId }),
  });

  it("a trailer run (no vehicle) texting the hauling truck's driver acts only when that truck is on the pilot list", async () => {
    const on = world({ plan: [msg(TRUCK)] });
    on.store.switches.pilotAll = false;
    on.store.switches.pilotVehicleIds = [TRUCK];
    on.store.addRun({ vehicle_id: null, subject_kind: "trailer" });
    await runOne(on.deps, await on.claim());
    expect(on.calls).toHaveLength(1);

    const off = world({ plan: [msg(TRUCK)] });
    off.store.switches.pilotAll = false;
    off.store.switches.pilotVehicleIds = ["00000000-0000-4000-8000-00000000d999"];
    off.store.addRun({ vehicle_id: null, subject_kind: "trailer" });
    await runOne(off.deps, await off.claim());
    expect(off.calls).toEqual([]);
    expect(off.store.steps.find((s) => s.kind === "act")).toMatchObject({ outcome: "would_act", mode: "watch" });
  });

  it("⚠ a driver-facing action with no vehicle is only watched, even under pilot: all — it fails closed, never open", async () => {
    for (const named of [null, undefined]) {
      const w = world({ plan: [msg(named)] });
      w.store.switches.pilotAll = true;
      w.store.addRun({ vehicle_id: null, subject_kind: "trailer" });
      await runOne(w.deps, await w.claim());
      expect(w.calls).toEqual([]);
      expect(w.store.steps.find((s) => s.kind === "act")).toMatchObject({ outcome: "would_act", mode: "watch" });
    }
  });

  it("the action's own vehicle replaces the run's: a held-out truck is watched though the run's vehicle is piloted", async () => {
    const w = world({ plan: [msg(TRUCK)] });
    w.store.switches.pilotAll = true;
    w.store.switches.holdoutVehicleIds = [TRUCK];
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    expect(w.calls).toEqual([]);
  });
});

describe("ORC-K3 tick", () => {
  it("creates partitions when due and only then (Q-ORC1 amendment, condition 3)", async () => {
    const w = world();
    await opsTick(w.deps, true);
    await opsTick(w.deps, false);
    expect(w.store.partitionCalls).toBe(1);
  });

  it("a run that throws waits and is walked again — same run, same keys — and is failed only after it keeps throwing (audit 2026-12-04)", async () => {
    const w = world();
    w.deps.playbooks.get("test_playbook")!.gather = async () => {
      throw new Error("samsara read failed");
    };
    const run = w.store.addRun();
    const r = await opsTick(w.deps, false);
    expect(r.verdicts).toEqual({ error: 1 });
    expect(w.store.runs[0]!.state).toBe("waiting"); // first claim: waits 1 minute, not failed
    expect(Date.parse(w.store.runs[0]!.due_at) - T0.getTime()).toBe(60_000);
    // A run that has thrown on every one of its claims is failed on the last, so it does not loop for ever.
    w.store.runs[0]!.attempts = OPS_ERROR_WAIT_CLAIMS - 1;
    w.store.runs[0]!.due_at = T0.toISOString();
    await opsTick(w.deps, false);
    expect(w.store.runs[0]!).toMatchObject({ id: run.id, state: "failed" });
  });

  it("a tick past its budget hands its remaining claimed runs back due now, unstarted, instead of letting their lease lapse", async () => {
    const w = world();
    w.store.addRun();
    w.store.addRun();
    const pb = w.deps.playbooks.get("test_playbook")!;
    const orig = pb.gather;
    const real = Date.now;
    const startedAt = real();
    let t = startedAt;
    let gathers = 0;
    Date.now = () => t;
    pb.gather = (async (...args: unknown[]) => {
      gathers += 1;
      t = startedAt + OPS_TICK_BUDGET_MS; // the first run uses the tick's whole budget
      return (orig as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as typeof orig;
    try {
      const r = await opsTick(w.deps, false);
      expect([r.claimed, r.released, r.metric.released, gathers]).toEqual([2, 1, 1, 1]);
      expect(w.store.runs.filter((x) => x.locked_by !== null)).toEqual([]); // released, not left to lapse
    } finally {
      Date.now = real;
    }
  });
});

// D-RW84 (MAIN's condition on RW-R5 slice 1): the ENGINE's `skipTurn`, on the shared test playbook rather than the
// road worker's. No model client is wired here, so a turn that STARTS records its `fallback` step (no_api_key) and the
// code plan acts after it; a turn that is skipped records neither — the code plan acts straight after `verify`.
describe("RW-R5 runner — a worker's skipTurn wakes no model when the facts already decide (D-RW84)", () => {
  const withWorker = (skipTurn?: (f: WorldFacts) => boolean) => {
    const w = world();
    // The card is never read on these paths: the turn ends at the missing client before it, or is never started.
    const worker: OpsWorkerRuntime<WorldFacts> = {
      card: {} as OpsWorkerRuntime<WorldFacts>["card"],
      system: () => ({ text: "test", version: 1 }),
      opening: () => "test",
      readTools: [],
      actionTools: [],
      ...(skipTurn ? { skipTurn } : {}),
    };
    w.runtime.worker = worker;
    w.store.addRun();
    return w;
  };
  const kinds = (w: ReturnType<typeof world>) => w.store.steps.map((s) => `${s.kind}:${s.outcome}`);

  it("skipTurn true → no turn is started (no fallback step) and the code plan acts", async () => {
    const asked: WorldFacts[] = [];
    const w = withWorker((f) => (asked.push(f), true));
    await runOne(w.deps, await w.claim());
    expect(asked).toHaveLength(1);
    expect(kinds(w)).toEqual(["verify:done", "act:acted", "verify:done", "wait:done"]);
    expect(w.calls.map((c) => c.capability)).toEqual(["samsara.message_driver"]);
  });

  it("skipTurn false, or absent, → the turn runs as today (its fallback step), then the code plan acts", async () => {
    for (const w of [withWorker(() => false), withWorker()]) {
      await runOne(w.deps, await w.claim());
      expect(kinds(w)).toEqual(["verify:done", "fallback:done", "act:acted", "verify:done", "wait:done"]);
      expect(w.calls.map((c) => c.capability)).toEqual(["samsara.message_driver"]);
    }
  });

  it("a held run never asks skipTurn — the rails decide before any worker (D-ORC68)", async () => {
    const asked: WorldFacts[] = [];
    const w = withWorker((f) => (asked.push(f), true));
    w.facts.position = { idle: false };
    await runOne(w.deps, await w.claim());
    expect(asked).toEqual([]);
    expect(w.calls).toEqual([]);
  });
});
