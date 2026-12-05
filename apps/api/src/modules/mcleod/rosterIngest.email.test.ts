import { describe, it, expect } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { ingestDrivers } from "./rosterIngest.js";

/**
 * The per-field email claim (0724, D-ORC114), the driver's version of 0286's inspection date.
 *
 * McLeod's email comes out of a char(28) column (`name_of_spouse`), so the office corrects cut-off
 * addresses in 360. Before 0724 the next sweep wrote the cut-off one back. Claiming the whole row to
 * 'manual' would have stopped that and also stopped McLeod refreshing the licence and medical card,
 * which is why the claim is one column — and why the second test matters as much as the first.
 *
 * Synthetic addresses only (public repo).
 */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const driver = (over: Record<string, unknown> = {}) => ({
  id: "d-1", org_id: ORG, status: "active", identity_source: "mcleod",
  cdl_number: "S123456789", full_name: "Angel Cora", mcleod_driver_id: "D0001",
  archived_at: null, email: null, email_source: null, ...over,
});
const fromMcLeod = {
  external_id: "D0001", company_id: "TMS", cdl_number: "S123456789", first_name: "Angel", last_name: "Cora",
  cdl_expires_at: "2030-01-01", email: "cut-off-address@gmail.co",
};
const sweep = async (row: Record<string, unknown>) => {
  const rec = createSupabaseRecorder({ tables: { drivers: [driver(row)] } });
  const r = await ingestDrivers(rec.client, ORG, [fromMcLeod], "identity");
  return { rec, r, patch: rec.writtenRows("drivers")[0] as Record<string, unknown> | undefined };
};

describe("an email the office typed (D-ORC114)", () => {
  it("is never overwritten by the McLeod sweep", async () => {
    const { patch, r } = await sweep({ email: "whole.address@example.com", email_source: "manual" });
    expect(r.updated).toBe(1);
    expect(patch).not.toHaveProperty("email");
    expect(patch).not.toHaveProperty("email_source");
  });

  it("costs only the email: McLeod still refreshes the licence on the same row", async () => {
    const { patch, rec } = await sweep({ email: "whole.address@example.com", email_source: "manual" });
    expect(patch).toMatchObject({ cdl_expires_at: "2030-01-01", identity_source: "mcleod" });
    expectOrgScoped(rec, ORG);
  });

  it("is filled from McLeod when 360 has none, and the row records McLeod wrote it", async () => {
    const { patch } = await sweep({ email: null, email_source: "manual" });
    expect(patch).toMatchObject({ email: "cut-off-address@gmail.co", email_source: "mcleod" });
  });

  it("a McLeod-written or pre-0724 email is refreshed as before, stamped 'mcleod'", async () => {
    for (const email_source of ["mcleod", null]) {
      const { patch } = await sweep({ email: "old@example.com", email_source });
      expect(patch).toMatchObject({ email: "cut-off-address@gmail.co", email_source: "mcleod" });
    }
  });
});
