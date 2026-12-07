import { describe, expect, it } from "vitest";
import {
  DRIVER_EMPLOYMENT_ATTESTATION,
  employmentAttestationWords,
  planEmploymentAttestation,
  recordEmploymentAttestationSchema,
  type AttestationCandidate,
} from "./driverConsentAttestation.js";
import { contactConsentNow, type ContactConsentFact } from "./driverContactConsent.js";

const PHONE = "+17085550100";
const fact = (o: Partial<ContactConsentFact>): ContactConsentFact =>
  ({ channel: "texts", state: "granted", method: "verbal", phone: PHONE, recordedAt: "2026-12-04T15:00:00Z", ...o });
const driver = (o: Partial<AttestationCandidate> & { facts?: ContactConsentFact[] } = {}): AttestationCandidate => {
  const { facts = [], ...rest } = o;
  return { driverId: "d1", name: "Ana Diaz", driverType: "company", phone: PHONE, line: "none", consent: contactConsentNow(facts), ...rest };
};
const plan = (...ds: AttestationCandidate[]) => planEmploymentAttestation(ds, "Silvicom Inc");

describe("planEmploymentAttestation (D-ORC121)", () => {
  it("records texts and calls for a company driver who was never asked", () => {
    expect(plan(driver()).toRecord).toEqual([{ driverId: "d1", name: "Ana Diaz", channels: ["texts", "calls"] }]);
  });

  it("never speaks for an owner-operator's driver: they are listed apart, for the signed form", () => {
    const p = plan(driver({ driverType: "owner_operator" }));
    expect(p.toRecord).toEqual([]);
    expect(p.ownerOperators).toEqual([{ driverId: "d1", name: "Ana Diaz" }]);
  });

  it("a driver with no usable mobile number is listed, not recorded", () => {
    expect(plan(driver({ phone: null })).withoutPhone).toEqual([{ driverId: "d1", name: "Ana Diaz" }]);
  });

  it("a driver's own no outranks the owner's word: a STOP on the line, or a revoked channel, is not attested", () => {
    const stopped = plan(driver({ line: "stopped" }));
    expect(stopped.toRecord).toEqual([{ driverId: "d1", name: "Ana Diaz", channels: ["calls"] }]);
    const saidNoToCalls = plan(driver({ facts: [fact({ channel: "calls", state: "revoked", method: "call" })] }));
    expect(saidNoToCalls.toRecord).toEqual([{ driverId: "d1", name: "Ana Diaz", channels: ["texts"] }]);
    const saidNoToBoth = plan(driver({ line: "stopped", facts: [fact({ channel: "calls", state: "revoked", method: "office" })] }));
    expect(saidNoToBoth.toRecord).toEqual([]);
    expect(saidNoToBoth.declined).toEqual([{ driverId: "d1", name: "Ana Diaz" }]);
  });

  it("a channel already granted at the driver's current number is not written again; one granted for an old number is", () => {
    const both = plan(driver({ line: "agreed", facts: [fact({}), fact({ channel: "calls" })] }));
    expect(both.toRecord).toEqual([]);
    expect(both.alreadyAgreed).toBe(1);
    const oldPhone = plan(driver({ line: "agreed", facts: [fact({ phone: "+17085550199" }), fact({ channel: "calls" })] }));
    expect(oldPhone.toRecord).toEqual([{ driverId: "d1", name: "Ana Diaz", channels: ["texts"] }]);
  });

  it("a texts grant whose line row is missing (a run cut off between the two writes) is recorded again, so a re-run finishes it", () => {
    const cutOff = plan(driver({ line: "none", facts: [fact({}), fact({ channel: "calls" })] }));
    expect(cutOff.toRecord).toEqual([{ driverId: "d1", name: "Ana Diaz", channels: ["texts"] }]);
  });

  it("carries the exact words and their version, and the words fit the line's 600-character consent_text", () => {
    const p = plan(driver());
    expect(p.wordsVersion).toBe(DRIVER_EMPLOYMENT_ATTESTATION.version);
    expect(p.words).toContain("W-2 employee of Silvicom Inc");
    expect(p.words).not.toContain("{carrier}");
    expect(employmentAttestationWords("X".repeat(200)).length).toBeLessThanOrEqual(600);
  });
});

describe("recordEmploymentAttestationSchema", () => {
  const ID = "6f1c1b7e-8d55-4c8f-9a1e-2b3c4d5e6f70";
  it("refuses a body without the owner's tick", () => {
    expect(recordEmploymentAttestationSchema.safeParse({ driverIds: [ID], wordsVersion: "v" }).success).toBe(false);
    expect(recordEmploymentAttestationSchema.safeParse({ driverIds: [ID], wordsVersion: "v", confirmed: false }).success).toBe(false);
    expect(recordEmploymentAttestationSchema.safeParse({ driverIds: [ID], wordsVersion: "v", confirmed: true }).success).toBe(true);
  });
  it("refuses an empty list", () => {
    expect(recordEmploymentAttestationSchema.safeParse({ driverIds: [], wordsVersion: "v", confirmed: true }).success).toBe(false);
  });
});
