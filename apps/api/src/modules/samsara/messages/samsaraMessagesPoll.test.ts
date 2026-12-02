import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { testEnv } from "../../../testing/testEnv.js";
import { pollSamsaraMessages } from "./samsaraMessagesPoll.js";

const ORG = "11111111-1111-4111-8111-111111111111";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const OURS = "33333333-3333-4333-8333-333333333333";
const NOW = new Date("2026-12-02T18:00:00.000Z");
const T = NOW.getTime();
const env = testEnv();
const TEXT = "Truck 765 idling 20 min — please shut down if parked.";

/** Samsara's GET /v1/fleet/messages, in the shape measured on production 2026-12-02. */
const listed = (o: Record<string, unknown> = {}) => ({
  driverId: 55037182, text: TEXT, sentAtMs: T - 5 * 60_000, sender: { type: "dispatch", name: "Silvicom 360" }, isRead: false, ...o,
});
const ourRow = (o: Record<string, unknown> = {}) => ({
  id: OURS, driver_id: DRIVER, direction: "outbound", body: TEXT, occurred_at: new Date(T - 5 * 60_000 - 2_000).toISOString(),
  dedup_key: "run:44444444-4444-4444-8444-444444444444:notify:1", provider: "samsara", ...o,
});

function world(o: { rows?: unknown[]; events?: unknown[]; items?: unknown[] }) {
  const rec = createSupabaseRecorder({
    tables: {
      communications: o.rows ?? [],
      communication_events: o.events ?? [],
      drivers: [{ id: DRIVER, samsara_driver_id: "55037182" }],
    },
    rpc: (fn) => (fn === "record_communication" || fn === "record_communication_event" ? randomUUID() : null),
  });
  const fetcher = async () => ({ data: o.items ?? [] });
  return { rec, run: () => pollSamsaraMessages(rec.client, env, ORG, { now: NOW, fetcher }) };
}
const events = (rec: ReturnType<typeof world>["rec"]) =>
  rec.rpcs().filter((c) => c.fn === "record_communication_event").map((c) => c.args as Record<string, unknown>);
const messages = (rec: ReturnType<typeof world>["rec"]) =>
  rec.rpcs().filter((c) => c.fn === "record_communication").map((c) => c.args as Record<string, unknown>);

describe("pollSamsaraMessages (D-ORC15)", () => {
  it("matches our send to the listed message and records delivered, and read when isRead", async () => {
    const w = world({ rows: [ourRow()], events: [{ communication_id: OURS, event_key: "samsara:post" }], items: [listed({ isRead: true })] });
    const r = await w.run();
    expect(r).toMatchObject({ matched: 1, read: 1, dashboard: 0 });
    expect(events(w.rec).map((e) => e.p_event_key)).toEqual(["samsara:matched", "samsara:read"]);
    expect(messages(w.rec)).toHaveLength(0); // our own send is never recorded a second time
    expectOrgScoped(w.rec, ORG);
  });

  it("a send not listed after ten minutes is reported unverified and nothing is sent or written", async () => {
    const w = world({ rows: [ourRow({ occurred_at: new Date(T - 11 * 60_000).toISOString() })], events: [{ communication_id: OURS, event_key: "samsara:post" }], items: [] });
    const r = await w.run();
    expect(r.unverified).toEqual([OURS]);
    expect(w.rec.rpcs()).toHaveLength(0);
  });

  it("steady state writes nothing: an already matched and read message is skipped before any RPC", async () => {
    const w = world({
      rows: [ourRow()],
      events: ["samsara:post", "samsara:matched", "samsara:read"].map((k) => ({ communication_id: OURS, event_key: k })),
      items: [listed({ isRead: true })],
    });
    await w.run();
    expect(w.rec.rpcs()).toHaveLength(0);
  });

  it("a send matched earlier records read once its listed twin turns read", async () => {
    const w = world({
      rows: [ourRow()],
      events: ["samsara:post", "samsara:matched"].map((k) => ({ communication_id: OURS, event_key: k })),
      items: [listed({ isRead: true })],
    });
    const r = await w.run();
    expect(r.read).toBe(1);
    expect(events(w.rec).map((e) => e.p_event_key)).toEqual(["samsara:read"]);
    expect(messages(w.rec)).toHaveLength(0);
  });

  it("a driver's message becomes an inbound reply to the latest message before it, and marks that message replied", async () => {
    const w = world({
      rows: [ourRow()],
      events: ["samsara:post", "samsara:matched"].map((k) => ({ communication_id: OURS, event_key: k })),
      items: [listed(), listed({ sender: { type: "driver", name: "Ann Driver" }, text: "at shipper, waiting on dock 4", sentAtMs: T - 60_000, isRead: true })],
    });
    const r = await w.run();
    expect(r.inbound).toBe(1);
    const [inbound] = messages(w.rec);
    expect(inbound).toMatchObject({ p_direction: "inbound", p_first_event: "replied", p_in_reply_to: OURS, p_author_kind: "counterpart", p_body: "at shipper, waiting on dock 4" });
    expect(events(w.rec).at(-1)).toMatchObject({ p_communication: OURS, p_kind: "replied" });
  });

  it("a message typed in the Samsara dashboard is recorded as outbound by that user", async () => {
    const w = world({ items: [listed({ text: "Call the shop", sentAtMs: T - 3 * 3_600_000, isRead: true })] });
    const r = await w.run();
    expect(r).toMatchObject({ dashboard: 1, read: 1 });
    expect(messages(w.rec)[0]).toMatchObject({ p_direction: "outbound", p_author_kind: "user", p_author_ref: "samsara_dashboard:Silvicom 360", p_driver_id: DRIVER });
  });

  it("a dispatch message near one of our unmatched sends is not recorded as a dashboard message", async () => {
    const w = world({ rows: [ourRow()], events: [{ communication_id: OURS, event_key: "samsara:post" }], items: [listed({ text: "slightly different words" })] });
    const r = await w.run();
    expect(r.dashboard).toBe(0);
    expect(messages(w.rec)).toHaveLength(0);
  });

  it("a message for a driver not on this carrier's roster is counted and skipped", async () => {
    const w = world({ items: [listed({ driverId: 999 })] });
    expect((await w.run()).unknownDrivers).toBe(1);
    expect(w.rec.rpcs()).toHaveLength(0);
  });
});
