import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../testing/supabaseRecorder.js";
import { testEnv } from "../testing/testEnv.js";

/**
 * The idle-text detector's minute (IDLE-TEXTS-PLAN IT3, D-IT1–D-IT3, D-IT7). Samsara's two live reads are
 * the only fakes beside the database recorder: everything the tick decides runs for real, through the
 * shared gate.
 */
/** The driver line's provider and the live re-check (D-IT5): what On's send meets, faked at the edge. */
const sms = vi.hoisted(() => ({ configured: true, send: vi.fn(async () => ({ ok: true, detail: null as string | null })) }));
const liveNow = vi.hoisted(() => ({ value: null as null | Record<string, unknown> }));
vi.mock("../lib/sms.js", async (orig) => ({ ...(await orig<object>()), sendSms: sms.send, smsConfigured: (_env: unknown, line?: string) => line === "drivers" && sms.configured }));

vi.mock("../modules/samsara/index.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../modules/samsara/index.js")>()),
  readVehicleNow: vi.fn(async () => liveNow.value),
  readIdleLiveStats: vi.fn(async () => new Map([["s1", { ambient: { value: 12_800, time: new Date("2026-12-01T17:59:00Z").toISOString() }, auxInputs: [] }]])),
  readSamsaraAddresses: vi.fn(async () => []),
}));

const { runIdleTexts, __resetBlipMemory } = await import("./idleTexts.js");
const { sendIdleText } = await import("./idleTextsSend.js");
const { __resetYardCache } = await import("./idleTextsFacts.js");
const { __resetHandoverMemory } = await import("./idleTextsHandover.js");

const ORG = "org-1";
const NOW = new Date("2026-12-01T18:00:00Z"); // noon in Illinois, inside the texting window
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const ELGIN = { lat: 40, lng: -100 };
const env = testEnv();

const position = (vehicle: string, over: Record<string, unknown> = {}) => ({
  vehicle_id: vehicle, ...ELGIN, heading_degrees: 0, speed_mph: 0, is_ecu_speed: true, formatted_location: "1 Example Rd, Testville, IL",
  sampled_at: ago(0.2), received_at: ago(0.2), engine_state: "Idle", engine_state_at: ago(25), ...over,
});

const HOS_D1 = { samsara_driver_id: "d1", samsara_vehicle_id: "s1", duty_status: "onDuty", fetched_at: ago(3) };

/**
 * The idling worker's switches (D-ORC45). Absent, the engine's tables are empty: the platform switch reads as
 * disabled (fail closed, 0700), the org's idling row as the default `watch`, and the worker as never having acted.
 */
/** The drivers' standing texts grants (0713): the line's send gate reads them beside the number's row. */
const GRANTS = ["drv-1", "22222222-2222-4222-8222-222222222222"].map((driver_id) => (
  { org_id: ORG, driver_id, phone: "+15555550123", channel: "texts", state: "granted", method: "verbal", recorded_at: "2026-12-01T00:00:00Z" }
));

/** `idlingFromRead2`: the idling row's mode from the second settings read on — the worker switched up mid-minute. */
interface OpsWorld { idling?: string; idlingFromRead2?: string; globalDisabled?: boolean; acted?: number; settingsFail?: boolean }

const settingsRow = (mode: string) => ({ playbook_key: "idling", mode, pilot_vehicle_ids: [], holdout_vehicle_ids: [], pilot_all: true, limits: null });

function recorder(over: { v1?: Record<string, unknown>; mode?: string; openEpisodes?: unknown[]; numbers?: unknown[]; optOuts?: unknown[]; hos?: unknown; episodes?: (q: RecordedQuery) => unknown; ops?: OpsWorld } = {}) {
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
      drivers: [{ id: "drv-1", phone: "(555) 555-0123", samsara_driver_id: "d1" }],
      driver_text_numbers: over.numbers ?? [],
      driver_contact_consents: GRANTS,
      driver_message_optouts: (over.optOuts ?? []) as never,
      samsara_warnings: [],
      organizations: [{ name: "Silvicom", dot_number: null, address_line1: null, city: null, state: null, postal_code: null }],
      ...(over.ops
        ? {
            ops_global_switch: [{ disabled: over.ops.globalDisabled ?? false }],
            ops_playbook_settings: over.ops.settingsFail
              ? { error: { message: "boom" } }
              : over.ops.idlingFromRead2
                ? (() => {
                    let reads = 0;
                    return () => [settingsRow((reads += 1) === 1 ? (over.ops!.idling ?? "watch") : over.ops!.idlingFromRead2!)];
                  })()
                : over.ops.idling ? [settingsRow(over.ops.idling)] : [],
            ops_playbook_steps: { data: [], count: over.ops.acted ?? 0 },
          }
        : {}),
    },
  });
}

describe("idle texts — the minute tick (Watch)", () => {
  beforeEach(() => {
    __resetYardCache();
    __resetBlipMemory();
    __resetHandoverMemory();
    sms.send.mockClear();
    sms.send.mockResolvedValue({ ok: true, detail: null });
    sms.configured = true;
    liveNow.value = { engineState: "Idle", lat: ELGIN.lat, lng: ELGIN.lng, speedMph: 0, at: ago(0.1) };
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
    // ops_global_switch: the idling detector (ORC-P1) reads the platform kill switch, which has no org (0700).
    expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });
  });

  it("keeps the phone on the record when the number really agreed, and holds a driver who replied STOP", async () => {
    const agreed = recorder({ numbers: [{ id: "n1", stopped_at: null }] });
    await runIdleTexts(agreed.client, env, ORG, NOW);
    expect(agreed.writtenRows("idle_texts")[0]).toMatchObject({ phone: "+15555550123" });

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

  it("Watch never reaches the provider", async () => {
    await runIdleTexts(recorder().client, env, ORG, NOW);
    expect(sms.send).not.toHaveBeenCalled();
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
    // ops_global_switch: the idling detector (ORC-P1) reads the platform kill switch, which has no org (0700).
    expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });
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

describe("idle texts — On sends (IT5, D-IT5, D-IT7)", () => {
  beforeEach(() => {
    __resetYardCache();
    __resetBlipMemory();
    __resetHandoverMemory();
    sms.send.mockClear();
    sms.send.mockResolvedValue({ ok: true, detail: null });
    sms.configured = true;
    liveNow.value = { engineState: "Idle", lat: ELGIN.lat, lng: ELGIN.lng, speedMph: 0, at: ago(0.1) };
  });
  const AGREED = [{ id: "n1", stopped_at: null }];

  it("texts an agreed driver after the live re-check, and records it sent with the number", async () => {
    const rec = recorder({ mode: "on", numbers: AGREED });
    const r = await runIdleTexts(rec.client, env, ORG, NOW);
    expect(r).toMatchObject({ texted: 1, wouldText: 0, failed: 0 });
    expect(sms.send).toHaveBeenCalledTimes(1);
    expect((sms.send.mock.calls[0] as unknown[])[1]).toMatchObject({ to: "+15555550123", line: "drivers" });
    expect(rec.writtenRows("idle_texts")[0]).toMatchObject({ mode: "sent", kind: "first", phone: "+15555550123", error: null });
    expect(rec.writtenRows("idle_episodes").find((row) => row.decision)).toMatchObject({ decision: "texted", hold_reason: null });
    // ops_global_switch: the idling detector (ORC-P1) reads the platform kill switch, which has no org (0700).
    expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });
  });

  it("an idling send to an opted-out driver is held", async () => {
    // D-ORC37: the driver's STOP to an earlier idle text recorded an `idling` opt-out; the number itself agreed
    // again since (or the opt-out came from the app). The gate holds `stopped`, and the send's own check holds
    // a text decided in the minute before the opt-out landed.
    const IDLING_OUT = [{ driver_id: "drv-1", category: "idling", state: "opted_out", source: "sms_stop", recorded_at: ago(60) }];
    const rec = recorder({ mode: "on", numbers: AGREED, optOuts: IDLING_OUT });
    expect(await runIdleTexts(rec.client, env, ORG, NOW)).toMatchObject({ texted: 0, failed: 0 });
    expect(sms.send).not.toHaveBeenCalled();
    expect(rec.writtenRows("idle_texts")).toEqual([]);
    expect(rec.writtenRows("idle_episodes").find((row) => row.decision)).toMatchObject({ decision: "held", hold_reason: "stopped" });

    const direct = recorder({ mode: "on", numbers: AGREED, optOuts: IDLING_OUT });
    const t = { episodeId: "ep-new", startedAt: ELGIN, samsaraVehicleId: "s1", driverId: "drv-1", phone: "+15555550123", kind: "first" as const, body: "x", zones: ["America/Chicago"] };
    expect(await sendIdleText(direct.client, env, ORG, t, NOW)).toEqual({ kind: "held", hold: "stopped" });
    expect(sms.send).not.toHaveBeenCalled();
    expectOrgScoped(direct, ORG);

    // Another category's opt-out does not touch idle texts.
    const other = recorder({ mode: "on", numbers: AGREED, optOuts: [{ ...IDLING_OUT[0], category: "safety" }] });
    expect(await runIdleTexts(other.client, env, ORG, NOW)).toMatchObject({ texted: 1 });
  });

  it("writes the text's ledger row with the driver and the categorised key a STOP reads back (D-ORC37)", async () => {
    // The ledger validates ids, so this one runs the send alone with real-shaped ones.
    const org = "11111111-1111-4111-8111-111111111111";
    const driverId = "22222222-2222-4222-8222-222222222222";
    const rec = createSupabaseRecorder({
      tables: { driver_text_numbers: AGREED, driver_contact_consents: GRANTS, driver_message_optouts: [], organizations: [{ timezone: "America/Chicago" }] },
      rpc: { record_communication: "comm-1" },
    });
    const t = { episodeId: "ep-new", startedAt: ELGIN, samsaraVehicleId: "s1", driverId, phone: "+15555550123", kind: "second" as const, body: "x", zones: ["America/Chicago"] };
    await sendIdleText(rec.client, env, org, t, NOW);
    expect(sms.send).toHaveBeenCalledTimes(1);
    const ledger = rec.rpcs().find((c) => c.fn === "record_communication");
    expect(ledger?.args).toMatchObject({ p_template_key: "idling.text.second", p_driver_id: driverId });
  });

  it("the line holds the text on the gate's own zones, not on a second answer (D-ORC74)", async () => {
    const org = "11111111-1111-4111-8111-111111111111";
    const rec = createSupabaseRecorder({ tables: { driver_text_numbers: AGREED, driver_contact_consents: GRANTS, driver_message_optouts: [] }, rpc: { record_communication: "comm-1" } });
    // Noon Central (18:00Z) is 8 am in Hawaii: a stop the gate placed nowhere (`[]`) is held by the line too.
    const t = { episodeId: "ep-new", startedAt: ELGIN, samsaraVehicleId: "s1", driverId: "22222222-2222-4222-8222-222222222222", phone: "+15555550123", kind: "first" as const, body: "x", zones: [] };
    expect(await sendIdleText(rec.client, env, org, t, NOW)).toMatchObject({ kind: "failed" });
    expect(sms.send).not.toHaveBeenCalled();
  });

  it("judges the real consent: a number that never agreed is held, and nothing is sent", async () => {
    const rec = recorder({ mode: "on" });
    await runIdleTexts(rec.client, env, ORG, NOW);
    expect(sms.send).not.toHaveBeenCalled();
    expect(rec.writtenRows("idle_texts")).toEqual([]);
    expect(rec.writtenRows("idle_episodes").find((row) => row.decision)).toMatchObject({ decision: "held", hold_reason: "no_consent" });
  });

  it("does not text a driver who turned the engine off since the decision, or when Samsara cannot say", async () => {
    liveNow.value = { engineState: "Off", lat: ELGIN.lat, lng: ELGIN.lng, speedMph: 0, at: ago(0.1) };
    const off = recorder({ mode: "on", numbers: AGREED });
    expect(await runIdleTexts(off.client, env, ORG, NOW)).toMatchObject({ texted: 0, stoppedBeforeText: 1 });
    expect(off.writtenRows("idle_episodes").find((row) => row.decision)).toMatchObject({ decision: "held", hold_reason: "stopped_before_text" });

    liveNow.value = null;
    const unknown = recorder({ mode: "on", numbers: AGREED });
    await runIdleTexts(unknown.client, env, ORG, NOW);
    expect(unknown.writtenRows("idle_episodes").find((row) => row.decision)).toMatchObject({ hold_reason: "stopped_before_text" });
    expect(sms.send).not.toHaveBeenCalled();
  });

  it("records a text the line refused as failed, and never calls the stop Texted for it", async () => {
    sms.send.mockResolvedValue({ ok: false, detail: "carrier blocked" });
    const rec = recorder({ mode: "on", numbers: AGREED });
    expect(await runIdleTexts(rec.client, env, ORG, NOW)).toMatchObject({ texted: 0, failed: 1 });
    expect(rec.writtenRows("idle_texts")[0]).toMatchObject({ mode: "failed", kind: "first" });
    expect(String(rec.writtenRows("idle_texts")[0]!.error)).toContain("carrier blocked");
    expect(rec.writtenRows("idle_episodes").find((row) => row.decision)).toMatchObject({ decision: "held", hold_reason: "send_failed" });
  });

  it("records a failure, never a text, when On was hand-set without the driver number set up", async () => {
    sms.configured = false;
    const rec = recorder({ mode: "on", numbers: AGREED });
    await runIdleTexts(rec.client, env, ORG, NOW);
    expect(sms.send).not.toHaveBeenCalled();
    expect(rec.writtenRows("idle_texts")[0]).toMatchObject({ mode: "failed" });
  });
});

describe("idle texts — the handover to the idling worker (D-ORC45, built in ORC-I1)", () => {
  beforeEach(() => {
    __resetYardCache();
    __resetBlipMemory();
    __resetHandoverMemory();
    sms.send.mockClear();
    sms.send.mockResolvedValue({ ok: true, detail: null });
    sms.configured = true;
    liveNow.value = { engineState: "Idle", lat: ELGIN.lat, lng: ELGIN.lng, speedMph: 0, at: ago(0.1) };
  });
  const AGREED = [{ id: "n1", stopped_at: null }];
  const decisionRow = (rec: ReturnType<typeof recorder>) => rec.writtenRows("idle_episodes").find((row) => row.decision);

  it("idling on: IDLE-TEXTS in On sends nothing and records no text; the stop reads handed_to_playbook", async () => {
    const rec = recorder({ mode: "on", numbers: AGREED, ops: { idling: "act" } });
    const r = await runIdleTexts(rec.client, env, ORG, NOW);
    expect(r).toMatchObject({ handedOver: true, texted: 0, wouldText: 0, failed: 0, checked: 1 });
    expect(sms.send).not.toHaveBeenCalled();
    expect(rec.writtenRows("idle_texts")).toEqual([]);
    expect(decisionRow(rec)).toMatchObject({ decision: "held", hold_reason: "handed_to_playbook" });
    expectOrgScoped(rec, ORG, { exempt: ["ops_global_switch"] });
  });

  it("idling on: IDLE-TEXTS in Watch records no would-text either, so the tab never shows two senders", async () => {
    const rec = recorder({ ops: { idling: "act" } });
    expect(await runIdleTexts(rec.client, env, ORG, NOW)).toMatchObject({ handedOver: true, wouldText: 0 });
    expect(rec.writtenRows("idle_texts")).toEqual([]);
  });

  it("is one-way: once the worker has acted, a demotion to watch and the kill switch never hand sending back", async () => {
    const rec = recorder({ mode: "on", numbers: AGREED, ops: { idling: "watch", globalDisabled: true, acted: 1 } });
    expect(await runIdleTexts(rec.client, env, ORG, NOW)).toMatchObject({ handedOver: true, texted: 0 });
    expect(sms.send).not.toHaveBeenCalled();
    const count = rec.forTable("ops_playbook_steps")[0]!;
    expect(count.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }, { col: "kind", val: "act" }]));
  });

  it("remembers the handover in the process: switched back to watch a minute later, it still sends nothing", async () => {
    await runIdleTexts(recorder({ mode: "on", numbers: AGREED, ops: { idling: "act" } }).client, env, ORG, NOW);
    const later = recorder({ mode: "on", numbers: AGREED, ops: { idling: "watch", acted: 0 } });
    expect(await runIdleTexts(later.client, env, ORG, new Date(NOW.getTime() + 60_000))).toMatchObject({ handedOver: true, texted: 0 });
    expect(sms.send).not.toHaveBeenCalled();
  });

  it("before any hand-over, the worker in watch leaves IDLE-TEXTS sending as before", async () => {
    const rec = recorder({ mode: "on", numbers: AGREED, ops: { idling: "watch", acted: 0 } });
    expect(await runIdleTexts(rec.client, env, ORG, NOW)).toMatchObject({ handedOver: false, texted: 1 });
  });

  it("re-reads the handover before a real send: the worker switched up after the minute's read is not doubled", async () => {
    const rec = recorder({ mode: "on", numbers: AGREED, ops: { idling: "watch", idlingFromRead2: "act", acted: 0 } });
    expect(await runIdleTexts(rec.client, env, ORG, NOW)).toMatchObject({ handedOver: false, texted: 0 });
    expect(sms.send).not.toHaveBeenCalled();
    expect(rec.writtenRows("idle_texts")).toEqual([]);
    expect(decisionRow(rec)).toMatchObject({ decision: "held", hold_reason: "handed_to_playbook" });
  });

  it("fails closed: a switch it cannot read sends nothing", async () => {
    const rec = recorder({ mode: "on", numbers: AGREED, ops: { settingsFail: true } });
    expect(await runIdleTexts(rec.client, env, ORG, NOW)).toMatchObject({ handedOver: true, texted: 0 });
    expect(sms.send).not.toHaveBeenCalled();
  });

  it("IDLE-TEXTS switched off under a working worker keeps the stops stepping (its signal) and judges nothing", async () => {
    const rec = recorder({ mode: "off", ops: { idling: "act" } });
    expect(await runIdleTexts(rec.client, env, ORG, NOW)).toMatchObject({ mode: "off", opened: 1, checked: 0, wouldText: 0 });
    expect(rec.writtenRows("idle_episodes").filter((row) => row.vehicle_id === "v1")).toHaveLength(1);
    expect(rec.writtenRows("idle_texts")).toEqual([]);
    expect(sms.send).not.toHaveBeenCalled();
  });

  it("both switched off: nothing at all, as before", async () => {
    const rec = recorder({ mode: "off", ops: { idling: "off" } });
    expect(await runIdleTexts(rec.client, env, ORG, NOW)).toMatchObject({ opened: 0, checked: 0 });
    expect(rec.forTable("vehicle_positions")).toEqual([]);
  });
});
