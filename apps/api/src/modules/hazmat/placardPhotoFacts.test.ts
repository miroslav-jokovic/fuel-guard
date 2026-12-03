import { describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";

const reader = vi.hoisted(() => ({ driverScanOfRead: vi.fn(async (_a: unknown, _o: string, readId: string) => (readId === "read-gone" ? null : { photoIds: [`ph-${readId}`], imageCount: 1 })) }));
const loads = vi.hoisted(() => ({ stopReadContext: vi.fn(async (_a: unknown, _o: string, ids: string[]) => ({ stopId: `stop-of-${ids[0]}` })) }));
vi.mock("../document-reading/index.js", () => reader);
vi.mock("../loads/index.js", () => loads);
const { placardPhotoFacts } = await import("./placardPhotoFacts.js");

const ORG = "org-1";
const runs = [
  { load_id: "hz-1", verdict: { placards: { required: [{ placard: "FLAMMABLE" }] } }, created_at: "2026-12-03T11:00:00Z" },
  { load_id: "hz-1", verdict: { placards: { required: [] } }, created_at: "2026-12-03T10:00:00Z" },
  { load_id: "hz-2", verdict: { placards: { required: [] } }, created_at: "2026-12-03T10:00:00Z" },
];

describe("placardPhotoFacts (D-LW16)", () => {
  it("names the scanned stop and reads the newest run's placards, org-scoped", async () => {
    const rec = createSupabaseRecorder({ tables: { hazmat_runs: runs } });
    const facts = await placardPhotoFacts(rec.client, ORG, [
      { id: "hz-1", status: "cleared", source_read_id: "read-1" },
      { id: "hz-2", status: "cleared", source_read_id: null },
      { id: "hz-3", status: "needs_review", source_read_id: "read-3" },
    ]);
    expect(facts.get("hz-1")).toEqual({ placardStopId: "stop-of-ph-read-1", placardsRequired: true });
    expect(facts.get("hz-2")).toEqual({ placardStopId: null, placardsRequired: false });
    expect(facts.get("hz-3")).toEqual({ placardStopId: "stop-of-ph-read-3", placardsRequired: null });
    expectOrgScoped(rec, ORG);
  });

  it("answers no stop when the join breaks, so no photo is asked for", async () => {
    const rec = createSupabaseRecorder({ tables: { hazmat_runs: [] } });
    loads.stopReadContext.mockRejectedValueOnce(new Error("down"));
    const facts = await placardPhotoFacts(rec.client, ORG, [
      { id: "a", status: "submitted", source_read_id: "read-gone" },
      { id: "b", status: "submitted", source_read_id: "read-b" },
    ]);
    expect(facts.get("a")?.placardStopId).toBeNull();
    expect(facts.get("b")?.placardStopId).toBeNull();
  });
});
