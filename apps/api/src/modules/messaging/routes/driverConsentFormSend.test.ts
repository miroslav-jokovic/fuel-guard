import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { driverConsentFormEmailKey, type AuthContext, type DriverConsentBulkPlan, type DriverConsentBulkResult, type DriverConsentFormState } from "@silvicom/shared";
import { createApp } from "../../../app.js";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { closeTestServer } from "../../../testing/httpServer.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";

/**
 * Sending the signed consent form (ORC-CN1b, D-ORC80), through the real mounts: Send emails one driver a NEW link
 * (the open one replaced), the send is recorded in the ledger keyed to that link and in the audit log, and the
 * driver's status is read back from those rows. The bulk send counts first, skips and names drivers without an email
 * or a mobile number, and never re-sends to a driver who already holds a live emailed link or has signed.
 */
const holder = vi.hoisted(() => ({ client: null as unknown, mail: vi.fn() }));
vi.mock("../../../lib/supabaseAdmin.js", () => ({ getSupabaseAdmin: () => holder.client }));
vi.mock("../../../lib/mailer.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../lib/mailer.js")>()), sendEmail: holder.mail }));

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DANA = "90000000-0000-4000-8000-0000000000a0";
const REX = "90000000-0000-4000-8000-0000000000a3";
const AMY = "22222222-2222-4222-8222-2222222222a1"; // email + phone, never asked
const BOB = "22222222-2222-4222-8222-2222222222b2"; // phone, no email
const CAL = "22222222-2222-4222-8222-2222222222c3"; // email, no phone
const DEE = "22222222-2222-4222-8222-2222222222d4"; // signed
const EVE = "22222222-2222-4222-8222-2222222222e5"; // emailed a live link last week
const HAL = "22222222-2222-4222-8222-2222222222a7"; // email + phone, never asked, no link on file
const IKE = "22222222-2222-4222-8222-2222222222a8"; // email cut off by McLeod ("gmail.co"), phone, never asked
const JO = "22222222-2222-4222-8222-2222222222a9"; // 28-character email the office typed
const MO = "22222222-2222-4222-8222-2222222222aa"; // the same length, from McLeod
const AT28 = "abcdefghijklmnop@example.org";
const GUS = "22222222-2222-4222-8222-2222222222f6"; // archived (status still "active"), email + phone, never asked
const NEW_LINK = "new-link";
const ctx = (userId: string, role: string): AuthContext => ({ userId, email: `${role}@x.test`, orgId: ORG, role } as AuthContext);
const CTX: Record<string, AuthContext> = { dispatcher: ctx(DANA, "dispatcher"), recruiter: ctx(REX, "recruiter") };
const OFFICE_EXEMPT = ["audit_logs", "organizations", "org_role_surface_access", "user_surface_access", "org_section_access", "user_section_access"];
const FUTURE = "2099-01-01T00:00:00Z";

let server: Server;
let baseUrl: string;
let rec: SupabaseRecorder;

const call = (path: string, method = "GET", token = "dispatcher", body?: unknown) =>
  fetch(`${baseUrl}${path}`, { method, headers: { "content-type": "application/json", Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) });
const UNSIGNED = { scope: "unsigned" };
const ticked = (...driverIds: string[]) => ({ scope: "selected", driverIds });

const driver = (id: string, full_name: string, email: string | null, phone: string | null, archived_at: string | null = null) =>
  ({ org_id: ORG, id, full_name, email, phone, status: "active", archived_at });

function seed(o: { failed?: boolean; grants?: Record<string, unknown>[] } = {}): void {
  const grants = postgrestFixture(o.grants ?? []);
  const link = (id: string, driver_id: string, extra: Record<string, unknown> = {}) =>
    ({ id, org_id: ORG, driver_id, created_at: "2026-12-01T00:00:00Z", expires_at: FUTURE, opened_at: null, signed_at: null, revoked_at: null, ...extra });
  const links = postgrestFixture([
    link("dee-link", DEE, { signed_at: "2026-12-02T00:00:00Z" }),
    link("eve-link", EVE),
    // What Send inserts for Amy, as the read after the send finds it.
    link(NEW_LINK, AMY, { created_at: "2026-12-04T00:00:00Z" }),
  ]);
  const comms = postgrestFixture([
    { id: "c-eve", org_id: ORG, dedup_key: driverConsentFormEmailKey("eve-link"), counterpart_address: "eve@x.test", occurred_at: "2026-11-28T00:00:00Z" },
    { id: "c-amy", org_id: ORG, dedup_key: driverConsentFormEmailKey(NEW_LINK), counterpart_address: "amy@x.test", occurred_at: "2026-12-04T00:00:00Z" },
  ]);
  const events = postgrestFixture(o.failed ? [{ org_id: ORG, communication_id: "c-amy", kind: "failed" }] : []);
  rec = createSupabaseRecorder({
    tables: {
      org_role_surface_access: [], user_surface_access: [], org_section_access: [], user_section_access: [],
      drivers: postgrestFixture([
        driver(AMY, "Amy Able", "amy@x.test", "(708) 555-0101"),
        driver(BOB, "Bob Baker", null, "(708) 555-0102"),
        driver(CAL, "Cal Cole", "cal@x.test", null),
        driver(DEE, "Dee Dunn", "dee@x.test", "(708) 555-0104"),
        driver(EVE, "Eve East", "eve@x.test", "(708) 555-0105"),
        driver(HAL, "Hal Hill", "hal@x.test", "(708) 555-0107"),
        driver(IKE, "Ike Ives", "ike.ives1975@gmail.co", "(708) 555-0108"),
        { ...driver(JO, "Jo Jones", AT28, "(708) 555-0109"), email_source: "manual" },
        { ...driver(MO, "Mo Moss", AT28, "(708) 555-0110"), email_source: "mcleod" },
        driver(GUS, "Gus Gray", "gus@x.test", "(708) 555-0106", "2026-11-01T00:00:00Z"),
      ]),
      driver_consent_links: (q: RecordedQuery) => (q.write?.method === "insert" ? [{ id: NEW_LINK }] : q.write ? [] : links(q)),
      communications: comms,
      communication_events: events,
      driver_contact_consents: grants,
      organizations: [{ name: "Silvicom Inc", dot_number: "1", address_line1: "a", city: "c", state: "IL", postal_code: "6" }],
      audit_logs: [],
    },
    rpc: { record_communication: "c-amy", record_communication_event: "ev-1" },
  });
  holder.client = rec.client;
}
const ledger = () => rec.rpcs().filter((c) => c.fn === "record_communication").map((c) => c.args as Record<string, unknown>);
const audits = () => rec.forTable("audit_logs").filter((q) => q.write?.method === "insert").map((q) => (q.write!.payload as { action: string }).action);

beforeAll(async () => {
  const app = createApp(loadEnv({ NODE_ENV: "test", WEB_APP_URL: "https://app.example.test" } as NodeJS.ProcessEnv));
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
beforeEach(() => {
  holder.mail.mockReset();
  holder.mail.mockResolvedValue({ ok: true, provider: "brevo" });
});

describe("Send form — one driver (ORC-CN1b)", () => {
  it("emails a new link, replacing the open one, and records the send in the ledger keyed to that link and in the audit log", async () => {
    seed();
    const res = await call(`/api/driver-consent/${AMY}/send`, "POST");
    expect(res.status).toBe(200);
    expect(((await res.json()) as DriverConsentFormState)).toMatchObject({ status: "sent", sentTo: "amy@x.test" });

    expect(holder.mail).toHaveBeenCalledTimes(1);
    const mail = holder.mail.mock.calls[0]![1] as { to: string[]; subject: string; text: string };
    expect(mail.to).toEqual(["amy@x.test"]);
    expect(mail.subject).toBe("Silvicom Inc: how may we contact you?");
    expect(mail.text).toMatch(/https:\/\/app\.example\.test\/consent\/[A-Za-z0-9_-]+/);

    const revoke = rec.forTable("driver_consent_links").find((q) => q.write?.method === "update")!;
    expect(revoke.write!.payload).toHaveProperty("revoked_at");
    const row = ledger()[0]!;
    expect(row).toMatchObject({ p_channel: "email", p_driver_id: AMY, p_dedup_key: driverConsentFormEmailKey(NEW_LINK), p_author_kind: "user", p_author_ref: DANA, p_first_event: "sent" });
    // The ledger is kept forever: the link's token never goes into it.
    expect(String(row.p_body)).not.toMatch(/\/consent\/[A-Za-z0-9_-]{20,}/);
    expect(audits()).toEqual(expect.arrayContaining(["driver_consent.link_made", "driver_consent.form_emailed"]));
    expectOrgScoped(rec, ORG, { exempt: OFFICE_EXEMPT });
  });

  it("a driver with no email is refused with the way round it, and keeps the link they hold — nothing is made or sent", async () => {
    seed();
    const res = await call(`/api/driver-consent/${BOB}/send`, "POST");
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("no_email");
    expect(holder.mail).not.toHaveBeenCalled();
    expect(rec.forTable("driver_consent_links").filter((q) => q.write)).toEqual([]);
  });

  it("an email the provider refused is recorded as failed, audited, and answered 502 — never shown as sent", async () => {
    seed({ failed: true });
    holder.mail.mockResolvedValue({ ok: false, provider: "brevo", detail: "blocked" });
    const res = await call(`/api/driver-consent/${AMY}/send`, "POST");
    expect(res.status).toBe(502);
    expect(ledger()[0]).toMatchObject({ p_first_event: "failed" });
    expect(audits()).toContain("driver_consent.form_email_failed");
  });

  it("the consent panel reads where the form stands", async () => {
    seed();
    const res = await call(`/api/driver-consent/${EVE}`);
    expect(((await res.json()) as { form: DriverConsentFormState }).form).toMatchObject({ status: "sent", sentTo: "eve@x.test" });
  });

  it("is refused to a person without Dispatch", async () => {
    seed();
    expect((await call(`/api/driver-consent/${AMY}/send`, "POST", "recruiter")).status).toBe(403);
    expect((await call("/api/driver-consent/forms/plan", "POST", "recruiter", UNSIGNED)).status).toBe(403);
    expect(holder.mail).not.toHaveBeenCalled();
  });
});

describe("Send consent forms — every active driver (ORC-CN1b)", () => {
  it("counts before sending: who gets one, who is skipped and why, who is waiting or signed", async () => {
    seed();
    const plan = (await (await call("/api/driver-consent/forms/plan", "POST", "dispatcher", UNSIGNED)).json()) as DriverConsentBulkPlan;
    // Amy's only link is the one Send would make; with none on file she is "not sent" — the fixture's NEW_LINK row
    // reads as hers only after a send, so it is left out of this property by checking names, not counts of links.
    expect(plan.withoutEmail).toEqual([{ driverId: BOB, name: "Bob Baker" }]);
    expect(plan.withoutPhone).toEqual([{ driverId: CAL, name: "Cal Cole" }]);
    expect(plan.signed).toBe(1);
    expect(plan.toSend.map((d) => d.name)).not.toContain("Eve East");
    // Every current driver: the archived one — whose status still reads "active" — is not a candidate, so not named.
    expect(plan.notActive).toEqual([]);
    expect(plan.toSend.map((d) => d.name)).not.toContain("Gus Gray");
    expect(holder.mail).not.toHaveBeenCalled();
    expectOrgScoped(rec, ORG, { exempt: OFFICE_EXEMPT });
  });

  it("sends to nobody it skipped, and returns the skipped drivers by name", async () => {
    seed();
    const r = (await (await call("/api/driver-consent/forms/send", "POST", "dispatcher", UNSIGNED)).json()) as DriverConsentBulkResult;
    const to = holder.mail.mock.calls.map((c: unknown[]) => (c[1] as { to: string[] }).to[0]);
    expect(to).not.toContain("eve@x.test");
    expect(to).not.toContain("dee@x.test");
    expect(to).not.toContain("cal@x.test");
    expect(r.withoutEmail.map((d) => d.name)).toEqual(["Bob Baker"]);
    expect(r.withoutPhone.map((d) => d.name)).toEqual(["Cal Cole"]);
    expect(r.sent + r.failed.length).toBe(to.length);
  });
});

describe("a driver who already agreed is not asked to sign (D-ORC121)", () => {
  it("an attested company driver is counted as agreed and not emailed; the form goes to the rest", async () => {
    seed({ grants: [{ org_id: ORG, driver_id: HAL, phone: "+17085550107", channel: "texts", state: "granted", method: "attested", recorded_at: "2026-12-07T00:00:00Z" }] });
    const plan = (await (await call("/api/driver-consent/forms/plan", "POST", "dispatcher", UNSIGNED)).json()) as DriverConsentBulkPlan;
    expect(plan.agreed).toBe(1);
    expect(plan.toSend.map((d) => d.name)).not.toContain("Hal Hill");
    expect(plan.toSend.map((d) => d.name)).toEqual(["Jo Jones"]); // Hal, the one other it would email, agreed
    expectOrgScoped(rec, ORG, { exempt: OFFICE_EXEMPT });
  });
});

describe("an email that looks cut off (ORC-CN1d, lane Orange's rule)", () => {
  it("the single send refuses it with why and where to fix it — no link is made, nothing is mailed", async () => {
    seed();
    const res = await call(`/api/driver-consent/${IKE}/send`, "POST");
    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("email_cut_off");
    expect(body.error.message).toContain('"gmail.com"');
    expect(body.error.message).toContain("Correct the email under Contact & identifiers");
    expect(holder.mail).not.toHaveBeenCalled();
    expect(rec.forTable("driver_consent_links").filter((q) => q.write)).toEqual([]);
  });

  it("a 28-character address the office typed itself (email_source 'manual', 0723) is mailed — McLeod's at-limit one is not", async () => {
    seed();
    const res = await call(`/api/driver-consent/${JO}/send`, "POST");
    expect(res.status).toBe(200);
    expect(holder.mail.mock.calls.map((c: unknown[]) => (c[1] as { to: string[] }).to[0])).toEqual([AT28]);
    holder.mail.mockClear();
    expect((await call(`/api/driver-consent/${MO}/send`, "POST")).status).toBe(422);
    expect(holder.mail).not.toHaveBeenCalled();
  });

  it("every-unsigned and ticked sends both name the driver with the reason and mail nobody at that address", async () => {
    for (const scope of [UNSIGNED, ticked(IKE, HAL)]) {
      seed();
      holder.mail.mockClear();
      const plan = (await (await call("/api/driver-consent/forms/plan", "POST", "dispatcher", scope)).json()) as DriverConsentBulkPlan;
      // Ike everywhere he is in scope; Mo's McLeod value at the column's 28 too, when he is (every unsigned). Jo's typed one is not.
      expect(plan.emailCutOff.find((d) => d.driverId === IKE)).toEqual({ driverId: IKE, name: "Ike Ives", reason: expect.stringContaining("Mail to it bounces.") });
      expect(plan.emailCutOff.map((d) => d.driverId)).not.toContain(JO);
      expect(plan.toSend.map((d) => d.driverId)).not.toContain(IKE);
      const r = (await (await call("/api/driver-consent/forms/send", "POST", "dispatcher", scope)).json()) as DriverConsentBulkResult;
      expect(r.emailCutOff.map((d) => d.name)).toEqual(scope === UNSIGNED ? ["Ike Ives", "Mo Moss"] : ["Ike Ives"]);
      expect(holder.mail.mock.calls.map((c: unknown[]) => (c[1] as { to: string[] }).to[0])).not.toContain("ike.ives1975@gmail.co");
    }
  });
});

describe("Send consent form — the ticked drivers only (ORC-CN1c)", () => {
  it("emails only the ticked drivers who need it, and names a ticked driver who is archived or has no email", async () => {
    seed();
    const scope = ticked(HAL, BOB, DEE, GUS);
    const plan = (await (await call("/api/driver-consent/forms/plan", "POST", "dispatcher", scope)).json()) as DriverConsentBulkPlan;
    expect(plan).toMatchObject({
      toSend: [{ driverId: HAL, name: "Hal Hill" }], notActive: [{ driverId: GUS, name: "Gus Gray" }],
      withoutEmail: [{ driverId: BOB, name: "Bob Baker" }], withoutPhone: [], waiting: 0, signed: 1, agreed: 0,
    });
    expect(holder.mail).not.toHaveBeenCalled();
    expectOrgScoped(rec, ORG, { exempt: OFFICE_EXEMPT });

    const r = (await (await call("/api/driver-consent/forms/send", "POST", "dispatcher", scope)).json()) as DriverConsentBulkResult;
    expect(holder.mail.mock.calls.map((c: unknown[]) => (c[1] as { to: string[] }).to[0])).toEqual(["hal@x.test"]);
    expect(r).toMatchObject({ sent: 1, notActive: [{ name: "Gus Gray" }], withoutEmail: [{ name: "Bob Baker" }] });
  });

  it("refuses an empty selection, or none at all, before reading anything", async () => {
    seed();
    expect((await call("/api/driver-consent/forms/send", "POST", "dispatcher", ticked())).status).toBe(400);
    expect((await call("/api/driver-consent/forms/send", "POST", "dispatcher", {})).status).toBe(400);
    expect(holder.mail).not.toHaveBeenCalled();
  });
});
