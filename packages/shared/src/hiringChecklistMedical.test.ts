import { describe, expect, it } from "vitest";
import { hireBlockers, hiringChecklist, type HiringChecklistInputs } from "./hiringChecklist.js";

/**
 * D-AS11 (ADD-AND-SEND-PLAN.md, owner 2026-11-30, Q-AS1 (a)): the `medical_certificate` federal gate is closed
 * by the registry verification OR by a driving record the recruiter confirmed shows the driver medically
 * certified — fresh for this application, never an old record.
 */
const base = (over: Partial<HiringChecklistInputs> = {}): HiringChecklistInputs => ({
  invitedAt: "2026-11-01T00:00:00Z",
  intake: { v2: true, completedAt: "2026-11-02T00:00:00Z" },
  mvrFreshSince: "2026-10-03",
  ...over,
});
const medical = (input: HiringChecklistInputs) =>
  hiringChecklist(input).steps.find((s) => s.key === "medical_certificate")?.state;

describe("the medical certificate gate (D-AS11)", () => {
  it("stays open on an MVR that was not confirmed as showing the driver certified", () => {
    expect(medical(base({ mvrs: [{ jurisdiction: "IL", occurredOn: "2026-11-20" }] }))).not.toBe("done");
    expect(medical(base({ mvrs: [{ jurisdiction: "IL", occurredOn: "2026-11-20", medicallyCertified: false }] }))).not.toBe("done");
  });

  it("closes on a fresh MVR the recruiter confirmed, and the hire no longer refuses on it", () => {
    const input = base({ mvrs: [{ jurisdiction: "IL", occurredOn: "2026-11-20", medicallyCertified: true }] });
    expect(medical(input)).toBe("done");
    expect(hireBlockers(hiringChecklist(input))).not.toContain("medical_certificate");
  });

  it("does not close on a confirmed MVR dated before this application's freshness floor", () => {
    expect(medical(base({ mvrs: [{ jurisdiction: "IL", occurredOn: "2025-01-10", medicallyCertified: true }] }))).not.toBe("done");
  });

  it("still closes on the registry verification alone, as before", () => {
    expect(medical(base({ qualificationKinds: ["medical_registry_verification"] }))).toBe("done");
  });
});
