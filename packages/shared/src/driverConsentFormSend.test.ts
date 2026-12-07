import { describe, expect, it } from "vitest";
import {
  DRIVER_CONSENT_LINK_DAYS,
  DRIVER_CONSENT_SELECT_MAX,
  driverConsentBulkScopeSchema,
  driverConsentFormEmail,
  driverConsentFormStatus,
  planDriverConsentBulk,
  type DriverConsentBulkCandidate,
  type DriverConsentLinkFacts,
} from "./driverConsentForm.js";
import { MCLEOD_EMAIL_MAX_LENGTH, driverEmailCutOff } from "./driverEmail.js";

/** ORC-CN1b (D-ORC80): where a driver's signed form stands, who a bulk send reaches, and what the email says. */
const NOW = new Date("2026-12-04T18:00:00Z");
const link = (o: Partial<DriverConsentLinkFacts> = {}): DriverConsentLinkFacts => ({
  createdAt: "2026-12-01T00:00:00Z", expiresAt: "2026-12-31T00:00:00Z", openedAt: null, signedAt: null,
  email: { to: "amy@x.test", at: "2026-12-01T00:00:00Z", ok: true }, ...o,
});

describe("driverConsentFormStatus", () => {
  it("reads each state from the newest link and the email that carried it", () => {
    expect(driverConsentFormStatus(null, NOW)).toBe("not_sent");
    expect(driverConsentFormStatus(link({ email: null }), NOW)).toBe("made");
    expect(driverConsentFormStatus(link({ email: { to: "a", at: "x", ok: false } }), NOW)).toBe("send_failed");
    expect(driverConsentFormStatus(link(), NOW)).toBe("sent");
    expect(driverConsentFormStatus(link({ openedAt: "2026-12-02T00:00:00Z" }), NOW)).toBe("opened");
  });

  it("signed beats expiry, and an unsigned link past its date is expired however far it got", () => {
    expect(driverConsentFormStatus(link({ signedAt: "2026-12-02T00:00:00Z", expiresAt: "2026-12-03T00:00:00Z" }), NOW)).toBe("signed");
    expect(driverConsentFormStatus(link({ openedAt: "2026-12-02T00:00:00Z", expiresAt: "2026-12-03T00:00:00Z" }), NOW)).toBe("expired");
  });
});

const d = (name: string, o: Partial<DriverConsentBulkCandidate> = {}): DriverConsentBulkCandidate =>
  ({ driverId: name, name, active: true, email: `${name}@x.test`, emailSource: null, hasPhone: true, status: "not_sent", agreed: false, ...o });

describe("planDriverConsentBulk", () => {
  it("a driver who already agreed — the owner's attestation, a yes by phone — is counted, not asked to sign (D-ORC121)", () => {
    const plan = planDriverConsentBulk([d("amy", { agreed: true }), d("oli")]);
    expect(plan.toSend.map((x) => x.name)).toEqual(["oli"]);
    expect(plan.agreed).toBe(1);
  });


  it("sends to the not-asked, the failed and the expired; names those without an email or a phone; counts the rest", () => {
    const plan = planDriverConsentBulk([
      d("amy"), d("fay", { status: "send_failed" }), d("xia", { status: "expired" }), d("mo", { status: "made" }),
      d("bob", { email: null }), d("cal", { hasPhone: false }),
      d("eve", { status: "sent" }), d("ola", { status: "opened" }), d("dee", { status: "signed" }),
    ]);
    expect(plan.toSend.map((x) => x.name)).toEqual(["amy", "fay", "xia", "mo"]);
    expect(plan.withoutEmail.map((x) => x.name)).toEqual(["bob"]);
    expect(plan.withoutPhone.map((x) => x.name)).toEqual(["cal"]);
    expect(plan).toMatchObject({ waiting: 2, signed: 1 });
  });

  it("names a ticked driver who is not active, whatever their form, and sends them nothing", () => {
    const plan = planDriverConsentBulk([d("amy"), d("old", { active: false }), d("gone", { active: false, status: "signed" })]);
    expect(plan.toSend.map((x) => x.name)).toEqual(["amy"]);
    expect(plan.notActive.map((x) => x.name)).toEqual(["old", "gone"]);
    expect(plan.signed).toBe(0);
  });
});

describe("an email that looks cut off (ORC-CN1d, lane Orange's rule)", () => {
  it("is named with why and where to fix it, and sent nothing — a whole address is sent as before", () => {
    const plan = planDriverConsentBulk([
      d("amy"), d("cut", { email: "jsmith1975@gmail.co" }), d("full", { email: "abcdefghijklmnop@example.org" }), d("whole", { email: "w@gmail.com" }),
    ]);
    expect(plan.toSend.map((x) => x.name)).toEqual(["amy", "whole"]);
    expect(plan.emailCutOff.map((x) => x.name)).toEqual(["cut", "full"]);
    expect(plan.emailCutOff[0]!.reason).toContain('"gmail.com"');
    expect(plan.emailCutOff[0]!.reason).toContain("Mail to it bounces.");
  });

  it("a 28-character address the office typed itself is mailed: the rule's way out, once its source is read", () => {
    const at28 = "abcdefghijklmnop@example.org";
    expect(at28).toHaveLength(MCLEOD_EMAIL_MAX_LENGTH);
    expect(driverEmailCutOff(at28, "manual")).toBeNull();
    expect(driverEmailCutOff(at28, null)).toContain("McLeod keeps only");
    expect(driverEmailCutOff(null, null)).toBeNull();
  });
});

describe("driverConsentBulkScopeSchema", () => {
  it("takes every unsigned driver, or between one and the most ticked drivers — never an empty or open-ended list", () => {
    const id = "22222222-2222-4222-8222-2222222222a1";
    expect(driverConsentBulkScopeSchema.safeParse({ scope: "unsigned" }).success).toBe(true);
    expect(driverConsentBulkScopeSchema.safeParse({ scope: "selected", driverIds: [id] }).success).toBe(true);
    expect(driverConsentBulkScopeSchema.safeParse({ scope: "selected", driverIds: [] }).success).toBe(false);
    expect(driverConsentBulkScopeSchema.safeParse({ scope: "selected", driverIds: Array(DRIVER_CONSENT_SELECT_MAX + 1).fill(id) }).success).toBe(false);
    expect(driverConsentBulkScopeSchema.safeParse({ scope: "unsigned", driverIds: [id] }).success).toBe(false);
  });
});

describe("driverConsentFormEmail", () => {
  it("names the carrier, says no is a free choice, carries the link and how long it lasts, and escapes the HTML", () => {
    const m = driverConsentFormEmail("A&B <Trucking>", "Amy", "https://app.example.test/consent/tok");
    expect(m.subject).toBe("A&B <Trucking>: how may we contact you?");
    expect(m.text).toContain("saying no changes nothing about your job");
    expect(m.text).toContain("https://app.example.test/consent/tok");
    expect(m.text).toContain(`${DRIVER_CONSENT_LINK_DAYS} days`);
    expect(m.html).toContain("A&amp;B &lt;Trucking&gt;");
    expect(m.html).not.toContain("<Trucking>");
  });
});
