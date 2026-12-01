import { describe, expect, it } from "vitest";
import { APPLICATION_RELEASE_ORDER } from "./applicationIntake.js";
import { hiringChecklist } from "./hiringChecklist.js";
import type { HiringChecklistInputs } from "./hiringChecklistInputs.js";
import { hiringStepHow, withHow } from "./hiringStepHow.js";

/**
 * "On the link" or "In the office" for a finished step (ADD-AND-SEND-PLAN.md §4.5, AS-6). Every answer is read
 * from the evidence the fold reads for "done" — these tests set that evidence one way, then the other.
 */
const perms = (method: (i: number) => string) =>
  APPLICATION_RELEASE_ORDER.map((purpose, i) => ({
    id: `a${i}`, purpose, accepted_at: `2026-11-2${i}T10:00:00Z`, revokes: null, method: method(i),
  }));

describe("hiringStepHow (AS-6)", () => {
  it("permissions: all e-signed is the link, all on paper the office, a mix is both — dated by the last", () => {
    expect(hiringStepHow("permissions_signed", { authorizations: perms(() => "esign") })).toMatchObject({
      via: "link", at: `2026-11-2${APPLICATION_RELEASE_ORDER.length - 1}T10:00:00Z`,
    });
    expect(hiringStepHow("permissions_signed", { authorizations: perms(() => "wet_signature") })?.via).toBe("office");
    expect(hiringStepHow("permissions_signed", { authorizations: perms((i) => (i === 0 ? "wet_signature" : "esign")) })?.via).toBe("both");
  });

  it("permissions: a row read without its method is the applicant's e-signature, never guessed as paper", () => {
    const rows = perms(() => "esign").map(({ method: _m, ...r }) => r);
    expect(hiringStepHow("permissions_signed", { authorizations: rows })?.via).toBe("link");
  });

  it("permissions not all signed say nothing", () => {
    expect(hiringStepHow("permissions_signed", { authorizations: perms(() => "esign").slice(1) })).toBeNull();
  });

  it("the application on paper is the office, at the scan; on the link, at the applicant's own stamps", () => {
    const paper: HiringChecklistInputs = { paperApplicationAt: "2026-11-30T09:00:00Z" };
    expect(hiringStepHow("application_filled", paper)).toMatchObject({ via: "office", at: "2026-11-30T09:00:00Z" });
    expect(hiringStepHow("application_signed", paper)).toMatchObject({ via: "office", at: "2026-11-30T09:00:00Z" });
    const link: HiringChecklistInputs = {
      phases: { applicationSentAt: "a", reviewRequestedAt: "2026-11-10T00:00:00Z", approvedAt: "b", signingOpenedAt: "c", submittedAt: "2026-11-12T00:00:00Z" },
    };
    expect(hiringStepHow("application_filled", link)).toMatchObject({ via: "link", at: "2026-11-10T00:00:00Z" });
    expect(hiringStepHow("application_signed", link)).toMatchObject({ via: "link", at: "2026-11-12T00:00:00Z" });
  });

  it("the handbook and the videos read who recorded them", () => {
    expect(hiringStepHow("handbook", { handbookRecord: { at: "t1", onPaper: true } })).toMatchObject({ via: "office", at: "t1" });
    expect(hiringStepHow("handbook", { handbookRecord: { at: "t2", onPaper: false } })).toMatchObject({ via: "link", at: "t2" });
    const videos = (inOffice: boolean) => ({ orientationVideos: { required: ["v"], attested: ["v"], sentAt: null, lastAttestation: { at: "t3", inOffice } } });
    expect(hiringStepHow("orientation_videos", videos(true))?.via).toBe("office");
    expect(hiringStepHow("orientation_videos", videos(false))?.via).toBe("link");
  });

  it("names the office user who did the office half, and never anyone for the link", () => {
    expect(hiringStepHow("application_filled", { paperApplicationAt: "t", paperApplicationBy: "u-1" })?.byUserId).toBe("u-1");
    expect(hiringStepHow("handbook", { handbookRecord: { at: "t", onPaper: true, by: "u-2" } })?.byUserId).toBe("u-2");
    expect(hiringStepHow("handbook", { handbookRecord: { at: "t", onPaper: false, by: "u-2" } })?.byUserId).toBeUndefined();
    const v = (inOffice: boolean) => ({ orientationVideos: { required: ["v"], attested: ["v"], sentAt: null, lastAttestation: { at: "t", inOffice, by: inOffice ? "u-3" : null } } });
    expect(hiringStepHow("orientation_videos", v(true))?.byUserId).toBe("u-3");
    expect(hiringStepHow("orientation_videos", v(false))?.byUserId).toBeUndefined();
    const mixed = perms((i) => (i === 0 ? "wet_signature" : "esign")).map((r, i) => ({ ...r, recorded_by: i === 0 ? "u-4" : null }));
    expect(hiringStepHow("permissions_signed", { authorizations: mixed })?.byUserId).toBe("u-4");
  });

  it("Part 1 is always the link (D-AS15), and office-only steps say nothing", () => {
    expect(hiringStepHow("intake_completed", { intake: { v2: true, completedAt: "t4" } })).toMatchObject({ via: "link", at: "t4" });
    expect(hiringStepHow("office_approved", { paperApplicationAt: "t5" })).toBeNull();
    expect(hiringStepHow("mvr", {})).toBeNull();
  });

  it("withHow speaks only for DONE steps, so no row says 'On the link' beside 'Waiting on them'", () => {
    const inputs: HiringChecklistInputs = { invitedAt: "t0", intake: { v2: true, completedAt: null }, paperApplicationAt: "2026-11-30T09:00:00Z" };
    const out = withHow(hiringChecklist(inputs), inputs);
    expect(out.how.application_filled).toMatchObject({ via: "office", at: "2026-11-30T09:00:00Z" });
    expect(out.how.intake_completed).toBeUndefined();
    for (const key of Object.keys(out.how)) {
      expect(out.steps.find((s) => s.key === key)?.state, key).toBe("done");
    }
  });
});
