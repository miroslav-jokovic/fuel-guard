import { describe, expect, it } from "vitest";
import type { AnyPlaybookRuntime } from "../modules/ops/index.js";
import { briefingWorkers, OPS_SHADOW_COUNTS_FROM } from "./opsRegistry.js";

/**
 * The briefing's list of workers (ORC-R5, ORC-I2) is the runner's own list: each worker carries the comparison
 * reader registered for it and the release its Shadow days count from (D-ORC111), and nothing else.
 */
const playbook = (key: string, worker: boolean) => ({ contract: { key, label: key.toUpperCase() }, worker: worker ? {} : undefined }) as unknown as AnyPlaybookRuntime;

describe("briefingWorkers (ORC-I2)", () => {
  it("lists only playbooks with a worker, each with its declared Shadow start and its comparison reader when there is one", () => {
    const compare = async () => ({ agreed: 0, workerOnly: 0, ruleOnly: 0 });
    const out = briefingWorkers([playbook("idling", true), playbook("tires", false), playbook("fuel", true)], { fuel: compare });
    expect(out).toEqual([
      { key: "idling", label: "IDLING", shadowSince: OPS_SHADOW_COUNTS_FROM.idling },
      { key: "fuel", label: "FUEL", compare },
    ]);
  });

  it("idling's Shadow counts from the instant v2026.12.09.3 went live, the release that fixed the act-time wrong facts", () => {
    expect(OPS_SHADOW_COUNTS_FROM.idling).toBe("2026-12-09T17:24:11.222Z");
  });
});

describe("the repair work order wiring (RW-F1w, D-RW51)", () => {
  it("loads the repair_work_orders playbook, and every action it declares has an executor beside it", async () => {
    const { testEnv } = await import("../testing/testEnv.js");
    const { opsExecutors, opsPlaybooks } = await import("./opsRegistry.js");
    // An offline client: building the registry reads no table, so nothing is reached.
    const env = testEnv({ SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SERVICE_ROLE_KEY: "test-service-role" });
    const playbook = opsPlaybooks(env).find((p) => p.contract.key === "repair_work_orders");
    expect(playbook).toBeDefined();
    const executors = opsExecutors(env);
    for (const action of playbook!.contract.actions) expect(executors[action], action).toBeDefined();
    expect(executors["maintenance.draft_repair_work_order"]).toBeDefined();
    expect(executors["maintenance.attach_repair_bill"]).toBeDefined(); // D-RW53, PR 3219
    // RW-B4w: the bills worker is loaded too, and its one action (followups.open_case) has its executor.
    const bills = opsPlaybooks(env).find((p) => p.contract.key === "repair_bills");
    expect(bills).toBeDefined();
    for (const action of bills!.contract.actions) expect(executors[action], action).toBeDefined();
  });
});

describe("the road worker's wiring (RW-R3, MAIN)", () => {
  it("loads the repairs playbook without a worker, and every action it declares has an executor beside it", async () => {
    const { testEnv } = await import("../testing/testEnv.js");
    const { opsExecutors, opsPlaybooks } = await import("./opsRegistry.js");
    const env = testEnv({ SUPABASE_URL: "http://127.0.0.1:9", SUPABASE_SERVICE_ROLE_KEY: "test-service-role" });
    const repairs = opsPlaybooks(env).find((p) => p.contract.key === "repairs");
    expect(repairs).toBeDefined();
    // D-RW13: the worker joins only after the labelled replay's recordings; until then the code rule alone runs.
    expect(repairs!.worker).toBeUndefined();
    const executors = opsExecutors(env);
    for (const action of repairs!.contract.actions) expect(executors[action], action).toBeDefined();
  });
});
