import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { testEnv } from "../../testing/testEnv.js";

/**
 * LOAD-WIZARD-PLAN W1: a driver's stop document reaches the reader. What this can get wrong that nothing
 * else catches: reading a stop of another carrier (the job runs on the service role, which bypasses RLS),
 * pages assembled in an order other than the driver's, a trailer or seal photo sent to a document reader,
 * one photo posted twice read as two pages, and a page the reader refuses retried for ever.
 */
const reader = vi.hoisted(() => ({
  intakeDriverScan: vi.fn(),
  senderAssemblyFor: vi.fn(),
  requestRead: vi.fn(),
  readDispatcher: vi.fn(() => async () => undefined),
}));
// The reader's primitives are mocked where `readDriverPages` (the shared driver-page step, W5) imports them, and the
// module's index hands out the real step — so these tests still pin the stop path end to end.
vi.mock("../document-reading/intake/driverScan.js", () => ({ intakeDriverScan: reader.intakeDriverScan }));
vi.mock("../document-reading/read/assemblies.js", () => ({ senderAssemblyFor: reader.senderAssemblyFor }));
vi.mock("../document-reading/read/requests.js", () => ({ requestRead: reader.requestRead }));
vi.mock("../document-reading/dispatch.js", () => ({ readDispatcher: reader.readDispatcher }));
vi.mock("../document-reading/index.js", async () => ({ readDriverPages: (await import("../document-reading/intake/driverPages.js")).readDriverPages }));
const queue = vi.hoisted(() => ({ dispatchJob: vi.fn(async () => ({ jobId: "job-1" })) }));
vi.mock("../../queue/dispatch.js", () => queue);

const { dispatchStopDocumentReads, documentSlotsPosted, runStopDocumentRead, stopDocumentReadKey } = await import("./stopDocumentRead.js");

const ORG = "org-1";
const STOP = "stop-1";
const USER = "user-1";
const env = testEnv();

function world(photos: { id: string; storage_path: string; driver_id?: string | null }[], download?: () => unknown) {
  return createSupabaseRecorder({
    tables: { load_stop_photos: photos.map((p) => ({ driver_id: "driver-1", ...p })) },
    storage: { download: download ?? (() => ({ data: new Blob([new Uint8Array([1, 2, 3])]), error: null })) },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  reader.senderAssemblyFor.mockResolvedValue({ assemblyId: "asm-1", pageCount: 2 });
  reader.requestRead.mockResolvedValue({ readId: "read-1", reused: false });
});

describe("dispatchStopDocumentReads", () => {
  it("queues one read per document slot posted, and none for a trailer, seal or damage photo", async () => {
    const posted = [
      { id: "p1", slot: "bol" },
      { id: "p2", slot: "trailer" },
      { id: "p3", slot: "bol" },
      { id: "p4", slot: "seal" },
    ];
    expect(await dispatchStopDocumentReads({} as never, env, ORG, STOP, posted, USER)).toBe(1);
    expect(queue.dispatchJob).toHaveBeenCalledTimes(1);
    expect(queue.dispatchJob).toHaveBeenCalledWith(expect.anything(), env, "stop_document_read", {
      orgId: ORG,
      payload: { stopId: STOP, slot: "bol", requestedBy: USER },
      dedupKey: stopDocumentReadKey(STOP, "bol", ["p1", "p3"]),
      requestedBy: USER,
    });
    expect(await dispatchStopDocumentReads({} as never, env, ORG, STOP, [{ id: "p2", slot: "trailer" }], USER)).toBe(0);
  });

  it("keys a replay of the same photos as the same job, and a late page as a new one", () => {
    expect(stopDocumentReadKey(STOP, "bol", ["p1", "p3"])).toBe(stopDocumentReadKey(STOP, "bol", ["p3", "p1"]));
    expect(stopDocumentReadKey(STOP, "bol", ["p1", "p3", "p5"])).not.toBe(stopDocumentReadKey(STOP, "bol", ["p1", "p3"]));
    expect(stopDocumentReadKey("stop-2", "bol", ["p1"])).not.toBe(stopDocumentReadKey(STOP, "bol", ["p1"]));
  });

  it("groups posted photo ids by document slot", () => {
    expect([...documentSlotsPosted([{ id: "a", slot: "bol" }, { id: "b", slot: "other" }])]).toEqual([["bol", ["a"]]]);
  });
});

describe("runStopDocumentRead", () => {
  it("files every page of the stop slot in capture order, assembles them as one document and requests its read", async () => {
    const rec = world([
      { id: "p1", storage_path: `${ORG}/d/1.jpg` },
      { id: "p2", storage_path: `${ORG}/d/2.jpg` },
    ]);
    reader.intakeDriverScan.mockResolvedValueOnce({ ok: true, sourceId: "s1" }).mockResolvedValueOnce({ ok: true, sourceId: "s2" });

    expect(await runStopDocumentRead(rec.client, env, ORG, { stopId: STOP, slot: "bol", requestedBy: USER })).toEqual({
      outcome: "read_requested", stopId: STOP, slot: "bol", assemblyId: "asm-1", readId: "read-1", pages: 2, reused: false,
    });

    const q = rec.forTable("load_stop_photos")[0]!;
    expect(q.filters()).toEqual(expect.arrayContaining([{ col: "stop_id", val: STOP }, { col: "slot", val: "bol" }]));
    expect(rec.storageCalls().map((c) => [c.bucket, c.fn, c.args[0]])).toEqual([
      ["load-photos", "download", `${ORG}/d/1.jpg`],
      ["load-photos", "download", `${ORG}/d/2.jpg`],
    ]);
    expect(reader.intakeDriverScan.mock.calls.map((c) => c[2].photoId)).toEqual(["p1", "p2"]);
    expect(reader.intakeDriverScan.mock.calls[0]![2]).toMatchObject({ driverId: "driver-1", requestedBy: USER });
    expect(reader.senderAssemblyFor).toHaveBeenCalledWith(rec.client, ORG, USER, ["s1", "s2"]);
    expect(reader.requestRead).toHaveBeenCalledWith(rec.client, ORG, USER, { kind: "assembly", id: "asm-1" }, "shipping_document", expect.any(Function), { reuseDone: true });
    expectOrgScoped(rec, ORG);
  });

  it("reads one photo posted twice under two ids as one page", async () => {
    const rec = world([{ id: "p1", storage_path: "a" }, { id: "p2", storage_path: "b" }]);
    reader.intakeDriverScan.mockResolvedValue({ ok: true, sourceId: "same" });
    await runStopDocumentRead(rec.client, env, ORG, { stopId: STOP, slot: "bol", requestedBy: USER });
    expect(reader.senderAssemblyFor).toHaveBeenCalledWith(rec.client, ORG, USER, ["same"]);
  });

  it("returns a refused page as a result and requests no read, so the queue does not retry it", async () => {
    const rec = world([{ id: "p1", storage_path: "a" }, { id: "p2", storage_path: "b" }]);
    reader.intakeDriverScan.mockResolvedValueOnce({ ok: false, refusal: "too_small", error: "x" });
    expect(await runStopDocumentRead(rec.client, env, ORG, { stopId: STOP, slot: "bol", requestedBy: USER })).toEqual({
      outcome: "refused", stopId: STOP, slot: "bol", photoId: "p1", refusal: "too_small",
    });
    expect(reader.intakeDriverScan).toHaveBeenCalledTimes(1);
    expect(reader.requestRead).not.toHaveBeenCalled();
  });

  it("answers no_pages for a slot with no photos, touching no storage", async () => {
    const rec = world([]);
    expect(await runStopDocumentRead(rec.client, env, ORG, { stopId: STOP, slot: "bol", requestedBy: USER })).toEqual({ outcome: "no_pages", stopId: STOP, slot: "bol" });
    expect(rec.storageCalls()).toEqual([]);
  });

  it("throws on a Storage failure and on a failed assembly write, so the queue retries; an invalid assembly is a result", async () => {
    const down = world([{ id: "p1", storage_path: "a" }], () => ({ data: null, error: { message: "connection reset" } }));
    await expect(runStopDocumentRead(down.client, env, ORG, { stopId: STOP, slot: "bol", requestedBy: USER })).rejects.toThrow(/connection reset/);

    reader.intakeDriverScan.mockResolvedValue({ ok: true, sourceId: "s1" });
    reader.senderAssemblyFor.mockResolvedValueOnce({ code: "insert_failed", error: "db down" });
    await expect(runStopDocumentRead(world([{ id: "p1", storage_path: "a" }]).client, env, ORG, { stopId: STOP, slot: "bol", requestedBy: USER })).rejects.toThrow(/db down/);

    reader.senderAssemblyFor.mockResolvedValueOnce({ code: "invalid_assembly", error: "too many pages" });
    expect(await runStopDocumentRead(world([{ id: "p1", storage_path: "a" }]).client, env, ORG, { stopId: STOP, slot: "bol", requestedBy: USER })).toMatchObject({
      outcome: "not_read", code: "invalid_assembly",
    });
  });
});

describe("recordDeclaredPages — W7a (0706)", () => {
  it("writes each document page's declared count, org-scoped, and nothing for a photo of a thing", async () => {
    const { recordDeclaredPages } = await import("./stopDocumentRead.js");
    const rec = world([{ id: "p1", storage_path: "a" }, { id: "p2", storage_path: "b" }, { id: "p3", storage_path: "c" }]);
    await recordDeclaredPages(rec.client, ORG, [
      { id: "p1", slot: "bol", declared_pages: 2 },
      { id: "p2", slot: "bol", declared_pages: 2 },
      { id: "p3", slot: "trailer", declared_pages: 5 },
    ]);
    const updates = rec.queries.filter((q) => q.table === "load_stop_photos" && q.write?.method === "update");
    expect(updates).toHaveLength(1);
    expect(updates[0]!.write!.payload).toEqual({ declared_pages: 2 });
    expect(updates[0]!.filters()).toContainEqual({ col: "id", val: ["p1", "p2"] });
    expectOrgScoped(rec, ORG);
  });

  it("writes nothing when no page carries a count (an older build)", async () => {
    const { recordDeclaredPages } = await import("./stopDocumentRead.js");
    const rec = world([]);
    await recordDeclaredPages(rec.client, ORG, [{ id: "p1", slot: "bol" }]);
    expect(rec.queries.filter((q) => q.write)).toHaveLength(0);
  });
});

