import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";

/**
 * D-LW15 inside D6: a dispatcher approves ONLY placards a driver's scan proposed, ONLY on their own load. Every
 * office-made record keeps D6 — the dispatcher who wrote it never clears it.
 */
const approver = vi.hoisted(() => ({ placardApproverFor: vi.fn(async () => "user-disp") }));
vi.mock("../loads/index.js", () => approver);
const { mayApproveHazmatRecord } = await import("./proposalApprover.js");

const ORG = "org-1";
const world = (rows: Record<string, unknown>[]) => createSupabaseRecorder({ tables: { hazmat_loads: (q) => rows.filter((r) => q.filters().some((f) => f.col === "id" && f.val === r.id)) } });
const scan = { id: "hz-1", source_read_id: "read-1", supersedes_load_id: null, load_id: "load-1" };
const office = { id: "hz-2", source_read_id: null, supersedes_load_id: null, load_id: "load-1" };
const correction = { id: "hz-3", source_read_id: null, supersedes_load_id: "hz-1", load_id: "load-1" };

beforeEach(() => approver.placardApproverFor.mockClear());

describe("mayApproveHazmatRecord", () => {
  it("lets every HazmatGuard reviewer approve anything, without asking who dispatches", async () => {
    expect(await mayApproveHazmatRecord(world([office]).client, ORG, "u", "safety_manager", "hz-2")).toBe(true);
    expect(approver.placardApproverFor).not.toHaveBeenCalled();
  });

  it("lets the load's dispatcher approve a scan-proposed record and a correction of one", async () => {
    const rec = world([scan, correction]);
    expect(await mayApproveHazmatRecord(rec.client, ORG, "user-disp", "dispatcher", "hz-1")).toBe(true);
    expect(await mayApproveHazmatRecord(rec.client, ORG, "user-disp", "dispatcher", "hz-3")).toBe(true);
    expect(approver.placardApproverFor).toHaveBeenCalledWith(rec.client, ORG, "load-1");
    expectOrgScoped(rec, ORG);
  });

  it("keeps D6 for an office-made record, and refuses another dispatcher or an unlinked record", async () => {
    expect(await mayApproveHazmatRecord(world([office]).client, ORG, "user-disp", "dispatcher", "hz-2")).toBe(false);
    expect(await mayApproveHazmatRecord(world([scan]).client, ORG, "user-other", "dispatcher", "hz-1")).toBe(false);
    expect(await mayApproveHazmatRecord(world([{ ...scan, load_id: null }]).client, ORG, "user-disp", "dispatcher", "hz-1")).toBe(false);
    expect(await mayApproveHazmatRecord(world([]).client, ORG, "user-disp", "dispatcher", "hz-9")).toBe(false);
  });
});
