import { beforeEach, describe, expect, it, vi } from "vitest";
import { DRIVER_TEXT_CONSENT } from "@silvicom/shared";
import { driverLineTexter as makeTexter, handleDriverLineInboundSms } from "./driverLine.js";
import { loadEnv } from "../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";

/**
 * The driver-operations texting line (D-TR19, 0666): a number is texted only after the office records
 * that it agreed, the person's STOP outranks the office's word, and the line never borrows another's.
 */
const sms = vi.hoisted(() => ({ send: vi.fn(), configured: true }));
vi.mock("../../lib/sms.js", async (orig) => ({ ...(await orig<object>()), sendSms: sms.send, smsConfigured: (_env: unknown, line?: string) => line === "drivers" && sms.configured }));
const driverLineTexter = makeTexter(async () => ["America/Chicago"]);

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER_ORG = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
const DANA = "90000000-0000-4000-8000-0000000000a0";
const PHONE = "+17085550100";
/** 15:00 UTC = 9 am Central: inside the carrier's 9-to-8. */
const DAY = new Date("2026-11-30T15:00:00.000Z");
/** 03:00 UTC = 9 pm Central the evening before: outside it. */
const NIGHT = new Date("2026-11-30T03:00:00.000Z");
const env = loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv);

let rec: SupabaseRecorder;
const row = (o: Record<string, unknown> = {}) => ({ id: "d0000000-0000-4000-8000-000000000001", org_id: ORG, phone: PHONE, stopped_at: null, ...o });
/** DANA's standing texts grant for PHONE (0713), as the verbal button writes it — the send gate's second record. */
const GRANT = { org_id: ORG, driver_id: DANA, phone: PHONE, channel: "texts", state: "granted", method: "verbal", recorded_at: "2026-11-29T00:00:00Z" };
function seed(rows: Record<string, unknown>[] = [], o: { consents?: Record<string, unknown>[]; drivers?: unknown } = {}): void {
  const read = postgrestFixture(rows);
  // The fixture answers reads; an insert answers with the new row's id, as PostgREST's `.select("id")` would.
  const table = (q: RecordedQuery) => (q.write?.method === "insert" ? [{ id: "d0000000-0000-4000-8000-0000000000ff" }] : read(q));
  rec = createSupabaseRecorder({
    tables: { driver_text_numbers: table, audit_logs: [], driver_contact_consents: o.consents ?? [GRANT], ...(o.drivers ? { drivers: o.drivers } : {}) },
  });
}
const writes = (method: string): RecordedQuery[] => rec.forTable("driver_text_numbers").filter((q) => q.write?.method === method);

beforeEach(() => {
  sms.send.mockReset();
  sms.send.mockResolvedValue({ ok: true, provider: "telnyx", messageId: "m-1" });
  sms.configured = true;
});

describe("the office's word that a number agreed", () => {
  it("records who said so, when, and the exact words, once", async () => {
    seed();
    expect(await driverLineTexter.agree(rec.client, ORG, PHONE, DANA, DAY)).toBe("agreed");
    expect(writes("insert")[0]!.write!.payload).toMatchObject({ org_id: ORG, phone: PHONE, agreed_by: DANA, agreed_at: DAY.toISOString(), consent_text: DRIVER_TEXT_CONSENT.text });
    expectOrgScoped(rec, ORG, { exempt: ["audit_logs"] });
  });

  it("does not lift the person's own STOP: the office ticking again leaves the number stopped", async () => {
    seed([row({ stopped_at: "2026-11-29T10:00:00Z" })]);
    expect(await driverLineTexter.agree(rec.client, ORG, PHONE, DANA, DAY)).toBe("stopped");
    expect(writes("insert")).toEqual([]);
    expect(writes("update")).toEqual([]);
  });
});

describe("texting on the driver-operations line", () => {
  it("texts an agreed number from the driver line, in the carrier's day", async () => {
    seed([row()]);
    expect(await driverLineTexter.send(rec.client, env, ORG, PHONE, "Silvicom Inc: your safety videos are ready.", DAY)).toMatchObject({ ok: true, detail: null, reason: null });
    expect(sms.send.mock.calls[0]![1]).toMatchObject({ to: PHONE, line: "drivers" });
  });

  it("texts nobody who did not agree, who said STOP, at night, or when the line is not set up", async () => {
    const cases: Array<[Record<string, unknown>[], Date, boolean, RegExp]> = [
      [[], DAY, true, /not agreed/],
      [[row({ stopped_at: "2026-11-29T10:00:00Z" })], DAY, true, /STOP/],
      [[row()], NIGHT, true, /9 am and 8 pm/],
      [[row()], DAY, false, /not set up/],
    ];
    for (const [rows, at, on, why] of cases) {
      seed(rows);
      sms.configured = on;
      const out = await driverLineTexter.send(rec.client, env, ORG, PHONE, "x", at);
      expect(out.ok).toBe(false);
      expect(out.detail).toMatch(why);
    }
    expect(sms.send).not.toHaveBeenCalled();
  });

  it("reads only the caller's carrier", async () => {
    seed([row({ org_id: OTHER_ORG })]);
    await driverLineTexter.state(rec.client, ORG, PHONE);
    expectOrgScoped(rec, ORG);
  });
});

describe("quiet hours at the truck's location (D-ORC74)", () => {
  it("asks where the driver is, and an unknown place is the all-US window: 9 am Central is too early there", async () => {
    seed([row()]);
    const asked: Array<string | null> = [];
    const unknownPlace = makeTexter(async (_a, _o, driverId) => { asked.push(driverId); return []; });
    const out = await unknownPlace.send(rec.client, env, ORG, PHONE, "x", DAY, { driverId: DANA });
    expect(out).toMatchObject({ ok: false, reason: "quiet_hours" });
    // 0769: the refusal says when the window opens for the same zones — 1 pm Central for an unknown place —
    // so a held training text waits for exactly the minute this line says yes.
    expect(out.opensAt).toBe("2026-11-30T19:00:00.000Z");
    expect(asked).toEqual([DANA]);
    expect(sms.send).not.toHaveBeenCalled();
  });

  it("texts at 9 am where the truck is in Central time", async () => {
    seed([row()]);
    const inChicago = makeTexter(async () => ["America/Chicago"]);
    expect(await inChicago.send(rec.client, env, ORG, PHONE, "x", DAY, { driverId: DANA })).toMatchObject({ ok: true });
  });
});

describe("the driver's own consent record, beside the number's row (audit 2026-12-04 SHOULD-FIX)", () => {
  it("a roster driver's number is texted only while their consent holds texts for it; a revocation to the office holds it", async () => {
    const revoked = { ...GRANT, state: "revoked", method: "office", recorded_at: "2026-11-30T00:00:00Z" };
    seed([row()], { consents: [GRANT, revoked] });
    expect(await driverLineTexter.send(rec.client, env, ORG, PHONE, "x", DAY, { driverId: DANA })).toMatchObject({ ok: false, reason: "not_agreed" });
    expect(sms.send).not.toHaveBeenCalled();
    expectOrgScoped(rec, ORG);
  });

  it("finds the driver by the number when the caller does not say, and refuses rather than guess when it cannot read", async () => {
    seed([row()], { consents: [], drivers: [{ id: DANA, phone: "(708) 555-0100" }] });
    expect(await driverLineTexter.send(rec.client, env, ORG, PHONE, "x", DAY)).toMatchObject({ ok: false, reason: "not_agreed" });
    seed([row()], { drivers: { error: { message: "boom" } } });
    await expect(driverLineTexter.send(rec.client, env, ORG, PHONE, "x", DAY)).rejects.toThrow(/drivers: boom/);
    expect(sms.send).not.toHaveBeenCalled();
  });
});

describe("replies to the driver-operations number", () => {
  it("STOP stops every carrier's row for the number, and START lifts it", async () => {
    seed([row(), row({ id: "d0000000-0000-4000-8000-000000000002", org_id: OTHER_ORG })]);
    expect((await handleDriverLineInboundSms(rec.client, env, "+1 (708) 555-0100", "STOP", DAY)).stopped).toBe(2);
    expect(writes("update")[0]!.write!.payload).toMatchObject({ stopped_at: DAY.toISOString() });
    expect((await handleDriverLineInboundSms(rec.client, env, PHONE, "START", DAY)).resumed).toBe(2);
  });

  it("\"don't text me\" stops the number as STOP does, though it has no keyword (B4, D-ORC73)", async () => {
    seed([row()]);
    expect((await handleDriverLineInboundSms(rec.client, env, PHONE, "Please don't text me anymore", DAY)).stopped).toBe(1);
    expect(writes("update")[0]!.write!.payload).toMatchObject({ stopped_at: DAY.toISOString() });
  });

  it("answers HELP from the driver line, and ignores anything else", async () => {
    seed([row()]);
    expect((await handleDriverLineInboundSms(rec.client, env, PHONE, "HELP", DAY)).helped).toBe(true);
    expect(sms.send.mock.calls[0]![1]).toMatchObject({ to: PHONE, line: "drivers" });
    expect(String((sms.send.mock.calls[0]![1] as { body: string }).body)).toMatch(/Reply STOP to end\.$/);
    expect(await handleDriverLineInboundSms(rec.client, env, PHONE, "thanks!", DAY)).toEqual({ stopped: 0, resumed: 0, helped: false, stops: [], breakdowns: [] });
    expect(writes("update")).toEqual([]);
  });
});
