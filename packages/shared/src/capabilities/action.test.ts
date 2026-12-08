import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CARD_CAPABILITY_CONTRACTS } from "../efs/registry.js";
import { ACTION_APPROVALS, actionReachesDriver, buildActionRegistry, defineAction, modeCeilingForRisk, needsDeskConfirm, type ActionContract } from "./action.js";
import { EFS_CARD_ACTION_RISK, efsCardActions } from "./efs.js";
import { ACTION_REGISTRY } from "./index.js";

const message: ActionContract = {
  key: "messaging.message_driver",
  module: "messaging",
  target: "messaging.driver",
  intent: "message_driver",
  input: z.object({ driverId: z.string(), text: z.string().max(2500) }),
  risk: "reversible",
  approval: "user_confirm",
  idempotency: "required",
  timeoutMs: 15_000,
  auditAction: "messaging.driver_messaged",
  sectionRequired: "maintenance",
};

describe("defineAction (D-ORC13)", () => {
  it("accepts a well-formed action", () => {
    expect(defineAction(message)).toBe(message);
  });

  it.each<[string, Partial<ActionContract>]>([
    ["a key without a module", { key: "message_driver" }],
    ["a key under another module", { key: "fleetpal.message_driver" }],
    ["an unknown risk", { risk: "spicy" as never }],
    ["an unknown approval", { approval: "maybe" as never }],
    ["optional idempotency", { idempotency: "optional" as never }],
    ["a zero timeout", { timeoutMs: 0 }],
    ["a timeout past two minutes", { timeoutMs: 120_001 }],
    ["a read that asks for approval", { risk: "read", approval: "user_confirm" }],
    ["a money action with no approval", { risk: "money", approval: "none" }],
    ["an irreversible action with no approval", { risk: "irreversible", approval: "none" }],
    ["an empty audit action", { auditAction: " " }],
  ])("refuses %s", (_n, patch) => {
    expect(() => defineAction({ ...message, ...patch })).toThrow(/Action/);
  });

  it("money and irreversible are capped at confirm; read and reversible may act", () => {
    expect([modeCeilingForRisk("read"), modeCeilingForRisk("reversible"), modeCeilingForRisk("money"), modeCeilingForRisk("irreversible")])
      .toEqual(["act", "act", "confirm", "confirm"]);
  });

  it("the registry refuses a duplicate key", () => {
    expect(() => buildActionRegistry([message, message])).toThrow(/declared twice/);
  });
});

describe("record_approval (REPAIR-WORKER-PLAN D-RW41, ORC-K7)", () => {
  // A money write whose person approves the record on its own page — fleetpal.open_work_order's shape (D-RW41 §5).
  const recordApproved: ActionContract = {
    ...message,
    key: "fleetpal.open_work_order",
    module: "fleetpal",
    target: "fleetpal.work_order",
    intent: "open",
    risk: "money",
    approval: "record_approval",
    recordApproval: { permission: "maintenance.approve_work_orders", where: "Shop › Open work orders" },
  };

  it("accepts a record-approved money action that names its permission and page, and the ceiling stays confirm", () => {
    expect(defineAction(recordApproved)).toBe(recordApproved);
    expect(modeCeilingForRisk(recordApproved.risk)).toBe("confirm");
  });

  it.each<[string, Partial<ActionContract>]>([
    ["no recordApproval", { recordApproval: undefined }],
    ["a permission that is not in the named-permission catalogue", { recordApproval: { permission: "maintenance.anything" as never, where: "Shop › Open work orders" } }],
    ["an empty page", { recordApproval: { permission: "maintenance.approve_work_orders", where: "  " } }],
  ])("defineAction refuses record_approval with %s", (_n, patch) => {
    expect(() => defineAction({ ...recordApproved, ...patch })).toThrow(/recordApproval/);
  });

  it("defineAction refuses recordApproval declared on a desk-confirmed action, where nothing would read it", () => {
    expect(() => defineAction({ ...recordApproved, approval: "user_confirm" })).toThrow(/belongs only to a record_approval action/);
  });

  it("needsDeskConfirm: only user_confirm and second_approver are held for the desk", () => {
    expect(ACTION_APPROVALS.map((approval) => [approval, needsDeskConfirm({ approval })])).toEqual([
      ["none", false],
      ["user_confirm", true],
      ["second_approver", true],
      ["record_approval", false],
    ]);
  });
});

describe("EFS card capabilities mapped, not rewritten", () => {
  it("the risk table has exactly one row per card contract — a new card capability cannot register without one", () => {
    expect(Object.keys(EFS_CARD_ACTION_RISK).sort()).toEqual(Object.keys(CARD_CAPABILITY_CONTRACTS).sort());
  });

  it("each mapped action carries the contract's own intent, schema and audit action", () => {
    for (const a of efsCardActions()) {
      const c = CARD_CAPABILITY_CONTRACTS[a.key.replace(/^efs\./, "")]!;
      expect(a.intent).toBe(c.intent);
      expect(a.input).toBe(c.schema);
      expect(a.auditAction).toBe(c.auditAction);
      expect(a.sectionRequired).toBe("fuel");
    }
  });

  it("no card write can ever reach act (plan §9: no card hold in act mode)", () => {
    for (const a of efsCardActions()) {
      expect(modeCeilingForRisk(a.risk)).toBe("confirm");
      expect(a.approval).toBe("second_approver");
    }
  });

  it("the registry holds every card action under efs.<key>", () => {
    expect(Object.keys(ACTION_REGISTRY).filter((k) => k.startsWith("efs.")).sort())
      .toEqual(Object.keys(CARD_CAPABILITY_CONTRACTS).map((k) => `efs.${k}`).sort());
  });
});

describe("actionReachesDriver (D-ORC33, D-ORC34; ORC-K5)", () => {
  it("is read off the declared target: lane M's driver messages reach a driver, an EFS card action does not", () => {
    expect(actionReachesDriver(ACTION_REGISTRY["messaging.message_driver"]!)).toBe(true);
    expect(actionReachesDriver(ACTION_REGISTRY["messaging.text_driver"]!)).toBe(true);
    for (const a of efsCardActions()) expect(actionReachesDriver(a)).toBe(false);
  });
});
