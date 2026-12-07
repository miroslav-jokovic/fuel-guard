import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DRIVER_EMPLOYMENT_ATTESTATION, type AuthContext, type DriverAttestationPlan, type DriverAttestationResult } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";

/**
 * The owner records the consent company drivers already gave (D-ORC121), through the real mount: only the admin may
 * plan or record it; owner-operators' drivers are planned out; a STOP or a "no" is never overridden; the record
 * writes exactly the ids the owner saw, `attested` grants with the owner's words, then the line's agreement with the
 * same words; and every query is the session's carrier.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OWNER = "90000000-0000-4000-8000-0000000000b0";
const DANA = "90000000-0000-4000-8000-0000000000a0";
const ANA = "22222222-2222-4222-8222-000000000001"; // company driver, never asked
const OLA = "22222222-2222-4222-8222-000000000002"; // drives for an owner-operator
const SAM = "22222222-2222-4222-8222-000000000003"; // company driver whose number said STOP
const NIA = "22222222-2222-4222-8222-000000000004"; // company driver with no number
const ctx = (userId: string, role: string): AuthContext => ({ userId, email: `${role}@x.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = { admin: ctx(OWNER, "admin"), dispatcher: ctx(DANA, "dispatcher") };

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

const call = (path: string, token: string, body?: unknown) =>
  fetch(`${baseUrl}${path}`, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: { "content-type": "application/json", Authorization: `Bearer ${token}` } });

function seed(o: { consents?: Record<string, unknown>[] } = {}): void {
  const consents = postgrestFixture(o.consents ?? []);
  const line = postgrestFixture([{ org_id: ORG, id: "n-sam", phone: "+17085550103", stopped_at: "2026-12-01T00:00:00Z" }]);
  const driver = (id: string, full_name: string, phone: string | null, driver_type: string | null) =>
    ({ org_id: ORG, id, full_name, phone, driver_type, status: "active", archived_at: null });
  rec = createSupabaseRecorder({
    tables: {
      org_role_surface_access: [], user_surface_access: [], org_section_access: [], user_section_access: [],
      drivers: postgrestFixture([
        driver(ANA, "Ana Diaz", "(708) 555-0101", null), // null inherits the carrier's default: company
        driver(OLA, "Ola Berg", "(708) 555-0102", "owner_operator"),
        driver(SAM, "Sam Cole", "(708) 555-0103", "company"),
        driver(NIA, "Nia Ford", null, "company"),
        { ...driver("22222222-2222-4222-8222-000000000009", "Old Hand", "(708) 555-0109", "company"), status: "terminated" },
      ]),
      organizations: postgrestFixture([{ id: ORG, name: "Silvicom Inc", default_driver_type: "company", dot_number: "1", address_line1: "a", city: "c", state: "IL", postal_code: "6" }]),
      driver_contact_consents: (q: RecordedQuery) => (q.write ? [] : consents(q)),
      driver_text_numbers: (q: RecordedQuery) => (q.write?.method === "insert" ? [{ id: "n-new" }] : line(q)),
      audit_logs: [],
    },
  });
  holder.client = rec.client;
}
const inserts = (table: string) => rec.forTable(table).filter((q) => q.write?.method === "insert").flatMap((q) => [q.write!.payload].flat() as Record<string, unknown>[]);

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test" } as NodeJS.ProcessEnv));
  app.locals.verifyToken = async (t: string): Promise<AuthContext> => {
    const found = CTX[t];
    if (!found) throw new Error("bad token");
    return found;
  };
  await new Promise<void>((done) => {
    server = app.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      done();
    });
  });
});
afterAll(async () => closeTestServer(server));

describe("the owner's attestation of company drivers' consent (D-ORC121)", () => {
  it("is the admin's alone: a dispatcher can neither plan nor record it", async () => {
    seed();
    expect((await call("/api/driver-consent/attest/plan", "dispatcher")).status).toBe(403);
    expect((await call("/api/driver-consent/attest", "dispatcher", { driverIds: [ANA], wordsVersion: DRIVER_EMPLOYMENT_ATTESTATION.version, confirmed: true })).status).toBe(403);
    expect(inserts("driver_contact_consents")).toEqual([]);
  });

  it("plans company drivers in, an owner-operator's driver out (for the form), and keeps a STOP and a missing number apart", async () => {
    seed();
    const res = await call("/api/driver-consent/attest/plan", "admin");
    expect(res.status).toBe(200);
    const plan = (await res.json()) as DriverAttestationPlan;
    expect(plan.toRecord).toEqual([
      { driverId: ANA, name: "Ana Diaz", channels: ["texts", "calls"] },
      { driverId: SAM, name: "Sam Cole", channels: ["calls"] },
    ]);
    expect(plan.ownerOperators).toEqual([{ driverId: OLA, name: "Ola Berg" }]);
    expect(plan.withoutPhone).toEqual([{ driverId: NIA, name: "Nia Ford" }]);
    expect(plan.words).toContain("W-2 employee of Silvicom Inc");
    expectOrgScoped(rec, ORG);
  });

  it("records exactly the ids the owner saw that are still to record: attested grants with the owner's words, then the line", async () => {
    seed();
    const res = await call("/api/driver-consent/attest", "admin", { driverIds: [ANA, OLA, SAM], wordsVersion: DRIVER_EMPLOYMENT_ATTESTATION.version, confirmed: true });
    expect(res.status).toBe(200);
    const result = (await res.json()) as DriverAttestationResult;
    expect(result.recorded.map((e) => e.driverId)).toEqual([ANA, SAM]);
    expect(result.notRecorded).toEqual([{ driverId: OLA, name: "Ola Berg" }]);

    const grants = inserts("driver_contact_consents");
    expect(grants.map((g) => [g.driver_id, g.channel])).toEqual([[ANA, "texts"], [ANA, "calls"], [SAM, "calls"]]);
    for (const g of grants) {
      expect(g).toMatchObject({ org_id: ORG, state: "granted", method: "attested", recorded_by: OWNER, words_version: DRIVER_EMPLOYMENT_ATTESTATION.version, ip: null });
      expect(String(g.words)).toContain("W-2 employee of Silvicom Inc");
    }
    expect(grants[0]!.phone).toBe("+17085550101");
    // Ana's number joins the line with the owner's words; Sam's stopped number is never agreed again.
    expect(inserts("driver_text_numbers")).toEqual([
      expect.objectContaining({ org_id: ORG, phone: "+17085550101", agreed_by: OWNER, consent_text: grants[0]!.words }),
    ]);
    expect(inserts("audit_logs").map((a) => a.action)).toEqual(["driver_texts.agreed", "driver_consent.employment_attested"]);
    expect(inserts("audit_logs")[1]).toMatchObject({ actor_id: OWNER, meta: expect.objectContaining({ drivers: 2, texts: 1, calls: 2 }) });
    expectOrgScoped(rec, ORG);
  });

  it("never overrides a driver's own no: a channel whose newest fact is a revocation is not attested", async () => {
    seed({ consents: [{ org_id: ORG, driver_id: ANA, phone: "+17085550101", channel: "calls", state: "revoked", method: "call", recorded_at: "2026-12-05T00:00:00Z" }] });
    await call("/api/driver-consent/attest", "admin", { driverIds: [ANA], wordsVersion: DRIVER_EMPLOYMENT_ATTESTATION.version, confirmed: true });
    expect(inserts("driver_contact_consents").map((g) => g.channel)).toEqual(["texts"]);
  });

  it("refuses words that changed while the dialog was open, and a body without the owner's tick, writing nothing", async () => {
    seed();
    const stale = await call("/api/driver-consent/attest", "admin", { driverIds: [ANA], wordsVersion: "driver-employment-attested-old", confirmed: true });
    expect(stale.status).toBe(409);
    expect(((await stale.json()) as { error: { code: string } }).error.code).toBe("words_changed");
    expect((await call("/api/driver-consent/attest", "admin", { driverIds: [ANA], wordsVersion: DRIVER_EMPLOYMENT_ATTESTATION.version })).status).toBe(400);
    expect(inserts("driver_contact_consents")).toEqual([]);
    expect(inserts("driver_text_numbers")).toEqual([]);
  });
});
