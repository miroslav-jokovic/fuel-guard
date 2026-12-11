import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";
import { postgrestFixture } from "../../../testing/postgrestFixture.js";
import { readCompletedOrdersForCases } from "./caseReads.js";

// RW-R5 slice 1 (lane R): the completed 360 order that closes a breakdown case (0774), org-scoped. Fixtures invented.
const ORG = "00000000-0000-4000-8000-0000000000b1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const CASE = "00000000-0000-4000-8000-0000000000c1";
const row = (id: string, o: Record<string, unknown> = {}) => ({ id, org_id: ORG, breakdown_id: CASE, status: "completed", closed_at: "2026-12-10T10:00:00.000Z", ...o });

describe("readCompletedOrdersForCases (RW-R5 slice 1)", () => {
  it("per case, its newest completed order; only this org's, only completed", async () => {
    const rec = createSupabaseRecorder({ tables: { repair_work_orders: postgrestFixture([
      row("wo-old", { closed_at: "2026-12-09T10:00:00.000Z" }),
      row("wo-new", { closed_at: "2026-12-11T10:00:00.000Z" }),
      row("wo-approved", { status: "approved", closed_at: null }),
      row("wo-theirs", { org_id: OTHER, closed_at: "2026-12-12T10:00:00.000Z" }),
    ]) } });
    expect(await readCompletedOrdersForCases(rec.client, ORG, [CASE])).toEqual(new Map([[CASE, "wo-new"]]));
    expectOrgScoped(rec, ORG);
  });

  it("asks nothing for no cases", async () => {
    const rec = createSupabaseRecorder({ tables: {} });
    expect((await readCompletedOrdersForCases(rec.client, ORG, [])).size).toBe(0);
    expect(rec.queries).toEqual([]);
  });
});
