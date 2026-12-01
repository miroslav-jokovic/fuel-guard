import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../testing/postgrestFixture.js";
import { applicantActivity } from "./applicantActivity.js";

/**
 * The applicant's activity timeline: when they were added, and when their link was first SENT
 * (ADD-AND-SEND-PLAN.md AS-6, Q-AS2, 0679).
 *
 * Before 0679 an applicant added at the desk and sent parts days later had one line, "Added to the
 * applicant board", and no line for the send at all. The send's time now has its own column, and the
 * timeline reads it — never the audit log, which is evidence and not a read model.
 */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const OTHER_ORG = "9f8e7d6c-5b4a-4392-8180-7f6e5d4c3b2a";
const DRIVER = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";

const invitation = (over: Record<string, unknown>) => ({
  id: "11111111-2222-4333-8444-555555555555", org_id: ORG, driver_id: DRIVER,
  created_at: "2026-11-28T10:00:00Z", created_by: null, intake_completed_at: null, application_sent_at: null,
  review_requested_at: null, approved_at: null, submitted_at: null, revoked_at: null,
  ...over,
});

const timeline = async (rows: Array<Record<string, unknown>>) => {
  const rec = createSupabaseRecorder({ tables: { application_invitations: postgrestFixture(rows) } });
  const items = await applicantActivity(rec.client, ORG, DRIVER);
  return { rec, texts: items.map((i) => `${i.at} ${i.text}`) };
};

describe("applicant activity: added, then sent (AS-6)", () => {
  it("an applicant added and sent later has both lines, each at its own time", async () => {
    const { rec, texts } = await timeline([
      invitation({ requested_parts: ["part1"], parts_sent_at: "2026-11-30T15:00:00Z" }),
    ]);
    expect(texts).toContain("2026-11-28T10:00:00Z Added to the applicant board");
    expect(texts).toContain("2026-11-30T15:00:00Z Was sent the application link");
    expectOrgScoped(rec, ORG);
  });

  it("an applicant only added has no send line", async () => {
    const { texts } = await timeline([invitation({ requested_parts: [], parts_sent_at: null })]);
    expect(texts.some((t) => t.includes("Was sent the application link"))).toBe(false);
  });

  it("a full link is one line, 'Invited to apply', not a second send line", async () => {
    const { texts } = await timeline([invitation({ requested_parts: null, parts_sent_at: "2026-11-28T10:00:00Z" })]);
    expect(texts).toEqual(["2026-11-28T10:00:00Z Invited to apply"]);
  });

  it("never reads another carrier's invitation", async () => {
    const { texts } = await timeline([
      invitation({ org_id: OTHER_ORG, requested_parts: ["part1"], parts_sent_at: "2026-11-30T15:00:00Z" }),
    ]);
    expect(texts).toEqual([]);
  });
});
