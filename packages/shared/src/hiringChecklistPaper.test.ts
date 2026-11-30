import { describe, expect, it } from "vitest";
import { hiringChecklist, type HiringChecklistInputs } from "./hiringChecklist.js";
import type { HiringStepKey } from "./hiringSteps.js";
import { APPLICATION_RELEASE_ORDER } from "./applicationIntake.js";
import { paperApplicationDateIssue } from "./paperApplicationContract.js";

/**
 * The signed paper application (ADD-AND-SEND-PLAN.md AS-5, D-AS6, D-AS14): the office's scan marks the four
 * application steps done, and nothing else.
 */
const PERMISSIONS = APPLICATION_RELEASE_ORDER.map((purpose) => ({
  id: `${purpose}-1`, purpose, accepted_at: "2026-11-30T10:00:00Z", revokes: null,
}));

/** Added at the desk, Part 1 and permissions done, the form never sent — then the paper is uploaded. */
const atTheDesk = (over: Partial<HiringChecklistInputs> = {}): HiringChecklistInputs => ({
  invitedAt: "2026-11-30T09:00:00Z",
  intake: { v2: true, completedAt: "2026-11-30T09:30:00Z" },
  authorizations: PERMISSIONS,
  releasesCompletedAt: "2026-11-30T09:40:00Z",
  phases: { applicationSentAt: null, reviewRequestedAt: null, approvedAt: null, signingOpenedAt: null, submittedAt: null },
  ...over,
});

const stateOf = (input: HiringChecklistInputs, key: HiringStepKey) =>
  hiringChecklist(input).steps.find((s) => s.key === key)?.state;

const APPLICATION_STEPS: HiringStepKey[] = ["application_sent", "application_filled", "office_approved", "application_signed"];

describe("the signed paper application (AS-5, D-AS14)", () => {
  it("leaves every application step open until the scan is recorded", () => {
    for (const key of APPLICATION_STEPS) expect(stateOf(atTheDesk(), key), key).not.toBe("done");
  });

  it("marks the form sent, filled, approved and signed once the office records the scan", () => {
    const paper = atTheDesk({ paperApplicationAt: "2026-11-30T10:00:00Z" });
    for (const key of APPLICATION_STEPS) expect(stateOf(paper, key), key).toBe("done");
  });

  it("does not stand in for the previous-employer investigation — a scan declares no employer the queue can count", () => {
    const paper = atTheDesk({ paperApplicationAt: "2026-11-30T10:00:00Z", investigation: { outstanding: 0, awaiting: 0 } });
    expect(stateOf(paper, "employment_investigation")).not.toBe("done");
  });

  it("marks nothing outside the application: the screening steps still wait for their own records", () => {
    const paper = atTheDesk({ paperApplicationAt: "2026-11-30T10:00:00Z" });
    for (const key of ["mvr", "drug_test", "clearinghouse", "road_test", "handbook"] as HiringStepKey[]) {
      expect(stateOf(paper, key), key).not.toBe("done");
    }
  });
});

describe("the date written on the paper", () => {
  it("is refused after today and below the digit-slip floor, and accepted otherwise", () => {
    expect(paperApplicationDateIssue("2026-12-01", "2026-11-30")).toMatch(/after today/);
    expect(paperApplicationDateIssue("1026-11-30", "2026-11-30")).toMatch(/mistyped/);
    expect(paperApplicationDateIssue("2026-11-30", "2026-11-30")).toBeNull();
  });
});
