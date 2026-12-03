import { afterEach, describe, expect, it, vi } from "vitest";
import { FOLLOW_UP_CATEGORY_SECTION, idleMessageTemplateKey } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../testing/supabaseRecorder.js";
import { driverLineStops, type DriverLineStop } from "../modules/messaging/actions/driverMessageFacts.js";
import { openDriverStopCases } from "./driverStopCases.js";

/**
 * Q-ORC22 (OPERATIONS-ORCHESTRATOR-PLAN, ruled 2026-12-03): every STOP on the driver line opens ONE case for the
 * driver's managers through `followups.open_case`, deduped per driver per stopped category (D-ORC8).
 */
const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const COMM = "66666666-6666-4666-8666-666666666666";
const NOW = new Date("2026-12-03T18:00:00Z");

afterEach(() => vi.restoreAllMocks());

const stop = (o: Partial<DriverLineStop> = {}): DriverLineStop => ({
  orgId: ORG, driverId: DRIVER, samsaraDriverId: "sd-42", driverName: "Ana Petrovic", stoppedCategory: "idling", ...o,
});

/**
 * `follow_ups` that remembers what was inserted, so a second STOP finds the first STOP's open case — the unique
 * index's (org, rule, subject kind, subject) key, read by the door's own filters.
 */
function desk() {
  const rows: Array<Record<string, unknown>> = [];
  const matches = (q: RecordedQuery, r: Record<string, unknown>) => q.filters().every((f) => f.col === "status" || r[f.col] === f.val);
  const rec = createSupabaseRecorder({
    tables: {
      follow_ups: (q) => {
        if (q.write?.method === "insert") {
          const row = { id: `case-${rows.length + 1}`, version: 1, ...(q.write.payload as Record<string, unknown>) };
          rows.push(row);
          return { data: [row] };
        }
        if (q.write) return { data: [] };
        const open = q.ops.some((o) => o.method === "neq" && o.args[0] === "status");
        return { data: open ? rows.filter((r) => matches(q, r) && r.status !== "closed") : [] };
      },
      audit_logs: [],
    },
    rpc: () => ({ data: null }),
  });
  return { rec, rows };
}

const inserts = (rec: ReturnType<typeof desk>["rec"]) => rec.writtenRows("follow_ups").filter((r) => "rule_key" in r);

describe("a driver's STOP opens a case for the people who manage the driver (Q-ORC22)", () => {
  it("a STOP to an idling text opens one idling case on the maintenance desk, about the driver, through followups.open_case", async () => {
    const { rec } = desk();
    expect(await openDriverStopCases(rec.client, [stop()], "in-1", NOW)).toBe(1);
    expect(inserts(rec)).toHaveLength(1);
    expect(inserts(rec)[0]).toMatchObject({
      org_id: ORG, rule_key: "stop:idling", category: "idling", severity: "normal", subject_kind: "driver",
      subject_samsara_id: "sd-42", subject_name: "Ana Petrovic", status: "new", source_kind: null, run_id: null,
    });
    // The desk is derived from the category, never chosen here.
    expect(FOLLOW_UP_CATEGORY_SECTION[inserts(rec)[0]!.category as "idling"]).toBe("maintenance");
    expect(rec.writtenRows("audit_logs")[0]).toMatchObject({ org_id: ORG, action: "followups.case_opened", actor_id: null });
    expectOrgScoped(rec, ORG);
  });

  it("a second STOP to the same category attaches to the open case and opens no other", async () => {
    const { rec } = desk();
    await openDriverStopCases(rec.client, [stop()], "in-1", NOW);
    expect(await openDriverStopCases(rec.client, [stop()], "in-2", new Date(NOW.getTime() + 60_000))).toBe(0);
    expect(inserts(rec)).toHaveLength(1);
    const attach = rec.forTable("follow_ups").filter((q) => q.write?.method === "update");
    expect(attach).toHaveLength(1);
    expect(attach[0]!.write!.payload).toMatchObject({ warning_count: 2 });
    // A STOP to ANOTHER kind of text is its own case.
    await openDriverStopCases(rec.client, [stop({ stoppedCategory: "safety" })], "in-3", NOW);
    expect(inserts(rec).map((r) => r.rule_key)).toEqual(["stop:idling", "stop:safety"]);
    expectOrgScoped(rec, ORG);
  });

  it("a STOP to an uncategorised text still opens a case: compliance, on the safety desk", async () => {
    const { rec } = desk();
    expect(await openDriverStopCases(rec.client, [stop({ stoppedCategory: null })], "in-1", NOW)).toBe(1);
    expect(inserts(rec)[0]).toMatchObject({ rule_key: "stop:uncategorised", category: "compliance", subject_kind: "driver" });
    expect(FOLLOW_UP_CATEGORY_SECTION.compliance).toBe("safety");
    expectOrgScoped(rec, ORG);
  });

  it("each carrier's case is written in that carrier only, and a driver with no Samsara id opens nothing (Q-ORC24)", async () => {
    const OTHER = "99999999-9999-4999-8999-999999999999";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { rec } = desk();
    await openDriverStopCases(rec.client, [stop({ orgId: OTHER, stoppedCategory: null }), stop({ samsaraDriverId: null })], "in-1", NOW);
    expect(inserts(rec)).toEqual([expect.objectContaining({ org_id: OTHER, rule_key: "stop:uncategorised" })]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("STOP case not opened"), expect.objectContaining({ orgId: ORG }));
    expectOrgScoped(rec, OTHER);
  });

  it("a desk that cannot be written is logged, and the STOP's caller is never thrown at", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const rec = createSupabaseRecorder({ tables: { follow_ups: () => ({ error: { code: "XX000", message: "boom" } }) } });
    expect(await openDriverStopCases(rec.client, [stop()], "in-1", NOW)).toBe(0);
    expect(err).toHaveBeenCalledWith("[driver-texts] STOP case not opened", expect.objectContaining({ outcome: "unknown" }));
  });
});

describe("who a STOP came from (driverLineStops)", () => {
  const world = (templateKey: string | null, samsara: string | null = "sd-42") =>
    createSupabaseRecorder({
      tables: {
        driver_text_numbers: [{ org_id: ORG }],
        drivers: [{ id: DRIVER, phone: "312-555-0100", samsara_driver_id: samsara, first_name: "Ana", last_name: "Petrovic" }],
        communications: [{ id: COMM, occurred_at: "2026-12-03T17:00:00Z", template_key: templateKey }],
      },
    });

  it("names the driver and the category the STOP answered — the one its opt-out records", async () => {
    const rec = world(idleMessageTemplateKey("first"));
    expect(await driverLineStops(rec.client, "+13125550100", NOW)).toEqual([
      { orgId: ORG, driverId: DRIVER, samsaraDriverId: "sd-42", driverName: "Ana Petrovic", stoppedCategory: "idling" },
    ]);
    expectOrgScoped(rec, ORG, { exempt: ["driver_text_numbers"] });
  });

  it("an uncategorised text answers null, and so does no text of ours at all", async () => {
    expect((await driverLineStops(world("invite").client, "+13125550100", NOW))[0]!.stoppedCategory).toBeNull();
    const none = createSupabaseRecorder({
      tables: { driver_text_numbers: [{ org_id: ORG }], drivers: [{ id: DRIVER, phone: "312-555-0100", samsara_driver_id: null }], communications: [] },
    });
    expect(await driverLineStops(none.client, "+13125550100", NOW)).toEqual([
      { orgId: ORG, driverId: DRIVER, samsaraDriverId: null, driverName: null, stoppedCategory: null },
    ]);
  });
});
