import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildActionRegistry, defineAction } from "@silvicom/shared";
import { DRIVER, opsRunnerWorld as world } from "../../testing/opsRunnerWorld.js";
import { runOne, type OpsRunnerDeps } from "./runner.js";
import type { OpsExecuteCall, OpsPlannedAction } from "./runtime.js";

// ORC-K7 (REPAIR-WORKER-PLAN D-RW41): an action whose person approves its RECORD — a 360 work order approved on
// "Shop › Open work orders" — runs in confirm without a desk hold; its executor proves the approval at run time.
// The desk-confirmed kinds still hold. Every test here uses the shared runner world plus one record-approved
// action, added to this file's registry and playbook only.

const RECORD_ACTION = "fleetpal.open_work_order";

function withRecordApproved(plan: OpsPlannedAction[]) {
  const w = world({ plan });
  const declared = defineAction({
    key: RECORD_ACTION, module: "fleetpal", target: "fleetpal.work_order", intent: "open", input: z.object({}),
    risk: "money", approval: "record_approval",
    recordApproval: { permission: "maintenance.approve_work_orders", where: "Shop › Open work orders" },
    idempotency: "required", timeoutMs: 1_000, auditAction: "ops.fleetpal.open_work_order", sectionRequired: "maintenance",
  });
  const sent: OpsExecuteCall[] = [];
  const pb = w.runtime;
  const deps: OpsRunnerDeps = {
    ...w.deps,
    registry: buildActionRegistry([...Object.values(w.deps.registry!), declared]),
    playbooks: new Map([[pb.contract.key, { ...pb, contract: { ...pb.contract, actions: [...pb.contract.actions, RECORD_ACTION] } } as never]]),
    executors: { ...w.deps.executors, [RECORD_ACTION]: { execute: async (a) => (sent.push(a), { kind: "succeeded", result: { workOrderId: "wo-1" } }) } },
  };
  return { w, deps, sent };
}

const openOrder: OpsPlannedAction = { stepKey: "open_work_order", capability: RECORD_ACTION, request: { repairWorkOrderId: "rwo-1" }, driverId: null };
const message: OpsPlannedAction = { stepKey: "message_driver", capability: "samsara.message_driver", request: { text: "engine idling" }, driverId: DRIVER };

describe("ORC-K7 runner — record_approval runs in confirm without a desk hold (D-RW41)", () => {
  it("the runner runs a record_approval action in confirm with no hold, and still holds the user_confirm one after it", async () => {
    const { w, deps, sent } = withRecordApproved([openOrder, message]);
    w.store.switches.playbookMode = "confirm";
    w.store.addRun();
    expect(await runOne(deps, await w.claim())).toBe("awaiting_confirm");
    // The record-approved write went out once, as the policy: no desk approver is copied onto it (D-RW41 §4).
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ approvedBy: null, principal: "policy:test_playbook@1" });
    expect(w.store.actions.map((a) => [a.capability, a.status, a.approvedBy])).toEqual([
      [RECORD_ACTION, "succeeded", null],
      ["samsara.message_driver", "pending", null],
    ]);
    // The driver message, a user_confirm action, is the one the desk now holds.
    expect(w.calls).toEqual([]);
    expect(w.store.steps.filter((s) => s.kind === "act").map((s) => `${s.stepKey}:${s.outcome}`)).toEqual(["open_work_order:acted", "message_driver:awaiting_confirm"]);
  });

  it("a record_approval action never runs above confirm: in act its money ceiling still applies, and it runs as in confirm", async () => {
    const { w, deps, sent } = withRecordApproved([openOrder]);
    w.store.switches.playbookMode = "act";
    w.store.addRun();
    expect(await runOne(deps, await w.claim())).toBe("waiting");
    expect(sent).toHaveLength(1);
    expect(w.store.steps.find((s) => s.kind === "act")).toMatchObject({ mode: "confirm", outcome: "acted" });
  });

  it("watch still records would_act for a record_approval action and sends nothing", async () => {
    const { w, deps, sent } = withRecordApproved([openOrder]);
    w.store.switches.playbookMode = "watch";
    w.store.addRun();
    expect(await runOne(deps, await w.claim())).toBe("waiting");
    expect(sent).toEqual([]);
    expect(w.store.actions).toEqual([]);
    expect(w.store.steps.filter((s) => s.kind === "act").map((s) => s.outcome)).toEqual(["would_act"]);
  });

  it("a record_approval action left pending by a crash is resumed and sent in confirm, not re-held for the desk", async () => {
    const { w, deps, sent } = withRecordApproved([openOrder]);
    w.store.switches.playbookMode = "confirm";
    w.store.addRun();
    w.store.crashOn("actionTransition"); // dies ON mark_sent: the action is still pending, provably never sent
    await expect(runOne(deps, await w.claim())).rejects.toThrow("process died");
    expect(w.store.actions[0]).toMatchObject({ status: "pending", approvedBy: null });
    w.store.expireLease(w.store.runs[0]!.id);
    expect(await runOne(deps, await w.claim())).toBe("waiting");
    expect(sent).toHaveLength(1);
    expect(w.store.actions[0]!.status).toBe("succeeded");
  });
});
