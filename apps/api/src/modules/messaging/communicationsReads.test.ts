import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { CASE_COMMUNICATION_EXCERPT, readCaseCommunications } from "./communicationsReads.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const CASE = "22222222-2222-4222-8222-222222222222";
const DRIVER = "33333333-3333-4333-8333-333333333333";
const TRUCK = "44444444-4444-4444-8444-444444444444";
const M1 = "55555555-5555-4555-8555-555555555551";
const M2 = "55555555-5555-4555-8555-555555555552";
const M3 = "55555555-5555-4555-8555-555555555553";

const msg = (id: string, o: Record<string, unknown> = {}) => ({
  id, channel: "sms", direction: "outbound", counterpart_kind: "driver", counterpart_address: "+13125550100",
  driver_id: DRIVER, vehicle_id: null, case_id: null, subject: null, body: "Truck 765 has idled 20 minutes.",
  author_kind: "system", author_ref: null, occurred_at: "2026-12-03T10:05:00Z", ...o,
});

const filterOn = (q: RecordedQuery, col: string) => q.filters().some((f) => f.col === col);

function fake(o: { byCase?: unknown[]; byDriver?: unknown[]; byVehicle?: unknown[]; events?: unknown[] }) {
  return createSupabaseRecorder({
    tables: {
      communications: (q) => (filterOn(q, "case_id") ? (o.byCase ?? []) : filterOn(q, "driver_id") ? (o.byDriver ?? []) : (o.byVehicle ?? [])),
      communication_events: o.events ?? [],
    },
  });
}
const scope = { caseId: CASE, driverIds: [DRIVER], vehicleIds: [TRUCK], since: "2026-12-03T10:00:00Z" };

describe("readCaseCommunications (ORC-C3, D-ORC17)", () => {
  it("merges the case's tagged messages with its driver's and unit's since the problem began, newest first, once each", async () => {
    const rec = fake({
      byCase: [msg(M1, { case_id: CASE, channel: "driver_app", occurred_at: "2026-12-03T10:30:00Z" })],
      byDriver: [msg(M2), msg(M1, { case_id: CASE, channel: "driver_app", occurred_at: "2026-12-03T10:30:00Z" })],
      byVehicle: [msg(M3, { driver_id: null, counterpart_kind: "address", vehicle_id: TRUCK, occurred_at: "2026-12-03T11:00:00Z" })],
    });
    const got = await readCaseCommunications(rec.client, ORG, scope);
    expect(got.map((c) => [c.id, c.tagged])).toEqual([[M3, false], [M1, true], [M2, false]]);
  });

  it("every read is the org's, and the untagged ones start at the case's first signal", async () => {
    const rec = fake({ byDriver: [msg(M2)] });
    await readCaseCommunications(rec.client, ORG, scope);
    expectOrgScoped(rec, ORG);
    const untagged = rec.forTable("communications").filter((q) => !filterOn(q, "case_id"));
    expect(untagged).toHaveLength(2);
    for (const q of untagged) expect(q.ops.some((op) => op.method === "gte" && op.args[0] === "occurred_at" && op.args[1] === "2026-12-03T10:00:00.000Z")).toBe(true);
    expect(rec.forTable("communication_events")[0]!.filters()).toContainEqual({ col: "communication_id", val: [M2] });
  });

  it("derives each message's status from its events with communicationStatus — read beats a late failed receipt", async () => {
    const rec = fake({
      byDriver: [msg(M1), msg(M2)],
      events: [
        { communication_id: M1, kind: "sent", occurred_at: "2026-12-03T10:05:00Z" },
        { communication_id: M1, kind: "read", occurred_at: "2026-12-03T10:09:00Z" },
        { communication_id: M1, kind: "failed", occurred_at: "2026-12-03T10:12:00Z" },
        { communication_id: M2, kind: "queued", occurred_at: "2026-12-03T10:05:00Z" },
        { communication_id: M2, kind: "failed", occurred_at: "2026-12-03T10:06:00Z" },
      ],
    });
    const got = await readCaseCommunications(rec.client, ORG, scope);
    expect(got.find((c) => c.id === M1)).toMatchObject({ status: "read", statusAt: "2026-12-03T10:09:00.000Z" });
    expect(got.find((c) => c.id === M2)).toMatchObject({ status: "failed", statusAt: "2026-12-03T10:06:00.000Z" });
  });

  it("a message with no events reads unknown; a long body is cut for the desk", async () => {
    const long = "x".repeat(CASE_COMMUNICATION_EXCERPT + 50);
    const rec = fake({ byDriver: [msg(M1, { body: long, channel: "email" })] });
    const [c] = await readCaseCommunications(rec.client, ORG, scope);
    expect(c).toMatchObject({ status: "unknown", statusAt: null });
    expect(c!.excerpt).toHaveLength(CASE_COMMUNICATION_EXCERPT);
    expect(c!.excerpt.endsWith("…")).toBe(true);
  });

  it("a case with no driver or unit reads its tagged messages only, and asks for no events when there are none", async () => {
    const rec = fake({});
    expect(await readCaseCommunications(rec.client, ORG, { ...scope, driverIds: [], vehicleIds: [] })).toEqual([]);
    expect(rec.forTable("communications")).toHaveLength(1);
    expect(rec.forTable("communication_events")).toHaveLength(0);
  });

  it("a failed read throws: an empty list would tell the desk nobody was messaged", async () => {
    const rec = createSupabaseRecorder({ tables: { communications: { error: { message: "boom" } } } });
    await expect(readCaseCommunications(rec.client, ORG, scope)).rejects.toThrow("boom");
  });
});
