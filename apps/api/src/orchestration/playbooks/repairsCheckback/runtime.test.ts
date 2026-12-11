import { describe, expect, it } from "vitest";
import { notifyDriverAction, openCaseAction, reopenBreakdownAction, REPAIRS_CHECKBACK_TEMPLATE, type BreakdownDetail, type BreakdownSummary } from "@silvicom/shared";
import { createOpsMemoryStore } from "../../../testing/opsMemoryStore.js";
import { createSupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { opsTick, type AnyPlaybookRuntime, type OpsRunnerDeps } from "../../../modules/ops/index.js";
import { liveRepairCloses, reopenBreakdownExecutor, repairsCheckbackMessageId, repairsCheckbackRuntime, repairsCheckbackWindow, startRepairsCheckbackRuns } from "./runtime.js";

// RW-R5 slice 2 (D-RW85, O12): the driver's check-back on the engine — a whole run per scenario, through `opsTick`, with
// executors that change the world as the real ones would. Fixtures invented.
const ORG = "00000000-0000-4000-8000-0000000000a1";
const CASE = "00000000-0000-4000-8000-0000000000c1";
const TRUCK = "00000000-0000-4000-8000-0000000000d1";
const DRIVER = "00000000-0000-4000-8000-0000000000e1";
const SAMSARA = "281474976710655";
const CLOSED_AT = "2026-12-09T15:00:00.000Z";
const T0 = new Date("2026-12-10T16:00:00Z"); // 25 hours after the close
const HOUR = 60 * 60_000;

const summary = (over: Partial<BreakdownSummary> = {}): BreakdownSummary => ({
  id: CASE, unitKind: "truck", vehicleId: TRUCK, trailerId: null, status: "closed", openedFrom: "stop_lamp", openedByPolicy: "policy:repairs",
  problemChips: [], problemNote: null, canMove: null, loaded: null, hazmat: null, reeferRunning: null, origin: null, chosenShopId: "shop-1",
  fleetpalWorkOrderId: null, closeReason: "repaired_in_shop", closedAt: CLOSED_AT, version: 6, createdAt: "2026-12-08T14:00:00.000Z", updatedAt: CLOSED_AT,
  ...over,
});
const detail = (over: Partial<BreakdownSummary> = {}): BreakdownDetail => ({ ...summary(over), events: [] });

function harness(mode: "watch" | "act", opts: { samsaraId?: string | null; driverId?: string | null } = {}) {
  let now = T0;
  let current: BreakdownDetail | null = detail();
  let sentAt: string | null = null;
  let reply: { body: string; at: string } | null = null;
  const store = createOpsMemoryStore(() => now, ORG);
  store.switches.playbookMode = mode;
  const sent: Record<string, unknown>[] = [];
  const reopened: Record<string, unknown>[] = [];
  const opened: Record<string, unknown>[] = [];
  const runtime = repairsCheckbackRuntime({
    readCase: async (_o, id) => (current?.id === id ? current : null),
    readTruck: async () => ({ unitNumber: "512", driverId: opts.driverId === undefined ? DRIVER : opts.driverId }),
    readSamsaraId: async () => (opts.samsaraId === undefined ? SAMSARA : opts.samsaraId),
    readReply: async () => ({ sentAt, reply }),
  });
  const deps: OpsRunnerDeps = {
    store,
    playbooks: new Map<string, AnyPlaybookRuntime>([["repairs_checkback", runtime as AnyPlaybookRuntime]]),
    executors: {
      [notifyDriverAction.key]: { execute: async (c: { request: Record<string, unknown> }) => (sent.push(c.request), (sentAt = now.toISOString()), { kind: "succeeded", result: {} }) },
      [reopenBreakdownAction.key]: {
        execute: async (c: { request: Record<string, unknown> }) => (reopened.push(c.request), (current = detail({ status: "open", closeReason: null, closedAt: null, version: 7 })), { kind: "succeeded", result: {} }),
      },
      [openCaseAction.key]: { execute: async (c: { request: Record<string, unknown> }) => (opened.push(c.request), { kind: "done", externalRef: "fu-1" }) },
    } as unknown as OpsRunnerDeps["executors"],
    audit: async () => true,
    dayStart: async () => "2026-12-10T06:00:00.000Z",
    worker: "runner-a",
    now: () => now,
  };
  async function tick(minutes = 61) {
    await startRepairsCheckbackRuns(store, ORG, [summary()]);
    await opsTick(deps, false);
    now = new Date(now.getTime() + minutes * 60_000);
  }
  const run = () => store.runs[0]!;
  // How it resolved: the `resolve` step's outcome (GREEN `fixed`, GRAY `not_a_problem`); null = not resolved.
  // Why it is held: the hold on its last step (the memory store keeps the reason there, as the steps table does).
  const held = () => store.steps[store.steps.length - 1]?.holdReason ?? null;
  const outcome = () => (store.steps.find((st) => st.kind === "resolve")?.detail as { outcome?: string } | undefined)?.outcome ?? null;
  return { store, tick, sent, reopened, opened, run, outcome, held, answer: (body: string) => (reply = { body, at: now.toISOString() }) };
}

describe("repairs check-back — the run starter (D-RW85)", () => {
  it("one source per repaired truck close, keyed by the close; trailers and other closes are never asked", () => {
    expect(liveRepairCloses([summary(), summary({ id: "c2", unitKind: "trailer", vehicleId: null, trailerId: "t1" }), summary({ id: "c3", closeReason: "towed_in" })])).toEqual([
      { sourceId: `${CASE}~checkback@${CLOSED_AT}`, subjectKind: "breakdown", subjectId: CASE, vehicleId: TRUCK, since: CLOSED_AT },
    ]);
  });

  it("reads closes from one to seven days back", () => {
    expect(repairsCheckbackWindow(T0)).toEqual({ fromIso: "2026-12-03T16:00:00.000Z", toIso: "2026-12-09T16:00:00.000Z" });
  });

  it("⚠ one message per close: a finished run is never started again for the same close", async () => {
    const h = harness("act");
    await h.tick();
    h.answer("YES");
    await h.tick();
    await h.tick();
    await h.tick();
    expect(h.store.runs).toHaveLength(1);
    expect(h.sent).toHaveLength(1);
  });
});

describe("repairs check-back — a whole run (D-RW85)", () => {
  it("sends the owner's words once, to the truck's driver, keyed and categorised", async () => {
    const h = harness("act");
    await h.tick();
    expect(h.sent).toEqual([{
      driverId: DRIVER,
      text: "Silvicom: truck 512 was repaired at the shop yesterday. Is it running right? Reply YES or NO.",
      messageId: repairsCheckbackMessageId(h.run().id),
      runId: h.run().id,
      templateKey: REPAIRS_CHECKBACK_TEMPLATE,
    }]);
    await h.tick();
    expect(h.sent).toHaveLength(1);
    expect(h.run().state).toBe("waiting");
  });

  it("YES ends GREEN; nothing reopened, nobody handed anything", async () => {
    const h = harness("act");
    await h.tick();
    h.answer("Yes.");
    await h.tick();
    expect(h.run().state).toBe("resolved");
    expect(h.outcome()).toBe("fixed");
    expect(h.reopened).toEqual([]);
    expect(h.opened).toEqual([]);
  });

  it("NO reopens the case saying why, and the run ends GREEN once it is open", async () => {
    const h = harness("act");
    await h.tick();
    h.answer("no");
    await h.tick();
    expect(h.reopened).toEqual([{ breakdownId: CASE, version: 6, runId: h.run().id, why: "driver says not fixed" }]);
    await h.tick();
    expect(h.run().state).toBe("resolved");
    expect(h.outcome()).toBe("fixed");
  });

  it("any other answer goes on the maintenance desk on the truck, and the run ends there", async () => {
    const h = harness("act");
    await h.tick();
    h.answer("it pulls left when braking");
    await h.tick();
    expect(h.opened).toEqual([expect.objectContaining({ playbookKey: "repairs_checkback", category: "maintenance", subjectKind: "truck", subjectKey: SAMSARA, subjectName: "512", runId: h.run().id })]);
    expect(h.reopened).toEqual([]);
    // Cycle 3 hands it again — `openOrAttachCase` attaches to the case cycle 2 opened (a retry, never a second case).
    await h.tick();
    expect(h.opened).toHaveLength(2);
    expect(h.opened[1]).toEqual(h.opened[0]);
    await h.tick();
    expect(h.run().state).toBe("held");
    expect(h.held()).toBe("attempts_exhausted");
    expect(h.opened).toHaveLength(2);
  });

  it("no answer in a day ends quietly (GRAY), asked once", async () => {
    const h = harness("act");
    await h.tick(23 * 60);
    await h.tick(61);
    expect(h.run().state).toBe("waiting");
    await h.tick();
    expect(h.run().state).toBe("resolved");
    expect(h.outcome()).toBe("not_a_problem");
    expect(h.sent).toHaveLength(1);
  });

  it("⚠ a truck with nobody on it is never texted, and ends GRAY", async () => {
    const h = harness("act", { driverId: null });
    await h.tick();
    expect(h.sent).toEqual([]);
    expect(h.run().state).toBe("held");
    expect(h.held()).toBe("no_driver");
  });

  it("Shadow (watch) records what it would send and sends nothing", async () => {
    const h = harness("watch");
    await h.tick();
    expect(h.sent).toEqual([]);
    expect(h.store.steps.find((s) => s.stepKey === "send_checkback")).toMatchObject({ outcome: "would_act" });
  });
});

describe("reopenBreakdownExecutor — roadrepair.reopen", () => {
  const request = { breakdownId: CASE, version: 6, runId: "00000000-0000-4000-8000-0000000000f9", why: "driver says not fixed" };
  const call = (client: unknown, req: Record<string, unknown>) => reopenBreakdownExecutor(client as never).execute({ orgId: ORG, request: req } as never);

  it("reopens as the check-back's policy; a refusal fails it; a fault is unknown (never repeated, D-ORC15)", async () => {
    const ok = createSupabaseRecorder({ rpc: { reopen_breakdown_as_policy: { id: CASE, status: "open", version: 7 } } });
    expect(await call(ok.client, request)).toEqual({ kind: "succeeded", result: { breakdownId: CASE, status: "open", version: 7 } });
    expect(ok.rpcs()[0]!.args).toMatchObject({ p_org: ORG, p_policy: "policy:repairs_checkback", p_id: CASE, p_version: 6, p_why: "driver says not fixed" });
    const refused = createSupabaseRecorder({ rpc: { reopen_breakdown_as_policy: { error: { code: "BD003", message: "another case open" } } } });
    expect(await call(refused.client, request)).toMatchObject({ kind: "failed" });
    const fault = createSupabaseRecorder({ rpc: { reopen_breakdown_as_policy: { error: { code: "57014", message: "timeout" } } } });
    expect(await call(fault.client, request)).toMatchObject({ kind: "unknown" });
  });

  it("a request without its why is refused before the door", async () => {
    const rec = createSupabaseRecorder({ rpc: { reopen_breakdown_as_policy: { id: CASE, status: "open", version: 7 } } });
    expect(await call(rec.client, { ...request, why: "" })).toMatchObject({ kind: "failed" });
    expect(rec.rpcs()).toEqual([]);
  });
});
