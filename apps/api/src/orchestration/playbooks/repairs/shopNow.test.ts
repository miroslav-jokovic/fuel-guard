import { describe, expect, it } from "vitest";
import { ACTION_REGISTRY, chooseBreakdownShopAction, draftRepairWorkOrderAction, sendBreakdownDriverAction, REPAIRS_CASE_NOT_FOUND, REPAIRS_HAND_OFF_STEP, repairsPlaybook, repairsWorkerCard, type RepairsFacts, type RepairsRunFacts, type RepairsShopsFact } from "@silvicom/shared";
import type { OpsRunRow } from "../../../modules/ops/index.js";
import { createSupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { chooseBreakdownShopExecutor, REPAIRS_CHOOSE_SHOP_STEP, REPAIRS_DRAFT_STEP, REPAIRS_SEND_DRIVER_STEP, repairsChooseShopTool, repairsDraftWorkOrderTool, repairsSendDriverTool, sendBreakdownDriverExecutor } from "./shopNow.js";

// RW-R4 (D-RW75–D-RW77): on shop_now the worker chooses a shop from repair search's list — only one of ours with a
// FleetPal store — and drafts the 360 order there with no figure, for a person to price, submit and approve.
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const CASE = "33333333-4444-4555-8666-777777777777";
const RUN = "44444444-5555-4666-8777-888888888888";
const SHOP = "55555555-6666-4777-8888-999999999999";
const TRUCK = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const run = { id: RUN, org_id: ORG, subject_id: CASE } as OpsRunRow;
const shops = (over: Partial<Extract<RepairsShopsFact, { candidates: unknown }>> = {}): RepairsShopsFact => ({
  chip: "tire", chipFrom: "case", radiusMiles: 25, widest: false, questions: [], repairCodesUnavailable: false, overtureUnavailable: false,
  candidates: [
    { rank: 1, shopId: SHOP, fleetpalLocationId: "fp-store-1", name: "Loves Tire Care", distanceMiles: 4, group: "used_before", reasons: [] },
    { rank: 2, shopId: null, fleetpalLocationId: null, name: "Roadside Tire Co", distanceMiles: 6, group: "other", reasons: [] },
  ],
  ...over,
});
const facts = (s: RepairsShopsFact | undefined = shops(), version: number | null = 3): RepairsRunFacts => ({
  case: { ...REPAIRS_CASE_NOT_FOUND, found: true, status: "open", unitKind: "truck", version },
  desk: { kind: "truck", samsaraId: "sam-1", name: "Truck 101" },
  research: {
    gatheredAt: "2026-12-11T12:00:00.000Z", unit: { kind: "truck", id: TRUCK, unitNumber: "101", driverId: null }, codes: [],
    position: { unknownWhy: "x" }, hos: { unknownWhy: "x" }, load: { unknownWhy: "x" }, shop: { unknownWhy: "x" }, repairs: { unknownWhy: "x" },
    components: { searched: ["tire"], choices: [{ id: "c-tire", code: "017-001", description: "Tire" }] }, shops: s,
  } as RepairsFacts,
});

describe("shop_now's declaration (RW-R4)", () => {
  it("choose_shop is reversible with no approval of its own; both actions are on the playbook and the card", () => {
    expect(ACTION_REGISTRY[chooseBreakdownShopAction.key]).toMatchObject({ risk: "reversible", approval: "none" });
    for (const key of [chooseBreakdownShopAction.key, draftRepairWorkOrderAction.key]) {
      expect(repairsPlaybook.actions).toContain(key);
      expect(repairsWorkerCard.tools.action).toContain(key);
    }
  });
});

describe("roadrepair.choose_shop's tool (RW-R4)", () => {
  it("plans the choice at the case's version for the run — the model names only the shop and why", () => {
    const p = repairsChooseShopTool.plan({ shopId: SHOP, why: "Used before for tires, 4 miles." }, facts(), run);
    expect(p).toEqual({ stepKey: REPAIRS_CHOOSE_SHOP_STEP, capability: chooseBreakdownShopAction.key, driverId: null,
      request: { breakdownId: CASE, version: 3, runId: RUN, shopId: SHOP, why: "Used before for tires, 4 miles." } });
    expect(chooseBreakdownShopAction.input.safeParse(p.request).success).toBe(true);
  });

  it("⚠ a shop not on the list, one without a FleetPal store, unreadable repair codes, or no version → hand-off", () => {
    const plan = (f: RepairsRunFacts, shopId = SHOP) => repairsChooseShopTool.plan({ shopId, why: "" }, f, run).stepKey;
    expect(plan(facts(), "77777777-0000-4000-8000-000000000000")).toBe(REPAIRS_HAND_OFF_STEP);
    expect(plan(facts(shops({ candidates: [{ rank: 1, shopId: SHOP, fleetpalLocationId: null, name: "X", distanceMiles: 1, group: "other", reasons: [] }] })))).toBe(REPAIRS_HAND_OFF_STEP);
    expect(plan(facts(shops({ repairCodesUnavailable: true })))).toBe(REPAIRS_HAND_OFF_STEP);
    expect(plan(facts({ unknownWhy: "no position" }))).toBe(REPAIRS_HAND_OFF_STEP);
    expect(plan(facts(shops(), null))).toBe(REPAIRS_HAND_OFF_STEP);
  });
});

describe("maintenance.draft_repair_work_order's tool on shop_now (RW-R4)", () => {
  it("drafts at the shop's FleetPal store, unsubmitted, with no figure, proposing EMERGENCY", () => {
    const p = repairsDraftWorkOrderTool.plan({ shopId: SHOP, lines: [{ description: "Right rear outer tire flat", component: "c-tire" }] }, facts(), run);
    expect(p.stepKey).toBe(REPAIRS_DRAFT_STEP);
    expect(p.capability).toBe(draftRepairWorkOrderAction.key);
    expect(p.request).toMatchObject({
      unit: { kind: "truck", id: TRUCK }, workPlace: "vendor", fleetpalVendorLocationId: "fp-store-1", source: "case", breakdownId: CASE, runId: RUN,
      submit: false, estimate: null, repairPriorityClass: "EMERGENCY", priority: null,
      jobLines: [{ componentFleetpalId: "c-tire", description: "Right rear outer tire flat", amount: null }],
    });
    expect(draftRepairWorkOrderAction.input.safeParse(p.request).success).toBe(true);
  });

  it("⚠ a component FleetPal did not list is dropped to null for the person to pick, never kept", () => {
    const p = repairsDraftWorkOrderTool.plan({ shopId: SHOP, lines: [{ description: "Brake chamber", component: "c-guessed" }] }, facts(), run);
    expect((p.request as { jobLines: Array<{ componentFleetpalId: string | null }> }).jobLines[0]!.componentFleetpalId).toBeNull();
  });

  it("⚠ a shop not pickable this turn → hand-off; the model cannot write a price", () => {
    expect(repairsDraftWorkOrderTool.plan({ shopId: "other", lines: [{ description: "x", component: null }] }, facts(), run).stepKey).toBe(REPAIRS_HAND_OFF_STEP);
    expect(repairsDraftWorkOrderTool.input.safeParse({ shopId: SHOP, lines: [{ description: "x", component: null, amount: 400 }] }).success).toBe(false);
    expect(repairsDraftWorkOrderTool.input.safeParse({ shopId: SHOP, estimate: 400, lines: [{ description: "x", component: null }] }).success).toBe(false);
  });
});

describe("chooseBreakdownShopExecutor (RW-R4)", () => {
  const request = { breakdownId: CASE, version: 3, runId: RUN, shopId: SHOP, why: "Used before." };

  it("chooses through 0772's door as policy:repairs for the run, at the version", async () => {
    const rec = createSupabaseRecorder({ rpc: { choose_breakdown_shop_as_policy: { id: CASE, status: "shop_chosen", version: 4 } } });
    expect(await chooseBreakdownShopExecutor(rec.client).execute({ orgId: ORG, request } as never)).toEqual({ kind: "succeeded", result: { breakdownId: CASE, status: "shop_chosen", version: 4 } });
    expect(rec.rpcs()).toEqual([{ fn: "choose_breakdown_shop_as_policy", args: { p_org: ORG, p_policy: "policy:repairs", p_run: RUN, p_id: CASE, p_version: 3, p_shop: SHOP, p_why: "Used before." } }]);
  });

  it("⚠ a refusal (a person is choosing: BD003) fails having written nothing; a fault is unknown, never repeated", async () => {
    const refused = createSupabaseRecorder({ rpc: { choose_breakdown_shop_as_policy: { error: { code: "BD003", message: "invalid" } } } });
    expect(await chooseBreakdownShopExecutor(refused.client).execute({ orgId: ORG, request } as never)).toMatchObject({ kind: "failed", error: expect.stringContaining("invalid_action") });
    const fault = createSupabaseRecorder({ rpc: { choose_breakdown_shop_as_policy: { error: { code: "57014", message: "statement timeout" } } } });
    expect(await chooseBreakdownShopExecutor(fault.client).execute({ orgId: ORG, request } as never)).toMatchObject({ kind: "unknown" });
  });

  it("an input off the contract is refused before any write", async () => {
    const rec = createSupabaseRecorder({ rpc: {} });
    expect(await chooseBreakdownShopExecutor(rec.client).execute({ orgId: ORG, request: { ...request, shopId: "not-an-id" } } as never)).toMatchObject({ kind: "failed" });
    expect(rec.rpcs()).toEqual([]);
  });
});

// RW-R4 (D-RW78): after a person approved the order at the chosen shop, the worker tells the driver and records it.
describe("roadrepair.send_driver (RW-R4, D-RW78)", () => {
  const ORDER = "88888888-9999-4aaa-8bbb-cccccccccccc";
  const sent = (over: Partial<RepairsRunFacts["case"]> = {}): RepairsRunFacts => {
    const f = facts();
    return { ...f, case: { ...f.case, status: "shop_chosen", chosenShopId: SHOP, approvedOrderId: ORDER, ...over } };
  };

  it("is reversible with no approval of its own (the order's approval is what it rests on), on the playbook and the card", () => {
    expect(ACTION_REGISTRY[sendBreakdownDriverAction.key]).toMatchObject({ risk: "reversible", approval: "none" });
    expect(repairsPlaybook.actions).toContain(sendBreakdownDriverAction.key);
    expect(repairsWorkerCard.tools.action).toContain(sendBreakdownDriverAction.key);
  });

  it("plans the record at the case's version for the run; the model gives nothing", () => {
    const p = repairsSendDriverTool.plan({}, sent(), run);
    expect(p).toEqual({ stepKey: REPAIRS_SEND_DRIVER_STEP, capability: sendBreakdownDriverAction.key, driverId: null, request: { breakdownId: CASE, version: 3, runId: RUN } });
    expect(sendBreakdownDriverAction.input.safeParse(p.request).success).toBe(true);
  });

  it("⚠ not shop_chosen, no approved order, or no version → hand-off, never a record", () => {
    const plan = (f: RepairsRunFacts) => repairsSendDriverTool.plan({}, f, run).stepKey;
    expect(plan(sent({ status: "open" }))).toBe(REPAIRS_HAND_OFF_STEP);
    expect(plan(sent({ approvedOrderId: null }))).toBe(REPAIRS_HAND_OFF_STEP);
    expect(plan(sent({ version: null }))).toBe(REPAIRS_HAND_OFF_STEP);
  });

  it("records through 0772's door as policy:repairs for the run, at the version", async () => {
    const rec = createSupabaseRecorder({ rpc: { send_breakdown_driver_as_policy: { id: CASE, status: "driver_sent", version: 5, repairWorkOrderId: ORDER } } });
    const request = { breakdownId: CASE, version: 4, runId: RUN };
    expect(await sendBreakdownDriverExecutor(rec.client).execute({ orgId: ORG, request } as never)).toEqual({ kind: "succeeded", result: { breakdownId: CASE, status: "driver_sent", version: 5, repairWorkOrderId: ORDER } });
    expect(rec.rpcs()).toEqual([{ fn: "send_breakdown_driver_as_policy", args: { p_org: ORG, p_policy: "policy:repairs", p_run: RUN, p_id: CASE, p_version: 4 } }]);
  });

  it("⚠ a refusal (no approved order at the chosen store: BD003) fails having written nothing; a fault is unknown, never repeated", async () => {
    const request = { breakdownId: CASE, version: 4, runId: RUN };
    const refused = createSupabaseRecorder({ rpc: { send_breakdown_driver_as_policy: { error: { code: "BD003", message: "invalid" } } } });
    expect(await sendBreakdownDriverExecutor(refused.client).execute({ orgId: ORG, request } as never)).toMatchObject({ kind: "failed", error: expect.stringContaining("invalid_action") });
    const fault = createSupabaseRecorder({ rpc: { send_breakdown_driver_as_policy: { error: { code: "57014", message: "statement timeout" } } } });
    expect(await sendBreakdownDriverExecutor(fault.client).execute({ orgId: ORG, request } as never)).toMatchObject({ kind: "unknown" });
    const off = createSupabaseRecorder({ rpc: {} });
    expect(await sendBreakdownDriverExecutor(off.client).execute({ orgId: ORG, request: { ...request, extra: 1 } } as never)).toMatchObject({ kind: "failed" });
    expect(off.rpcs()).toEqual([]);
  });
});
