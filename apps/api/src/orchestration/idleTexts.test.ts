import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../testing/supabaseRecorder.js";
import { testEnv } from "../testing/testEnv.js";

/**
 * The idle-text detector's minute (IDLE-TEXTS-PLAN IT3, D-IT1–D-IT3, D-IT7). Samsara's two live reads are
 * the only fakes beside the database recorder: everything the tick decides runs for real, through the
 * shared gate.
 */
vi.mock("../modules/samsara/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/samsara/index.js")>()),
  readIdleLiveStats: vi.fn(async () => new Map([["s1", { ambient: { value: 12_800, time: new Date("2026-12-01T17:59:00Z").toISOString() }, auxInputs: [] }]])),
  readSamsaraAddresses: vi.fn(async () => []),
}));

const { runIdleTexts, __resetBlipMemory } = await import("./idleTexts.js");
const { __resetYardCache } = await import("./idleTextsFacts.js");

const ORG = "org-1";
const NOW = new Date("2026-12-01T18:00:00Z"); // noon in Illinois, inside the texting window
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const ELGIN = { lat: 42.0372, lng: -88.2812 };
const env = testEnv();

const position = (vehicle: string, over: Record<string, unknown> = {}) => ({
  vehicle_id: vehicle, ...ELGIN, heading_degrees: 0, speed_mph: 0, is_ecu_speed: true, formatted_location: "Airport Rd, Elgin, IL, 60123",
  sampled_at: ago(0.2), received_at: ago(0.2), engine_state: "Idle", engine_state_at: ago(25), ...over,
});

const HOS_D1 = { samsara_driver_id: "d1", samsara_vehicle_id: "s1", duty_status: "onDuty", fetched_at: ago(3) };

function recorder(over: { v1?: Record<string, unknown>; mode?: string; openEpisodes?: unknown[]; numbers?: unknown[]; hos?: unknown; episodes?: (q: RecordedQuery) => unknown } = {}) {
  const newEpisode = { id: "ep-new", vehicle_id: "v1", idle_since: ago(25), started_lat: ELGIN.lat, started_lng: ELGIN.lng, samsara_incident_url: null };
  return createSupabaseRecorder({
    tables: {
      idle_text_settings: over.mode ? [{ mode: over.mode }] : [],
      vehicle_positions: [position("v1", over.v1), position("v2", { engine_state: "Off", engine_state_at: ago(2) })],
      idle_episodes: (over.episodes as never) ?? ((q: RecordedQuery) => (q.write?.method === "insert" ? [newEpisode] : q.write ? [] : (over.openEpisodes ?? []))),
      idle_texts: [],
      vehicles: [{ id: "v1", unit_number: "816", samsara_vehicle_id: "s1", has_apu: false }],
      loads: [],
      driver_hos_clocks: (over.hos ?? [HOS_D1]) as never,
      drivers: [{ id: "drv-1", phone: "(708) 555-0123", samsara_driver_id: "d1" }],
      driver_text_numbers: over.numbers ?? [],
      samsara_warnings: [],
      organizations: [{ name: "Silvicom", dot_number: null, address_line1: null, city: null, state: null, postal_code: null }],
    },
  });
}

describe("idle texts — the minute tick (Watch)", () => {
  beforeEach(() => {
    __resetYardCache();
    __resetBlipMemory();
  });

  it("opens the episode of a truck idling 25 minutes and records the text it would send, sending nothing", async () => {
    const rec = recorder();
    const r = await runIdleTexts(rec.client, env, ORG, NOW);
    expect(r).toMatchObject({ mode: "watch", opened: 1, wouldText: 1, checked: 1 });

    const [episode] = rec.writtenRows("idle_episodes").filter((row) => row.vehicle_id === "v1");
    expect(episode).toMatchObject({ org_id: ORG, idle_since: ago(25), state: "IL" });
    const [text] = rec.writtenRows("idle_texts");
    expect(text).toMatchObject({ org_id: ORG, episode_id: "ep-new", driver_id: "drv-1", kind: "first", mode: "watch" });
    expect(text!.body).toContain("truck 816 has been idling 25 min");
    // No consent is recorded for the number yet: Watch judges as if it had agreed, and keeps no phone.
    expect(text!.phone).toBeNull();
    const check = rec.writtenRows("idle_episodes").find((row) => row.decision);
    expect(check).toMatchObject({ decision: "would_text", hold_reason: null, driver_id: "drv-1", samsara_driver_id: "d1", idle_minutes: 25 });
    expectOrgScoped(rec, ORG);
  });

  it("keeps the phone on the record when the number really agreed, and holds a driver who replied STOP", async () => {
    const agreed = recorder({ numbers: [{ id: "n1", stopped_at: null }] });
    await runIdleTexts(agreed.client, env, ORG, NOW);
    expect(agreed.writtenRows("idle_texts")[0]).toMatchObject({ phone: "+17085550123" });

    const stopped = recorder({ numbers: [{ id: "n1", stopped_at: ago(600) }] });
    const r = await runIdleTexts(stopped.client, env, ORG, NOW);
    expect(r.wouldText).toBe(0);
    expect(stopped.writtenRows("idle_texts")).toEqual([]);
    expect(stopped.writtenRows("idle_episodes").find((row) => row.decision)).toMatchObject({ decision: "held", hold_reason: "stopped" });
  });

  it("ends the open episode of a truck whose engine is now off", async () => {
    const rec = recorder({ openEpisodes: [{ id: "ep-2", vehicle_id: "v2", idle_since: ago(40), started_lat: ELGIN.lat, started_lng: ELGIN.lng, samsara_incident_url: null }] });
    const r = await runIdleTexts(rec.client, env, ORG, NOW);
    expect(r.ended).toBe(1);
    const end = rec.forTable("idle_episodes").find((q) => q.write?.method === "update" && (q.write.payload as { end_reason?: string }).end_reason);
    expect(end?.write?.payload).toMatchObject({ end_reason: "engine_off", ended_at: NOW.toISOString() });
    expect(end?.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }, { col: "id", val: "ep-2" }]));
  });

  it("does nothing at all when the carrier switched idle texts off", async () => {
    const rec = recorder({ mode: "off" });
    expect(await runIdleTexts(rec.client, env, ORG, NOW)).toMatchObject({ mode: "off", opened: 0, checked: 0 });
    expect(rec.forTable("vehicle_positions")).toEqual([]);
    expect(rec.writes()).toEqual([]);
  });

  it("never sends in IT3: a hand-set 'on' still only records what Watch would", async () => {
    const rec = recorder({ mode: "on" });
    const r = await runIdleTexts(rec.client, env, ORG, NOW);
    expect(r.wouldText).toBe(1);
    expect(rec.writtenRows("idle_texts")[0]).toMatchObject({ mode: "watch" });
  });

  it("finds the truck's driver past the database's first 1,000 HOS rows (production holds 1,151)", async () => {
    // Page 1 is 1,000 other drivers, logged into no truck; the truck's driver is on page 2.
    const others = Array.from({ length: 1000 }, (_, i) => ({ samsara_driver_id: `x${i}`, samsara_vehicle_id: null, duty_status: "offDuty", fetched_at: ago(3) }));
    const hos = (q: RecordedQuery) => {
      const range = q.ops.find((o) => o.method === "range");
      return range && range.args[0] === 0 ? others : [HOS_D1];
    };
    const rec = recorder({ hos });
    const r = await runIdleTexts(rec.client, env, ORG, NOW);
    expect(r.wouldText).toBe(1);
    expect(rec.writtenRows("idle_episodes").find((row) => row.decision)).toMatchObject({ decision: "would_text", driver_id: "drv-1" });
  });

  it("resumes a stop ended by a gap in the data when the truck is back, idling from the same instant at the same place", async () => {
    const ended = { id: "ep-old", vehicle_id: "v1", idle_since: ago(25), started_lat: ELGIN.lat, started_lng: ELGIN.lng, samsara_incident_url: null };
    const rec = recorder({
      episodes: (q) => {
        if (q.write?.method === "insert") return { data: null, writeError: { code: "23505", message: "duplicate key" } };
        if (q.write) return q.write.method === "update" && (q.write.payload as { ended_at?: unknown }).ended_at === null ? [{ id: "ep-old" }] : [];
        return q.ops.some((o) => o.method === "not") ? [ended] : [];
      },
    });
    const r = await runIdleTexts(rec.client, env, ORG, NOW);
    expect(r).toMatchObject({ opened: 0, resumed: 1, checked: 1 });
    const reopen = rec.forTable("idle_episodes").find((q) => q.write?.method === "update" && (q.write.payload as { ended_at?: unknown }).ended_at === null);
    expect(reopen?.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }, { col: "id", val: "ep-old" }]));
    expectOrgScoped(rec, ORG);
  });

  it("keeps a stop open through a 3-minute engine blip, judging nothing meanwhile, and carries on from its first idle instant (Q-IT10)", async () => {
    const ep = { id: "ep-b", vehicle_id: "v1", idle_since: ago(40), started_lat: ELGIN.lat, started_lng: ELGIN.lng, samsara_incident_url: null, last_checked_at: ago(3) };
    const during = recorder({ openEpisodes: [ep], v1: { engine_state: "On", engine_state_at: ago(1.5) } });
    expect(await runIdleTexts(during.client, env, ORG, NOW)).toMatchObject({ ended: 0, checked: 0 });
    expect(during.writes()).toEqual([]);

    // A minute and a half later the engine idles again: 3 minutes of On by Samsara's instants.
    const later = new Date(NOW.getTime() + 90_000);
    const after = recorder({ openEpisodes: [ep], v1: { engine_state: "Idle", engine_state_at: new Date(NOW.getTime() + 30_000).toISOString(), sampled_at: later.toISOString() } });
    expect(await runIdleTexts(after.client, env, ORG, later)).toMatchObject({ ended: 0, opened: 0, checked: 1 });
    expect(after.writtenRows("idle_episodes").find((row) => row.decision)).toMatchObject({ idle_minutes: 41 });
  });

  it("does not count a minute on a stale sample as one that saw the truck idling", async () => {
    const ep = { id: "ep-s", vehicle_id: "v1", idle_since: ago(40), started_lat: ELGIN.lat, started_lng: ELGIN.lng, samsara_incident_url: null, last_checked_at: ago(6) };
    const rec = recorder({ openEpisodes: [ep], v1: { sampled_at: ago(5) } });
    await runIdleTexts(rec.client, env, ORG, NOW);
    const check = rec.writtenRows("idle_episodes").find((row) => row.decision);
    expect(check).toMatchObject({ hold_reason: "stale_position" });
    expect(check).not.toHaveProperty("last_checked_at");
  });
});
