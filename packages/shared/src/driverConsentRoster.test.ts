import { describe, expect, it } from "vitest";
import { DRIVER_CONSENT_SECTIONS, driverConsentProgress, driverConsentRank, driverConsentRosterRow, matchesDriverConsentFilter, type DriverConsentProgress } from "./driverConsentRoster.js";
import { sectionAccess } from "./auth.js";
import type { ContactConsentNow } from "./driverContactConsent.js";
import type { DriverConsentLinkFacts } from "./driverConsentForm.js";

const NOW = new Date("2026-12-06T12:00:00Z");
const none: ContactConsentNow = { texts: "none", calls: "none", textsPhone: null, callsPhone: null, textsMethod: null, callsMethod: null };
const link = (over: Partial<DriverConsentLinkFacts> = {}): DriverConsentLinkFacts => ({
  createdAt: "2026-12-01T00:00:00Z", expiresAt: "2026-12-31T00:00:00Z", openedAt: null, signedAt: null,
  email: { to: "a@x.test", at: "2026-12-01T00:00:00Z", ok: true }, ...over,
});

describe("a driver's consent progress on the Drivers list (ORC-CN4)", () => {
  it("a grant on either channel is agreed, whatever the form says — a yes by phone counts as finished", () => {
    expect(driverConsentProgress({ ...none, texts: "granted" }, null, NOW)).toBe("agreed");
    expect(driverConsentProgress({ ...none, calls: "granted" }, link(), NOW)).toBe("agreed");
  });

  it("an agreement is told apart by how it was given: the form, the owner's attestation (D-ORC121), else by phone", () => {
    const granted = { ...none, texts: "granted" as const, textsPhone: "+17085550100" };
    expect(driverConsentRosterRow("d", { ...granted, textsMethod: "attested" }, null, NOW).agreedBy).toBe("attested");
    expect(driverConsentRosterRow("d", { ...granted, textsMethod: "verbal" }, null, NOW).agreedBy).toBe("phone");
    expect(driverConsentRosterRow("d", { ...granted, textsMethod: "attested" }, link({ signedAt: "2026-12-02T00:00:00Z" }), NOW).agreedBy).toBe("form");
    expect(driverConsentRosterRow("d", { ...none, texts: "revoked", textsMethod: "sms_stop" }, null, NOW).agreedBy).toBeNull();
  });

  it("nothing granted and a channel withdrawn is said no, not a driver to chase", () => {
    expect(driverConsentProgress({ ...none, texts: "revoked" }, link({ openedAt: "2026-12-02T00:00:00Z" }), NOW)).toBe("declined");
    expect(matchesDriverConsentFilter("declined", "unfinished")).toBe(false);
  });

  it("everybody else is where the form got: opened, emailed, failed, expired, not sent", () => {
    expect(driverConsentProgress(none, link({ openedAt: "2026-12-02T00:00:00Z" }), NOW)).toBe("opened");
    expect(driverConsentProgress(none, link(), NOW)).toBe("sent");
    expect(driverConsentProgress(none, link({ email: { to: "a", at: "b", ok: false } }), NOW)).toBe("send_failed");
    expect(driverConsentProgress(none, link({ expiresAt: "2026-12-05T00:00:00Z" }), NOW)).toBe("expired");
    expect(driverConsentProgress(none, null, NOW)).toBe("not_sent");
  });

  it("Not finished is the follow-up list: every progress but agreed and said no; a driver not yet read matches no word", () => {
    const all: DriverConsentProgress[] = ["not_sent", "made", "send_failed", "expired", "sent", "opened", "declined", "agreed"];
    expect(all.filter((p) => matchesDriverConsentFilter(p, "unfinished"))).toEqual(["not_sent", "made", "send_failed", "expired", "sent", "opened"]);
    expect(all.filter((p) => matchesDriverConsentFilter(p, "problem"))).toEqual(["send_failed", "expired"]);
    expect(matchesDriverConsentFilter(null, "finished")).toBe(false);
    expect(matchesDriverConsentFilter(null, "")).toBe(true);
  });

  it("sorts least done first, said no next to last, agreed last", () => {
    expect(driverConsentRank("not_sent")).toBeLessThan(driverConsentRank("opened"));
    expect(driverConsentRank("opened")).toBeLessThan(driverConsentRank("declined"));
    expect(driverConsentRank("declined")).toBeLessThan(driverConsentRank("agreed"));
  });

  it("consent is Dispatch's and Safety's: a dispatcher and a safety manager each hold one, a recruiter neither", () => {
    const holds = (role: Parameters<typeof sectionAccess>[0]) => DRIVER_CONSENT_SECTIONS.some((s) => sectionAccess(role, s) !== "none");
    expect(holds("dispatcher")).toBe(true);
    expect(holds("safety_manager")).toBe(true);
    expect(holds("recruiter")).toBe(false);
  });
});
