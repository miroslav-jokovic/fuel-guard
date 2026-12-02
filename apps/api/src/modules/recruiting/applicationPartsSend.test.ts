import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";
import { loadEnv } from "../../env.js";

/**
 * Adding an applicant without sending anything, and sending only chosen parts later (ADD-AND-SEND-PLAN.md
 * AS-2, D-AS1, D-AS9, D-AS12). What is pinned: "Add" writes `requested_parts = []` and sends nothing; a send
 * unions the parts through the RPC BEFORE rotating; the first send of an added link is an invitation, a later
 * one a replacement; "send again" on an added link is the first send; every read is org-scoped.
 */
const mailer = vi.hoisted(() => ({ fn: vi.fn(async (_env: unknown, _m: unknown) => ({ ok: true, provider: "resend", status: 200 })) }));
vi.mock("../../lib/mailer.js", () => ({ sendEmail: mailer.fn }));
const text = vi.hoisted(() => ({ fn: vi.fn(async () => ({ outcome: "sent", phoneLast4: "5732", notBefore: null, reason: null })) }));
vi.mock("./applicationInviteText.js", () => ({ inviteByText: text.fn }));
// The form's own act reads the checklist for its warnings and may queue a text; both are its business,
// pinned in its own tests — here they only have to answer.
vi.mock("./applicantChecklist.js", () => ({ applicantChecklist: async () => ({ steps: [] }), isChecklistError: () => false }));
const sms = vi.hoisted(() => ({ fn: vi.fn(async () => ({ sent: false, held: "no_consent" })) }));
vi.mock("./smsOutbox.js", () => ({ sendOrQueueSms: sms.fn }));

const { createApplicationInvite, isApplicationLinkError } = await import("./applicationLink.js");
const { sendApplicationParts, sendLinkAgainHonouringParts } = await import("./applicationPartsSend.js");

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const INV = "44444444-5555-4666-8777-888888888888";
const USER = "user-1";
const NOW = new Date("2026-11-30T12:00:00Z");
const env = loadEnv({ NODE_ENV: "test", MAIL_PROVIDER: "resend", RESEND_API_KEY: "test-key", WEB_APP_URL: "https://app.test" } as NodeJS.ProcessEnv);

const invitation = (over: Record<string, unknown> = {}) => ({
  id: INV, org_id: ORG, driver_id: DRIVER, email: "driver@example.test", expires_at: "2026-12-14T00:00:00Z",
  revoked_at: null, handbook_filed_at: null, created_at: "2026-11-30T09:00:00Z", requested_parts: [], ...over,
});

const seed = (invitations: Record<string, unknown>[], rpcAnswer: unknown = ["documents"]) =>
  createSupabaseRecorder({
    tables: {
      recruiting_settings: [],
      drivers: postgrestFixture([{ id: DRIVER, org_id: ORG, status: "applicant", email: "own@example.test", first_name: "Ana" }]),
      application_invitations: (q: RecordedQuery) => {
        if (q.write?.method === "update") return [{ ...invitations[0], ...(q.write.payload as object) }];
        if (q.write?.method === "insert") return [{ id: "inv-new", ...(q.write.payload as object) }];
        return postgrestFixture(invitations)(q);
      },
      organizations: [{ name: "Silvicom Inc" }],
      audit_logs: [],
      recruiting_message_wording: [],
      application_intakes: (q: RecordedQuery) =>
        q.write ? [] : invitations.filter((i) => !i.legacy && q.filters().some((f) => f.col === "invitation_id" && f.val === i.id)).map((i) => ({ id: `intake-${String(i.id)}` })),
    },
    rpc: (fn) => (fn === "add_invitation_parts" ? rpcAnswer : fn === "send_application_invitation" ? NOW.toISOString() : null),
  });

/** `renderApplicationLinkResentEmail`'s subject for this carrier — the wording a FIRST send must not use. */
const RESENT_SUBJECT = "Your Silvicom Inc driver application link";
const mailSubject = (): string => String((mailer.fn.mock.calls[0]?.[1] as { subject?: string } | undefined)?.subject ?? "");

beforeEach(() => { mailer.fn.mockClear(); text.fn.mockClear(); });

describe("Add — the applicant is on the board and nothing is sent (D-AS1)", () => {
  it("writes an invitation that records no parts, sends no email or text, and shows no link", async () => {
    const rec = seed([]);
    const out = await createApplicationInvite(rec.client, env, {
      orgId: ORG, userId: USER, driverId: DRIVER, email: "driver@example.test", parts: [],
      text: { phone: "+13125550100", ip: null, userAgent: null },
    });
    if (isApplicationLinkError(out)) throw new Error(JSON.stringify(out));
    expect(out.mode).toBe("added");
    expect(out.link).toBeNull();
    expect(out.delivery).toMatchObject({ sent: false, reason: "not_sent" });
    expect(rec.writtenRows("application_invitations")[0]).toMatchObject({ requested_parts: [], parts_sent_at: null });
    expect(mailer.fn).not.toHaveBeenCalled();
    expect(text.fn).not.toHaveBeenCalled();
    expectOrgScoped(rec, ORG);
  });

  it("a send that names no parts is still the full application (NULL), mailed as before", async () => {
    const rec = seed([]);
    const out = await createApplicationInvite(rec.client, env, { orgId: ORG, userId: USER, driverId: DRIVER, email: "driver@example.test" });
    if (isApplicationLinkError(out)) throw new Error(JSON.stringify(out));
    expect(out.mode).toBe("created");
    expect(rec.writtenRows("application_invitations")[0]).toMatchObject({ requested_parts: null });
    expect(rec.writtenRows("application_invitations")[0]!.parts_sent_at).toEqual(expect.any(String));
    expect(mailer.fn).toHaveBeenCalledTimes(1);
  });

  it("a new link for the permissions without Part 1 is refused before anything is written", async () => {
    const rec = seed([]);
    const out = await createApplicationInvite(rec.client, env, { orgId: ORG, userId: USER, driverId: DRIVER, email: null, parts: ["permissions"] });
    expect(isApplicationLinkError(out) && out.code).toBe("part_one_first");
    expect(rec.writtenRows("application_invitations")).toEqual([]);
  });

  it("chosen parts are stored in one order whatever order they were ticked in", async () => {
    const rec = seed([]);
    await createApplicationInvite(rec.client, env, { orgId: ORG, userId: USER, driverId: DRIVER, email: null, parts: ["permissions", "documents", "part1"] });
    expect(rec.writtenRows("application_invitations")[0]).toMatchObject({ requested_parts: ["documents", "part1", "permissions"] });
  });
});

/** The writes that date the first send (0679) — the rotation's own update carries no such key. */
const sentStamps = (rec: ReturnType<typeof seed>) =>
  rec.queries
    .filter((q) => q.table === "application_invitations" && q.write?.method === "update" && "parts_sent_at" in (q.write.payload as object))
    .map((q) => q.write!.payload);

describe("sending parts on the live link (D-AS9)", () => {
  const send = (rec: ReturnType<typeof seed>, invitationId = INV) =>
    sendApplicationParts(rec.client, env, { orgId: ORG, userId: USER, invitationId, parts: ["documents"] }, NOW);

  it("unions the parts BEFORE rotating, rotates once, and the first send is the invitation", async () => {
    const rec = seed([invitation()]);
    const out = await send(rec);
    if (isApplicationLinkError(out)) throw new Error(JSON.stringify(out));
    expect(out.requestedParts).toEqual(["documents"]);
    expect(out.link).toMatch(/^https:\/\/app\.test\/apply\//);
    const order = rec.queries.map((q) => q.table).filter((t) => t === "rpc:add_invitation_parts" || t === "application_invitations");
    expect(order.indexOf("rpc:add_invitation_parts")).toBeLessThan(order.lastIndexOf("application_invitations"));
    expect(rec.rpcs().find((r) => r.fn === "add_invitation_parts")?.args).toEqual({ p_org: ORG, p_invitation: INV, p_parts: ["documents"] });
    expect(mailer.fn).toHaveBeenCalledTimes(1);
    expect(mailSubject()).not.toBe(RESENT_SUBJECT);
    const audit = rec.writtenRows("audit_logs")[0]!;
    expect(audit).toMatchObject({ action: "compliance.application_parts_sent" });
    expect(audit.meta).toMatchObject({ parts: ["documents"], firstSend: true });
    expect(JSON.stringify(audit)).not.toMatch(/token/);
    // AS-6 (Q-AS2): the first send is dated, once, after the link went out.
    expect(sentStamps(rec)).toEqual([{ parts_sent_at: NOW.toISOString() }]);
    expectOrgScoped(rec, ORG);
  });

  it("a later send on a link already sent is the replacement wording, not a second invitation", async () => {
    const rec = seed([invitation({ requested_parts: ["part1"], parts_sent_at: "2026-11-30T10:00:00Z" })], ["documents", "part1"]);
    const out = await send(rec);
    if (isApplicationLinkError(out)) throw new Error(JSON.stringify(out));
    expect((rec.writtenRows("audit_logs")[0]!.meta as Record<string, unknown>).firstSend).toBe(false);
    expect(mailSubject()).toBe(RESENT_SUBJECT);
    expect(sentStamps(rec)).toEqual([]);
  });

  it("refuses another org's invitation, a revoked one, a finished one and a legacy one, sending nothing", async () => {
    for (const [rows, code] of [
      [[], "application_not_found"],
      [[invitation({ revoked_at: "2026-11-29T00:00:00Z" })], "invitation_revoked"],
      [[invitation({ handbook_filed_at: "2026-11-29T00:00:00Z" })], "application_finished"],
      [[invitation({ legacy: true })], "legacy_link"],
    ] as const) {
      const rec = seed([...rows]);
      const out = await send(rec);
      expect(isApplicationLinkError(out) && out.code, code).toBe(code);
      expect(rec.rpcs()).toEqual([]);
    }
    expect(mailer.fn).not.toHaveBeenCalled();
  });

  it("refuses the permissions alone while Part 1 is unfinished, writing and sending nothing", async () => {
    const rec = seed([invitation({ intake_completed_at: null })]);
    const out = await sendApplicationParts(rec.client, env, { orgId: ORG, userId: USER, invitationId: INV, parts: ["permissions"] }, NOW);
    expect(isApplicationLinkError(out) && out.code).toBe("part_one_first");
    expect(rec.rpcs()).toEqual([]);
    expect(mailer.fn).not.toHaveBeenCalled();
    // Finished at the desk (or on the link), the same send goes.
    const done = seed([invitation({ intake_completed_at: "2026-11-30T10:00:00Z" })], ["permissions"]);
    const ok = await sendApplicationParts(done.client, env, { orgId: ORG, userId: USER, invitationId: INV, parts: ["permissions"] }, NOW);
    expect(isApplicationLinkError(ok)).toBe(false);
  });

  it("answers the database's own refusal in words (AS005: revoked under the lock)", async () => {
    const rec = seed([invitation()], { error: { code: "AS005", message: "application_invitation_revoked" } });
    const out = await send(rec);
    expect(isApplicationLinkError(out) && out.code).toBe("invitation_revoked");
    expect(mailer.fn).not.toHaveBeenCalled();
  });
});

describe("send again on an applicant who was only added", () => {
  it("is the first send of every first part, as the invitation", async () => {
    const rec = seed([invitation()], ["documents", "part1", "permissions"]);
    const out = await sendLinkAgainHonouringParts(rec.client, env, { orgId: ORG, userId: USER, driverId: DRIVER }, NOW);
    if (isApplicationLinkError(out)) throw new Error(JSON.stringify(out));
    expect(rec.rpcs().find((r) => r.fn === "add_invitation_parts")?.args).toMatchObject({ p_parts: ["part1", "permissions", "documents"] });
    expect(mailSubject()).not.toBe(RESENT_SUBJECT);
  });

  it("on a link already sent, is today's send-again unchanged", async () => {
    const rec = seed([invitation({ requested_parts: null, parts_sent_at: "2026-11-30T09:00:00Z" })]);
    const out = await sendLinkAgainHonouringParts(rec.client, env, { orgId: ORG, userId: USER, driverId: DRIVER }, NOW);
    if (isApplicationLinkError(out)) throw new Error(JSON.stringify(out));
    expect(out.mode).toBe("resent");
    // The resent mail's communication-ledger row (ORC-M3, D-ORC17) is the one RPC; nothing about the parts moves.
    expect(rec.rpcs().filter((r) => r.fn !== "record_communication")).toEqual([]);
  });
});

describe("sending the application form from the same panel (owner 2026-12-01)", () => {
  it("is the form's own send: one rotation, one email, every first part recorded, the first send dated", async () => {
    const rec = seed([invitation()], ["documents", "part1", "permissions"]);
    const out = await sendApplicationParts(rec.client, env, { orgId: ORG, userId: USER, invitationId: INV, parts: ["part1", "application"] }, NOW);
    if (isApplicationLinkError(out)) throw new Error(JSON.stringify(out));
    expect(out.link).toMatch(/^https:\/\/app\.test\/apply\//);
    // The form's link opens every part still to do, so every first part is recorded with it.
    expect(rec.rpcs().find((r) => r.fn === "add_invitation_parts")?.args).toMatchObject({ p_parts: ["part1", "permissions", "documents"] });
    // ONE rotation — the form's — never a parts rotation as well, which would kill the emailed link.
    expect(rec.rpcs().filter((r) => r.fn === "send_application_invitation")).toHaveLength(1);
    expect(rec.writtenRows("audit_logs").map((a) => a.action)).toEqual(["compliance.application_sent"]);
    expect(mailer.fn).toHaveBeenCalledTimes(1);
    expect(sentStamps(rec)).toEqual([{ parts_sent_at: NOW.toISOString() }]);
    expectOrgScoped(rec, ORG);
  });

  it("does not ask for Part 1 first when the form is picked with the permissions", async () => {
    const rec = seed([invitation({ intake_completed_at: null })], ["documents", "part1", "permissions"]);
    const out = await sendApplicationParts(rec.client, env, { orgId: ORG, userId: USER, invitationId: INV, parts: ["permissions", "application"] }, NOW);
    expect(isApplicationLinkError(out)).toBe(false);
  });
});

describe("a send that failed after its parts were written is still the first send (review 2026-12-01)", () => {
  it("parts on record but no first-send stamp: the retry is the invitation, and dates the first send", async () => {
    const rec = seed([invitation({ requested_parts: ["documents", "part1", "permissions"], parts_sent_at: null })], ["documents", "part1", "permissions"]);
    const out = await sendApplicationParts(rec.client, env, { orgId: ORG, userId: USER, invitationId: INV, parts: ["part1"] }, NOW);
    if (isApplicationLinkError(out)) throw new Error(JSON.stringify(out));
    expect(mailSubject()).not.toBe(RESENT_SUBJECT);
    expect((rec.writtenRows("audit_logs")[0]!.meta as Record<string, unknown>).firstSend).toBe(true);
    expect(sentStamps(rec)).toEqual([{ parts_sent_at: NOW.toISOString() }]);
  });

  it("Send the link again on it is the first send too, never a replacement", async () => {
    const rec = seed([invitation({ requested_parts: ["part1"], parts_sent_at: null })], ["documents", "part1", "permissions"]);
    const out = await sendLinkAgainHonouringParts(rec.client, env, { orgId: ORG, userId: USER, driverId: DRIVER }, NOW);
    if (isApplicationLinkError(out)) throw new Error(JSON.stringify(out));
    expect(rec.rpcs().find((r) => r.fn === "add_invitation_parts")).toBeDefined();
    expect(mailSubject()).not.toBe(RESENT_SUBJECT);
  });
});
