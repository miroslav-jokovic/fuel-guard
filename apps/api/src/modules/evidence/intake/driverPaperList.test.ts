import { describe, expect, it } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../../testing/supabaseRecorder.js";
import { driverPaperPhotoUrl, listDriverPapers } from "./driverPaperList.js";

/**
 * Safety's "Sent by drivers" list (DOC2, Q-DA4): only rows a driver's photo made; the reader's dates folded onto a
 * row once its read is done, by the same rule a scanned piece uses; the driver's chosen kind kept.
 */
const ORG = "org-1";
const A = "3f2b9c1e-8d4a-4b6f-9e21-5c7a0d1e2f34";
const ITEM = "7c7c7c7c-1111-4222-8333-444444444444";
const row = (over: Record<string, unknown> = {}) => ({
  id: ITEM, source_id: "src-photo", proposed_subject_id: A, proposed_kind: "medical_card", proposed_issued_on: null,
  proposed_expires_on: null, read_identifiers: {}, status: "pending", created_at: "2026-12-04T15:00:00Z", ...over,
});

function recorder(opts: { items: Record<string, unknown>[]; read?: Record<string, unknown> | null; driverScans?: string[] }): SupabaseRecorder {
  const scans = new Set(opts.driverScans ?? ["src-photo"]);
  return createSupabaseRecorder({
    tables: {
      file_intake_items: opts.items,
      // The recorder does not filter: answer on the ids asked for, as Postgres would.
      document_sources: (q) => {
        const asked = (q.filters().find((f) => f.col === "id")?.val ?? []) as string[];
        return { data: [asked].flat().filter((id) => scans.has(id)).map((id) => ({ id })) };
      },
      document_reads: opts.read === undefined ? [] : opts.read ? [opts.read] : [],
      document_pages: [{ original_path: "org-1/src-photo/1.png" }],
      drivers: [{ id: A, full_name: "Ann Driver" }],
    },
    storage: { createSignedUrl: async () => ({ data: { signedUrl: "https://signed/photo" }, error: null }) },
  });
}

describe("listDriverPapers (DOC2)", () => {
  it("lists a driver's photo with the reader's expiry folded on, keeping the kind the driver chose", async () => {
    const rec = recorder({
      items: [row()],
      read: { status: "done", result: { papers: [{ pageFrom: 1, pageTo: 1, kind: "cdl", title: "Medical Examiner's Certificate", expiresOn: "06/30/2028", issuedOn: "06/30/2026" }] } },
    });
    const out = await listDriverPapers(rec.client, ORG);
    expect(out.items).toEqual([
      expect.objectContaining({
        id: ITEM, driverName: "Ann Driver", kind: "medical_card", issuedOn: "2026-06-30", expiresOn: "2028-06-30",
        title: "Medical Examiner's Certificate", unread: false, reading: false, sentAt: "2026-12-04T15:00:00Z",
      }),
    ]);
    const update = rec.forTable("file_intake_items").find((q) => q.write?.method === "update")!;
    expect(update.write!.payload).toMatchObject({ proposed_expires_on: "2028-06-30", proposed_issued_on: "2026-06-30" });
    expect(update.write!.payload).not.toHaveProperty("proposed_kind");
    // Only a row still pending is folded: a decided row is never rewritten.
    expect(update.filters()).toEqual(expect.arrayContaining([{ col: "status", val: "pending" }, { col: "id", val: ITEM }]));
    expectOrgScoped(rec, ORG);
  });

  it("shows a row the reader is still on as reading, and writes nothing to it", async () => {
    const rec = recorder({ items: [row()], read: { status: "running", result: null } });
    expect((await listDriverPapers(rec.client, ORG)).items[0]).toMatchObject({ reading: true, expiresOn: null });
    expect(rec.writes()).toEqual([]);
  });

  it("marks a photo the reader could not read, so the person reads it themselves", async () => {
    const rec = recorder({ items: [row()], read: { status: "failed", result: null } });
    expect((await listDriverPapers(rec.client, ORG)).items[0]).toMatchObject({ unread: true, reading: false });
  });

  it("leaves out a cover-sheeted scan's piece, which is a driver's paper but not a driver's photo", async () => {
    const rec = recorder({ items: [row(), row({ id: "scan-row", source_id: "src-stack", read_identifiers: { title: "MVR" } })], read: null });
    expect((await listDriverPapers(rec.client, ORG)).items.map((i) => i.id)).toEqual([ITEM]);
  });

  it("answers an empty queue without reading anything else", async () => {
    const rec = recorder({ items: [] });
    expect(await listDriverPapers(rec.client, ORG)).toEqual({ items: [] });
    expect(rec.forTable("document_sources")).toEqual([]);
  });
});

describe("driverPaperPhotoUrl (DOC2)", () => {
  it("signs the photo of a driver's row, and refuses a scan's row", async () => {
    const rec = recorder({ items: [row()] });
    expect(await driverPaperPhotoUrl(rec.client, ORG, ITEM)).toBe("https://signed/photo");
    expectOrgScoped(rec, ORG);
    const scan = recorder({ items: [row({ source_id: "src-stack" })] });
    expect(await driverPaperPhotoUrl(scan.client, ORG, ITEM)).toBeNull();
  });
});
