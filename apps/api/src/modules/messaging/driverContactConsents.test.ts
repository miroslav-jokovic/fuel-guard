import { describe, expect, it } from "vitest";
import { contactAllowed, contactConsentNow, type ContactConsentFact } from "@silvicom/shared";
import { answerLineStopOrStart, readDriverContactConsents } from "./driverContactConsents.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";

/**
 * A driver's consent to texts and automated calls (ORC-CN0, D-ORC72, 0713): the newest fact per channel
 * decides, texts never answer for calls, and the line's STOP/START move the texts grant beside the number's row.
 */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER_ORG = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e";
const DANA = "90000000-0000-4000-8000-0000000000a0";
const ED = "90000000-0000-4000-8000-0000000000b0";
const PHONE = "+17085550100";
const NEW_PHONE = "+17085550199";

const f = (o: Partial<ContactConsentFact>): ContactConsentFact =>
  ({ channel: "texts", state: "granted", method: "web_form", phone: PHONE, recordedAt: "2026-12-04T15:00:00Z", ...o });

describe("what a driver has agreed to now", () => {
  it("is nothing until asked, and a texts grant never answers for calls", () => {
    expect(contactConsentNow([])).toEqual({ texts: "none", calls: "none", textsPhone: null, callsPhone: null, textsMethod: null, callsMethod: null });
    const now = contactConsentNow([f({})]);
    expect(contactAllowed(now, "texts", PHONE)).toBe(true);
    expect(contactAllowed(now, "calls", PHONE)).toBe(false);
  });

  it("follows the newest fact per channel, and a revocation at the same instant wins", () => {
    const later = contactConsentNow([f({}), f({ state: "revoked", method: "sms_stop", recordedAt: "2026-12-05T15:00:00Z" })]);
    expect(later.texts).toBe("revoked");
    const tie = contactConsentNow([f({ state: "revoked", method: "reply" }), f({})]);
    expect(tie.texts).toBe("revoked");
    const restored = contactConsentNow([f({}), f({ state: "revoked", method: "sms_stop", recordedAt: "2026-12-05T15:00:00Z" }), f({ method: "sms_start", recordedAt: "2026-12-06T15:00:00Z" })]);
    expect(contactAllowed(restored, "texts", PHONE)).toBe(true);
  });

  it("answers only for the number the grant names", () => {
    expect(contactAllowed(contactConsentNow([f({})]), "texts", NEW_PHONE)).toBe(false);
  });
});

describe("reading consents", () => {
  it("reads only the caller's carrier, and answers for every asked driver", async () => {
    const rec = createSupabaseRecorder({ tables: { driver_contact_consents: postgrestFixture([
      { org_id: ORG, driver_id: DANA, phone: PHONE, channel: "calls", state: "granted", method: "web_form", recorded_at: "2026-12-04T15:00:00Z" },
    ]) } });
    const got = await readDriverContactConsents(rec.client, ORG, [DANA, ED]);
    expect(got.get(DANA)).toMatchObject({ texts: "none", calls: "granted", callsPhone: PHONE });
    expect(got.get(ED)).toMatchObject({ texts: "none", calls: "none" });
    expectOrgScoped(rec, ORG);
  });

  it("throws on a read error rather than guess", async () => {
    const rec = createSupabaseRecorder({ tables: { driver_contact_consents: () => { throw new Error("down"); } } });
    await expect(readDriverContactConsents(rec.client, ORG, [DANA])).rejects.toThrow();
  });
});

describe("the driver line's STOP and START, on the consent record", () => {
  const seed = (rows: Record<string, unknown>[]) => {
    const read = postgrestFixture(rows);
    const rec = createSupabaseRecorder({ tables: { driver_contact_consents: (q: RecordedQuery) => (q.write ? [] : read(q)) } });
    const inserts = () => rec.forTable("driver_contact_consents").filter((q) => q.write?.method === "insert").map((q) => q.write!.payload as Record<string, unknown>);
    return { rec, inserts };
  };
  const grant = (o: Record<string, unknown> = {}) =>
    ({ org_id: ORG, driver_id: DANA, phone: PHONE, channel: "texts", state: "granted", method: "web_form", recorded_at: "2026-12-04T15:00:00Z", ...o });

  it("a STOP revokes texts for every carrier's driver holding a grant at the number, in the driver's own words", async () => {
    const { rec, inserts } = seed([grant(), grant({ org_id: OTHER_ORG, driver_id: ED })]);
    expect(await answerLineStopOrStart(rec.client, PHONE, true, "Stop", "2026-12-05T15:00:00Z", "sms:in-1")).toBe(2);
    expect(inserts()).toEqual([
      expect.objectContaining({ org_id: ORG, driver_id: DANA, channel: "texts", state: "revoked", method: "sms_stop", words: "Stop", words_version: null, recorded_by: null, source_ref: "sms:in-1" }),
      expect.objectContaining({ org_id: OTHER_ORG, driver_id: ED, state: "revoked", method: "sms_stop" }),
    ]);
  });

  it("a STOP writes nothing where nothing was granted, and never touches calls", async () => {
    const { rec, inserts } = seed([grant({ state: "revoked", method: "office", recorded_at: "2026-12-05T00:00:00Z" })]);
    expect(await answerLineStopOrStart(rec.client, PHONE, true, "STOP", "2026-12-05T15:00:00Z", null)).toBe(0);
    expect(inserts()).toEqual([]);
    expect(rec.forTable("driver_contact_consents")[0]!.filters()).toContainEqual({ col: "channel", val: "texts" });
  });

  it("\"don't text me\" revokes as a reply, not a keyword; their own START restores it (B4)", async () => {
    const stopped = seed([grant()]);
    expect(await answerLineStopOrStart(stopped.rec.client, PHONE, true, "don't text me", "2026-12-05T15:00:00Z", null, "reply")).toBe(1);
    expect(stopped.inserts()).toEqual([expect.objectContaining({ state: "revoked", method: "reply", words: "don't text me" })]);
    const { rec, inserts } = seed([grant(), grant({ state: "revoked", method: "reply", recorded_at: "2026-12-05T15:00:00Z" })]);
    expect(await answerLineStopOrStart(rec.client, PHONE, false, "START", "2026-12-06T15:00:00Z", null)).toBe(1);
    expect(inserts()).toEqual([expect.objectContaining({ state: "granted", method: "sms_start" })]);
  });

  it("a START restores only what a STOP took: a revocation told to the office stays", async () => {
    const { rec, inserts } = seed([
      grant(), grant({ state: "revoked", method: "sms_stop", recorded_at: "2026-12-05T00:00:00Z" }),
      grant({ org_id: OTHER_ORG, driver_id: ED }), grant({ org_id: OTHER_ORG, driver_id: ED, state: "revoked", method: "office", recorded_at: "2026-12-05T00:00:00Z" }),
    ]);
    expect(await answerLineStopOrStart(rec.client, PHONE, false, "START", "2026-12-06T15:00:00Z", null)).toBe(1);
    expect(inserts()).toEqual([expect.objectContaining({ org_id: ORG, driver_id: DANA, state: "granted", method: "sms_start", words_version: "sms_start" })]);
  });
});
