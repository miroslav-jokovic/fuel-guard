import { describe, expect, it } from "vitest";
import {
  DRIVER_CONSENT_LINK_DAYS,
  driverConsentFormEmail,
  driverConsentFormStatus,
  planDriverConsentBulk,
  type DriverConsentBulkCandidate,
  type DriverConsentLinkFacts,
} from "./driverConsentForm.js";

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

describe("planDriverConsentBulk", () => {
  const d = (name: string, o: Partial<DriverConsentBulkCandidate> = {}): DriverConsentBulkCandidate =>
    ({ driverId: name, name, email: `${name}@x.test`, hasPhone: true, status: "not_sent", ...o });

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
