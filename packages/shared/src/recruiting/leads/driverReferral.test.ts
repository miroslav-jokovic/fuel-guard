import { describe, expect, it } from "vitest";
import { driverReferralRequestSchema, leadFromDriverReferral } from "./leadContract.js";

const ID = "7b0b6f0e-3c8a-4a51-9f1e-2c2f3b0b9a11";

describe("a driver's referral (DF-19, S8h)", () => {
  it("is a referral lead keyed by the outbox id, with who referred kept in the raw payload", () => {
    const input = driverReferralRequestSchema.parse({ action_id: ID, full_name: "  Dana Kelly ", phone: "(312) 555-0142", note: "drove flatbed with me" });
    expect(leadFromDriverReferral(input, "drv-1")).toMatchObject({
      channel: "referral",
      external_ref: ID,
      source: "driver_app",
      full_name: "Dana Kelly",
      phone_e164: "+13125550142",
      email_lower: null,
      raw: { entered: "driver_app", referred_by_driver_id: "drv-1", note: "drove flatbed with me" },
    });
  });
  it("needs a number a recruiter can call", () => {
    expect(driverReferralRequestSchema.safeParse({ action_id: ID, full_name: "Dana Kelly", phone: "555-01" }).success).toBe(false);
    expect(driverReferralRequestSchema.safeParse({ action_id: ID, full_name: "D", phone: "3125550142" }).success).toBe(false);
  });
});
