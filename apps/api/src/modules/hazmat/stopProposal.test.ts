import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { testEnv } from "../../testing/testEnv.js";

/**
 * LOAD-WIZARD-PLAN W6b: an accepted stop BOL read becomes the HazmatGuard record a person approves. What this can get
 * wrong that nothing else catches: a second record for one read when the job replays, a record that skips the
 * engine run (and so the reviewer push), a re-run started on a record that already has one, a proposal written
 * without the read that makes it wait for a person, and a dispatch load taken from the record that holds it.
 */
const decision = vi.hoisted(() => ({ next: { kind: "propose", engineLines: [{ hmtRef: "UN1203-gasoline#II" }], equipmentType: "van" } as unknown }));
vi.mock("@silvicom/shared", async (orig) => ({ ...(await orig<object>()), stopPlacardDecision: () => decision.next }));
const records = vi.hoisted(() => ({
  createLoad: vi.fn(async () => ({ id: "x" })),
  linkDispatchLoad: vi.fn(async () => ({ linked: "x", unlinked: null })),
  transitionLoad: vi.fn(async () => ({ to: "submitted" })),
}));
vi.mock("./hazmatLoads.js", () => records);
const analysis = vi.hoisted(() => ({ startManualAnalysis: vi.fn(() => ({ runId: "run-1" })) }));
vi.mock("./hazmatAnalysis.js", () => analysis);
const messaging = vi.hoisted(() => ({ loginForDriver: vi.fn(async () => "user-drv"), notify: vi.fn(async () => null) }));
vi.mock("../messaging/index.js", () => messaging);
const approver = vi.hoisted(() => ({ placardApproverFor: vi.fn(async (): Promise<string | null> => "user-disp") }));
vi.mock("../loads/index.js", () => approver);

const { proposalIdFor, proposeStopPlacards } = await import("./stopProposal.js");

const ORG = "org-1";
const READ = "read-1";
const env = testEnv();
const input = {
  readId: READ, status: "done", result: {}, evidence: [], verdict: { kind: "accepted" as const },
  loadId: "load-1", vehicleId: "veh-1", trailerId: "tr-1", driverId: "drv-1", plannedPickupAt: null,
};
const world = (row: Record<string, unknown> | null) =>
  createSupabaseRecorder({
    tables: {
      hazmat_loads: row ? [{ id: proposalIdFor(READ), org_id: ORG, ...row }] : [],
      trailers: [{ id: "tr-1", org_id: ORG, trailer_type: "dry_van", cargo_capacity_gal: null, cargo_compartments: null }],
    },
  });

beforeEach(() => {
  vi.clearAllMocks();
  decision.next = { kind: "propose", engineLines: [{ hmtRef: "UN1203-gasoline#II" }], equipmentType: "van" };
});

describe("proposalIdFor", () => {
  it("names the same record for the same read, a different one for another, in UUID shape", () => {
    expect(proposalIdFor(READ)).toBe(proposalIdFor(READ));
    expect(proposalIdFor(READ)).not.toBe(proposalIdFor("read-2"));
    expect(proposalIdFor(READ)).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("proposeStopPlacards", () => {
  it("writes the record with its read and the engine's lines, links the load, submits it and starts its run", async () => {
    const rec = world({ status: "draft", load_id: null });
    const out = await proposeStopPlacards(rec.client, env, ORG, input);
    const id = proposalIdFor(READ);
    expect(records.createLoad).toHaveBeenCalledWith(rec.client, ORG, "user-drv", expect.objectContaining({
      id, vehicleId: "veh-1", trailerId: "tr-1", driverId: "drv-1", declaredLines: [{ hmtRef: "UN1203-gasoline#II" }],
    }), { sourceReadId: READ });
    expect(records.linkDispatchLoad).toHaveBeenCalledWith(rec.client, ORG, id, "load-1");
    expect(records.transitionLoad).toHaveBeenCalledWith(rec.client, ORG, id, "submit");
    expect(analysis.startManualAnalysis).toHaveBeenCalledWith(rec.client, ORG, id, env);
    expect(out).toEqual({ outcome: "proposed", hazmatLoadId: id, status: "submitted", linked: true, runId: "run-1" });
    expectOrgScoped(rec, ORG);
  });

  it("on a replay finds its record and does only what is undone — no second link, submit or run", async () => {
    const rec = world({ status: "needs_review", load_id: "load-1" });
    const out = await proposeStopPlacards(rec.client, env, ORG, input);
    expect(records.linkDispatchLoad).not.toHaveBeenCalled();
    expect(records.transitionLoad).not.toHaveBeenCalled();
    expect(analysis.startManualAnalysis).not.toHaveBeenCalled();
    expect(out).toMatchObject({ outcome: "proposed", status: "needs_review", linked: true, runId: null });
  });

  it("keeps the proposal in the queue unlinked when another record holds the load, and never forces it", async () => {
    records.linkDispatchLoad.mockResolvedValueOnce({ error: "held", code: "load_already_linked" } as never);
    const out = await proposeStopPlacards(world({ status: "draft", load_id: null }).client, env, ORG, input);
    expect(out).toMatchObject({ outcome: "proposed", linked: false, runId: "run-1" });
  });

  it("writes nothing when the decision is no hazmat or not proposed", async () => {
    decision.next = { kind: "no_hazmat" };
    expect(await proposeStopPlacards(world(null).client, env, ORG, input)).toEqual({ outcome: "no_hazmat" });
    decision.next = { kind: "not_proposed", why: { kind: "line_without_product", lines: [0] } };
    expect(await proposeStopPlacards(world(null).client, env, ORG, input)).toEqual({ outcome: "not_proposed", why: { kind: "line_without_product", lines: [0] } });
    expect(records.createLoad).not.toHaveBeenCalled();
  });

  it("asks the load's dispatcher to approve, once, when the proposal first runs (D-LW15)", async () => {
    await proposeStopPlacards(world({ status: "draft", load_id: null }).client, env, ORG, input);
    expect(approver.placardApproverFor).toHaveBeenCalledWith(expect.anything(), ORG, "load-1");
    expect(messaging.notify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      orgId: ORG, userId: "user-disp", category: "hazmat_review", entityId: proposalIdFor(READ),
      dedupeKey: `hazmat_placard_approver:${proposalIdFor(READ)}`,
    }));
    messaging.notify.mockClear();
    await proposeStopPlacards(world({ status: "needs_review", load_id: "load-1" }).client, env, ORG, input);
    expect(messaging.notify).not.toHaveBeenCalled();
  });

  it("asks nobody when the load has no linked dispatcher, and a failed push never fails the proposal", async () => {
    approver.placardApproverFor.mockResolvedValueOnce(null);
    await proposeStopPlacards(world({ status: "draft", load_id: null }).client, env, ORG, input);
    expect(messaging.notify).not.toHaveBeenCalled();
    messaging.notify.mockRejectedValueOnce(new Error("push down"));
    await expect(proposeStopPlacards(world({ status: "draft", load_id: null }).client, env, ORG, input)).resolves.toMatchObject({ outcome: "proposed" });
  });
});
