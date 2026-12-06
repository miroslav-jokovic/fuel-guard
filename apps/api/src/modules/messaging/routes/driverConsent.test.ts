import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { DRIVER_TEXT_CONSENT, DRIVER_VERBAL_CALLS_CONSENT, type AuthContext } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";

/**
 * "Record verbal consent" on the driver's page (ORC-CN0, Q-ORC45 (a)), through the real mount: who may read and
 * record, that texts and calls are two grant rows with the words read and who recorded them, that a texts yes also
 * writes the line's agreement, that a STOPped number is refused, and that every query is the session's carrier.
 */
const holder = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DANA = "90000000-0000-4000-8000-0000000000a0";
const REX = "90000000-0000-4000-8000-0000000000a3";
const DRIVER = "22222222-2222-4222-8222-222222222222";
const ctx = (userId: string, role: string): AuthContext => ({ userId, email: `${role}@x.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = { dispatcher: ctx(DANA, "dispatcher"), recruiter: ctx(REX, "recruiter") };

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

const call = (path: string, token: string, init: RequestInit = {}) =>
  fetch(`${baseUrl}${path}`, { ...init, headers: { "content-type": "application/json", Authorization: `Bearer ${token}` } });
/** The versions on screen, as the page echoes them (audit SHOULD-FIX): what was read is what is stored. */
const READ = { texts: DRIVER_TEXT_CONSENT.version, calls: DRIVER_VERBAL_CALLS_CONSENT.version };
const post = (token: string, body: Record<string, unknown>) =>
  call(`/api/driver-consent/${DRIVER}/verbal`, token, { method: "POST", body: JSON.stringify({ versions: READ, ...body }) });

function seed(o: { phone?: string | null; stopped?: boolean; consents?: Record<string, unknown>[] } = {}): void {
  const consents = postgrestFixture(o.consents ?? []);
  rec = createSupabaseRecorder({
    tables: {
      org_role_surface_access: [], user_surface_access: [], org_section_access: [], user_section_access: [],
      drivers: postgrestFixture([{ org_id: ORG, id: DRIVER, phone: o.phone === undefined ? "(708) 555-0100" : o.phone }]),
      driver_contact_consents: (q: RecordedQuery) => (q.write ? [] : consents(q)),
      driver_text_numbers: (q: RecordedQuery) => (q.write?.method === "insert" ? [{ id: "n-1" }] : o.stopped ? [{ id: "n-1", stopped_at: "2026-12-01T00:00:00Z" }] : []),
      organizations: [{ name: "Silvicom Inc", dot_number: "1", address_line1: "a", city: "c", state: "IL", postal_code: "6" }],
      audit_logs: [],
    },
  });
  holder.client = rec.client;
}
const inserts = (table: string) => rec.forTable(table).filter((q) => q.write?.method === "insert").map((q) => q.write!.payload as Record<string, unknown>);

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

describe("recording a driver's spoken yes", () => {
  it("writes one verbal grant per channel said yes to, with the words read and who recorded them, then the line's agreement", async () => {
    seed();
    const res = await post("dispatcher", { texts: true, calls: true });
    expect(res.status).toBe(200);
    const rows = inserts("driver_contact_consents");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ org_id: ORG, driver_id: DRIVER, phone: "+17085550100", channel: "texts", state: "granted", method: "verbal", words_version: DRIVER_TEXT_CONSENT.version, recorded_by: DANA, ip: null });
    expect(rows[0]!.words).toContain("Silvicom Inc");
    expect(rows[0]!.words).toContain(DRIVER_TEXT_CONSENT.text);
    expect(rows[1]).toMatchObject({ channel: "calls", words_version: DRIVER_VERBAL_CALLS_CONSENT.version, recorded_by: DANA });
    expect(rows[1]!.words).toContain("automated assistant");
    expect(inserts("driver_text_numbers")[0]).toMatchObject({ org_id: ORG, phone: "+17085550100", agreed_by: DANA });
    expect(inserts("audit_logs").map((a) => a.action)).toEqual(["driver_texts.agreed", "driver_consent.verbal_recorded"]);
    expectOrgScoped(rec, ORG, { exempt: ["audit_logs", "organizations", "org_role_surface_access", "user_surface_access", "org_section_access", "user_section_access"] });
  });

  it("a calls-only yes grants calls and leaves the texting line alone", async () => {
    seed();
    expect((await post("dispatcher", { texts: false, calls: true })).status).toBe(200);
    expect(inserts("driver_contact_consents").map((r) => r.channel)).toEqual(["calls"]);
    expect(inserts("driver_text_numbers")).toEqual([]);
  });

  it("refuses a texts yes for a number that said STOP — only their START lifts it — and writes nothing", async () => {
    seed({ stopped: true });
    const res = await post("dispatcher", { texts: true, calls: true });
    expect(res.status).toBe(409);
    expect(inserts("driver_contact_consents")).toEqual([]);
  });

  it("refuses a driver with no mobile number, and a body that says yes to nothing", async () => {
    seed({ phone: null });
    expect((await post("dispatcher", { texts: true, calls: false })).status).toBe(422);
    seed();
    expect((await post("dispatcher", { texts: false, calls: false })).status).toBe(400);
    expect(inserts("driver_contact_consents")).toEqual([]);
  });

  it("refuses words that are not the ones the API would store now, and a ticked step with no version, writing nothing", async () => {
    seed();
    const res = await post("dispatcher", { texts: true, calls: true, versions: { ...READ, texts: "driver-texts-2025-01-01" } });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "script_changed" } });
    expect((await post("dispatcher", { texts: false, calls: true, versions: { texts: READ.texts } })).status).toBe(400);
    expect(inserts("driver_contact_consents")).toEqual([]);
    expect(inserts("driver_text_numbers")).toEqual([]);
  });

  it("is dispatch's: a recruiter can neither read nor record", async () => {
    seed();
    expect((await call(`/api/driver-consent/${DRIVER}`, "recruiter")).status).toBe(403);
    expect((await post("recruiter", { texts: true, calls: false })).status).toBe(403);
  });
});

describe("reading a driver's standing", () => {
  it("shows each channel's newest fact, and nothing asked as none", async () => {
    seed({ consents: [
      { org_id: ORG, driver_id: DRIVER, phone: "+17085550100", channel: "texts", state: "granted", method: "verbal", recorded_at: "2026-12-04T15:00:00Z" },
      { org_id: ORG, driver_id: DRIVER, phone: "+17085550100", channel: "texts", state: "revoked", method: "sms_stop", recorded_at: "2026-12-05T15:00:00Z" },
    ] });
    const res = await call(`/api/driver-consent/${DRIVER}`, "dispatcher");
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown> & { script: { texts: Record<string, string>; calls: Record<string, string> } };
    expect(body).toMatchObject({
      phone: "+17085550100",
      texts: { state: "revoked", at: "2026-12-05T15:00:00Z", method: "sms_stop" },
      calls: { state: "none", at: null, method: null },
      lineStopped: false,
    });
    // The script to read is the API's, for this carrier, with the version a record echoes back.
    expect(body.script.texts).toMatchObject({ confirm: DRIVER_TEXT_CONSENT.text, version: DRIVER_TEXT_CONSENT.version });
    expect(body.script.texts.read).toContain("Silvicom Inc");
    expect(body.script.calls).toMatchObject({ confirm: DRIVER_VERBAL_CALLS_CONSENT.text, version: DRIVER_VERBAL_CALLS_CONSENT.version });
  });

  it("what the page shows is what a grant stores: the read and confirmed words, together", async () => {
    seed();
    const shown = (await (await call(`/api/driver-consent/${DRIVER}`, "dispatcher")).json()) as { script: { texts: { read: string; confirm: string } } };
    seed();
    await post("dispatcher", { texts: true, calls: false });
    expect(inserts("driver_contact_consents")[0]!.words).toBe(`${shown.script.texts.read}\n\n${shown.script.texts.confirm}`);
  });
});

describe("the driver told the office to stop (B4)", () => {
  const stop = (token: string, body: unknown) => call(`/api/driver-consent/${DRIVER}/stop`, token, { method: "POST", body: JSON.stringify(body) });

  it("writes an office revocation per channel with what they said and who heard it, and stops the number on the line", async () => {
    seed();
    const res = await stop("dispatcher", { texts: true, calls: true, said: "Said on the phone: no more texts or calls" });
    expect(res.status).toBe(200);
    expect(inserts("driver_contact_consents")).toEqual([
      expect.objectContaining({ org_id: ORG, driver_id: DRIVER, channel: "texts", state: "revoked", method: "office", recorded_by: DANA, words: "Said on the phone: no more texts or calls", words_version: null }),
      expect.objectContaining({ channel: "calls", state: "revoked", method: "office", recorded_by: DANA }),
    ]);
    const lineStop = rec.forTable("driver_text_numbers").find((q) => q.write?.method === "update")!;
    expect(lineStop.write!.payload).toMatchObject({ stopped_at: expect.any(String) });
    expect(lineStop.filters()).toEqual(expect.arrayContaining([{ col: "org_id", val: ORG }, { col: "phone", val: "+17085550100" }]));
    expect(inserts("audit_logs").map((a) => a.action)).toContain("driver_consent.office_stop");
    expectOrgScoped(rec, ORG, { exempt: ["audit_logs", "organizations", "org_role_surface_access", "user_surface_access", "org_section_access", "user_section_access"] });
  });

  it("a calls-only stop leaves the texting line alone; asking to stop nothing is refused", async () => {
    seed();
    expect((await stop("dispatcher", { texts: false, calls: true })).status).toBe(200);
    expect(inserts("driver_contact_consents").map((r) => r.channel)).toEqual(["calls"]);
    expect(rec.forTable("driver_text_numbers").filter((q) => q.write)).toEqual([]);
    expect((await stop("dispatcher", { texts: false, calls: false })).status).toBe(400);
  });

  it("is open to anybody who can see the driver's consent; a recruiter cannot", async () => {
    seed();
    expect((await stop("recruiter", { texts: true, calls: false })).status).toBe(403);
  });
});
