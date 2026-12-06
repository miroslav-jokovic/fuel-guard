import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type RecordedQuery } from "../../../testing/supabaseRecorder.js";
import { searchLoads } from "./search.js";

/**
 * The palette's load lookup (D-SB8). It reads with the service role, so what it must hold on its
 * own: the org filter, a term that cannot carry PostgREST syntax into the pattern, a capped answer,
 * and no query at all for a term too short to mean one load. Since D-SB10 it also asks for the number
 * typed exactly, so that load leads even when five newer loads merely contain it.
 */
const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const L1 = "11111111-2222-4333-8444-000000000001";
const load = (n: number, ref: string) => ({
  id: `11111111-2222-4333-8444-00000000000${n}`,
  ref,
  customer_name: "ACME FOODS",
  drivers: [{ full_name: "Ana Petrovic" }],
});

const recorder = () =>
  createSupabaseRecorder({
    tables: {
      loads: [{ id: L1, ref: "L104233", status: "in_transit", customer_name: "ACME FOODS", drivers: [{ full_name: "Ana Petrovic" }] }],
    },
  });

const ilikeOf = (q: RecordedQuery) => q.ops.find((o) => o.method === "ilike")?.args;
const op = (q: RecordedQuery, method: string) => q.ops.find((o) => o.method === method)?.args;

describe("searchLoads", () => {
  it("finds loads by number inside the caller's org, newest first, five at most", async () => {
    const rec = recorder();
    const hits = await searchLoads(rec.client, ORG, " 1042 ");
    // Both reads return the fixture's one row; it is listed once.
    expect(hits).toEqual([{ id: L1, ref: "L104233", customer_name: "ACME FOODS", driver_name: "Ana Petrovic" }]);
    expectOrgScoped(rec, ORG);
    expect(rec.queries.map(ilikeOf)).toEqual([
      ["ref", "1042"],
      ["ref", "%1042%"],
    ]);
    for (const q of rec.queries) {
      expect(op(q, "order")).toEqual(["created_at", { ascending: false }]);
      expect(op(q, "limit")).toEqual([5]);
    }
  });

  it("puts the load whose number is the term first, even behind five newer loads that contain it", async () => {
    const newer = [1, 2, 3, 4, 5].map((n) => load(n, `551${n}0`));
    const exact = load(9, "5512");
    const rec = createSupabaseRecorder({
      tables: { loads: (q) => (ilikeOf(q)?.[1] === "5512" ? [exact] : newer) },
    });
    const hits = await searchLoads(rec.client, ORG, "5512");
    expect(hits.map((h) => h.ref)).toEqual(["5512", "55110", "55120", "55130", "55140"]);
  });

  it("keeps PostgREST and LIKE syntax out of the pattern", async () => {
    const rec = recorder();
    await searchLoads(rec.client, ORG, "10%_4,2)");
    expect(rec.queries.map(ilikeOf)).toEqual([
      ["ref", "10 4 2"],
      ["ref", "%10 4 2%"],
    ]);
  });

  it("asks nothing for a term too short to name one load", async () => {
    const rec = recorder();
    expect(await searchLoads(rec.client, ORG, " 7 ")).toEqual([]);
    expect(await searchLoads(rec.client, ORG, "%%")).toEqual([]);
    expect(rec.queries).toHaveLength(0);
  });
});
