import { describe, expect, it } from "vitest";
import { DRIVER_TEXT_CONSENT } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";
import { driverLineTexter } from "./driverLine.js";
import { trainingDriverLine, verbalWords } from "./driverVerbalConsent.js";

/**
 * Training's "they agreed to texts" (audit 2026-12-04 SHOULD-FIX): the tick writes the driver's texts grant — the
 * verbal button's words and version — before the line's agreement, once, and never over the driver's own STOP.
 */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DANA = "90000000-0000-4000-8000-0000000000a0";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const PHONE = "+17085550100";
const NOW = new Date("2026-12-04T18:00:00Z");
const SCRIPT = { carrier: "Silvicom Inc", siteHost: "360.example.test" };
const line = trainingDriverLine(driverLineTexter(async () => ["America/Chicago"]), async () => SCRIPT);
const GRANT = { org_id: ORG, driver_id: DRIVER, phone: PHONE, channel: "texts", state: "granted", method: "verbal", recorded_at: "2026-12-01T00:00:00Z" };

function world(o: { stopped?: boolean; consents?: Record<string, unknown>[]; drivers?: Record<string, unknown>[] } = {}) {
  const consents = postgrestFixture(o.consents ?? []);
  return createSupabaseRecorder({
    tables: {
      driver_text_numbers: (q: RecordedQuery) =>
        (q.write?.method === "insert" ? [{ id: "n-1" }] : o.stopped ? [{ id: "n-1", stopped_at: "2026-12-02T00:00:00Z" }] : []),
      driver_contact_consents: (q: RecordedQuery) => (q.write ? [] : consents(q)),
      drivers: postgrestFixture(o.drivers ?? []),
      audit_logs: [],
    },
  });
}
const inserts = (rec: ReturnType<typeof world>, table: string) =>
  rec.forTable(table).filter((q) => q.write?.method === "insert").map((q) => q.write!.payload as Record<string, unknown>);

describe("training's \"they agreed to texts\" writes the consent record too", () => {
  it("writes the driver's verbal texts grant with the script's words, then agrees the number", async () => {
    const rec = world();
    expect(await line.agree(rec.client, ORG, PHONE, DANA, NOW, DRIVER)).toBe("agreed");
    const [grant] = inserts(rec, "driver_contact_consents");
    expect(grant).toMatchObject({
      org_id: ORG, driver_id: DRIVER, phone: PHONE, channel: "texts", state: "granted", method: "verbal",
      words: verbalWords("texts", SCRIPT).words, words_version: DRIVER_TEXT_CONSENT.version, recorded_by: DANA, source_ref: "training_send",
    });
    expect(inserts(rec, "driver_text_numbers")[0]).toMatchObject({ org_id: ORG, phone: PHONE, agreed_by: DANA });
    const order = rec.queries.filter((q) => q.write?.method === "insert").map((q) => q.table);
    expect(order.indexOf("driver_contact_consents")).toBeLessThan(order.indexOf("driver_text_numbers"));
    expectOrgScoped(rec, ORG, { exempt: ["audit_logs"] });
  });

  it("finds the driver by the number for a phone-number send, and writes no second grant while one stands", async () => {
    const found = world({ drivers: [{ org_id: ORG, id: DRIVER, phone: "(708) 555-0100" }] });
    await line.agree(found.client, ORG, PHONE, DANA, NOW, null);
    expect(inserts(found, "driver_contact_consents")).toHaveLength(1);
    const standing = world({ consents: [GRANT] });
    expect(await line.agree(standing.client, ORG, PHONE, DANA, NOW, DRIVER)).toBe("agreed");
    expect(inserts(standing, "driver_contact_consents")).toEqual([]);
  });

  it("a number that is no driver's gets the line's row only; a stopped number gets nothing", async () => {
    const nobody = world();
    expect(await line.agree(nobody.client, ORG, PHONE, DANA, NOW, null)).toBe("agreed");
    expect(inserts(nobody, "driver_contact_consents")).toEqual([]);
    const stopped = world({ stopped: true });
    expect(await line.agree(stopped.client, ORG, PHONE, DANA, NOW, DRIVER)).toBe("stopped");
    expect(inserts(stopped, "driver_contact_consents")).toEqual([]);
    expect(inserts(stopped, "driver_text_numbers")).toEqual([]);
  });
});
