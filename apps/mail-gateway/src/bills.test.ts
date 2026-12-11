import { describe, expect, it } from "vitest";
import { DoorNotReady } from "./door.js";
import { runCycle } from "./runCycle.js";
import { at, captureLog, fakeDoor, fakeGraph, fakeWrite, msg } from "./fakes.test-support.js";

/**
 * RW-M2 (0738, D-RW22/23): the cycle reads a `repair_bills` mailbox's Inbox for PDF and image attachments, and
 * never asks for a `broker_mail` mailbox's attachments. Fixtures are invented: no real mailbox, file or id.
 */

const ANN = { mailbox: "ann@carrier.com", owner_user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", purposes: ["broker_mail" as const] };
const BILLS = { mailbox: "bills@carrier.com", owner_user_id: null, purposes: ["repair_bills" as const] };
const BOTH = { mailbox: "cat@carrier.com", owner_user_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", purposes: ["broker_mail" as const, "repair_bills" as const] };
const NOW = at("2026-11-24T16:00:00Z");
const base = { write: fakeWrite().write, log: captureLog().log, now: () => NOW, commit: "abc1234", canaryMailbox: "mail-canary@carrier.com" };

const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj << >> endobj\n%%EOF");
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const DOCX = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
const file = (id: string, o: Record<string, unknown> = {}) => ({ "@odata.type": "#microsoft.graph.fileAttachment", id, name: `${id}.bin`, contentType: "application/octet-stream", size: 100, isInline: false, ...o });

describe("repair-bill reading (RW-M2)", () => {
  it("a repair_bills mailbox: Inbox only, its PDF and image files stored by their bytes, nothing else", async () => {
    const d = fakeDoor({ mailboxes: [BILLS] });
    const { graph, requested } = fakeGraph({ "bills@carrier.com": {
      pages: { inbox: [[msg({ id: "m1", from: { emailAddress: { address: "ar@shop.com" } } })]] },
      attachments: { m1: [
        { meta: file("A1", { name: "invoice 4471.pdf" }), bytes: PDF },
        { meta: file("A2", { "@odata.type": "microsoft.graph.fileAttachment", contentType: "image/png" }), bytes: PNG },
        { meta: file("A3"), bytes: DOCX },
        { meta: file("A4", { isInline: true }), bytes: PNG },
        { meta: { "@odata.type": "#microsoft.graph.itemAttachment", id: "A5", size: 10, isInline: false } },
        { meta: file("A6", { size: 26_214_401 }) },
        { meta: file("A7"), bytes: "too_large" },
      ] },
    } });
    expect(await runCycle({ ...base, door: d.door, graph })).toBe("done");
    expect(d.files.map((f) => [f.fileName, f.contentType])).toEqual([["invoice 4471.pdf", "application/pdf"], ["A2.bin", "image/png"]]);
    expect(d.files[0]).toMatchObject({ mailbox: "bills@carrier.com", internetMessageId: "<m1@x>", receivedAt: "2026-11-24T15:00:00Z" });
    // Only the two kept files' bytes were fetched; the item attachment, inline logo and oversize file never were.
    expect(requested.filter((u) => u.endsWith("/$value")).map((u) => /attachments\/([^/]+)\//.exec(u)?.[1])).toEqual(["A1", "A2", "A3", "A7"]);
    expect(requested.some((u) => u.includes("/mailFolders/delta") || u.includes("sentitems") || u.includes("mailFolders/inbox?"))).toBe(false);
    expect(d.envelopes).toEqual([]);
    expect(d.calls.some((c) => c.fn === "recordMessages" || c.fn === "markThreads")).toBe(false);
    const order = d.calls.map((c) => c.fn);
    expect(order.lastIndexOf("recordAttachment")).toBeLessThan(order.indexOf("saveCursor"));
    expect(d.ended?.counts).toMatchObject({ mailboxes_read: 1, bill_messages_read: 1, bill_files_stored: 2, bill_files_skipped: 5 });
  });

  it("a broker_mail mailbox's attachments are never asked for — no request names them", async () => {
    const d = fakeDoor({ mailboxes: [ANN] });
    const { graph, requested } = fakeGraph({ "ann@carrier.com": {
      pages: { inbox: [[msg({ id: "m1", subject: "Load L-55501 ETA?" })]] },
      attachments: { m1: [{ meta: file("A1"), bytes: PDF }] },
    } });
    await runCycle({ ...base, door: d.door, graph });
    expect(requested.length).toBeGreaterThan(0);
    expect(requested.some((u) => /attachments|\$value/.test(u))).toBe(false);
    expect(d.files).toEqual([]);
    expect(d.envelopes).toHaveLength(1);
  });

  it("a mailbox read for both: one pass over the Inbox records the broker envelope and stores the bill", async () => {
    const d = fakeDoor({ mailboxes: [BOTH] });
    const { graph, requested } = fakeGraph({ "cat@carrier.com": {
      pages: { inbox: [[msg({ id: "m1", toRecipients: [{ emailAddress: { address: "cat@carrier.com" } }] })]] },
      attachments: { m1: [{ meta: file("A1"), bytes: PDF }] },
    } });
    await runCycle({ ...base, door: d.door, graph });
    expect(d.envelopes).toHaveLength(1);
    expect(d.files).toHaveLength(1);
    expect(requested.filter((u) => u.includes("inbox/messages/delta"))).toHaveLength(1);
    expect(requested.some((u) => u.includes("sentitems"))).toBe(true);
  });

  it("the same file twice stores once; a file the inbox refuses is counted, not fatal, and the page's cursor still moves", async () => {
    const d = fakeDoor({ mailboxes: [BILLS] });
    const script = { "bills@carrier.com": { pages: { inbox: [[msg({ id: "m1" })]] }, attachments: { m1: [{ meta: file("A1"), bytes: PDF }, { meta: file("A2"), bytes: PDF }] } } };
    await runCycle({ ...base, door: d.door, graph: fakeGraph(script).graph });
    expect(d.ended?.counts).toMatchObject({ bill_files_stored: 1, bill_files_skipped: 0 });
    const r = fakeDoor({ mailboxes: [BILLS] }, { refuseAttachments: true });
    await runCycle({ ...base, door: r.door, graph: fakeGraph(script).graph });
    expect(r.ended?.counts).toMatchObject({ bill_files_stored: 0, bill_files_skipped: 2, errors: 0 });
    expect(r.cursors.map((c) => c.folder)).toEqual(["inbox"]);
  });

  it("a file whose store times out ends the page WITHOUT saving its cursor, so the next minute reads the bill again (audit M#1)", async () => {
    const script = { "bills@carrier.com": { pages: { inbox: [[msg({ id: "m1" })]] }, attachments: { m1: [{ meta: file("A1"), bytes: PDF }, { meta: file("A2"), bytes: PNG }] } } };
    const t = fakeDoor({ mailboxes: [BILLS] }, { timeoutAttachments: true });
    expect(await runCycle({ ...base, door: t.door, graph: fakeGraph(script).graph })).toBe("done");
    expect(t.ended?.counts).toMatchObject({ bill_files_stored: 0, bill_files_timed_out: 1, mailboxes_read: 0, mailboxes_skipped: 1, errors: 0 });
    expect(t.cursors).toEqual([]);
    // Without the timeout the same script stores both files and moves the cursor — the next minute's read.
    const again = fakeDoor({ mailboxes: [BILLS] });
    await runCycle({ ...base, door: again.door, graph: fakeGraph(script).graph });
    expect(again.files).toHaveLength(2);
    expect(again.cursors.map((c) => c.folder)).toEqual(["inbox"]);
  });

  it("a file that times out every time is skipped on its third timeout, and the page then moves on (0771, MAIN Q2)", async () => {
    const script = { "bills@carrier.com": { pages: { inbox: [[msg({ id: "m1" })]] }, attachments: { m1: [{ meta: file("A1"), bytes: PDF }] } } };
    const t = fakeDoor({ mailboxes: [BILLS] }, { timeoutAttachments: true });
    // The same fake across three minutes: the database keeps the count between cycles.
    await runCycle({ ...base, door: t.door, graph: fakeGraph(script).graph });
    await runCycle({ ...base, door: t.door, graph: fakeGraph(script).graph });
    expect(t.cursors).toEqual([]);
    await runCycle({ ...base, door: t.door, graph: fakeGraph(script).graph });
    expect(t.calls.filter((c) => c.fn === "noteAttachmentSkip").map((c) => c.args)).toEqual(Array(3).fill(["bills@carrier.com", "<m1@x>", "A1"]));
    expect(t.cursors.map((c) => c.folder)).toEqual(["inbox"]);
    expect(t.ended?.counts).toMatchObject({ bill_files_timed_out: 1, bill_files_skipped: 1, mailboxes_read: 1, errors: 0 });
  });

  it("if the timeout cannot be reported, the page still ends unsaved — never a cursor moved over an unrecorded bill", async () => {
    const script = { "bills@carrier.com": { pages: { inbox: [[msg({ id: "m1" })]] }, attachments: { m1: [{ meta: file("A1"), bytes: PDF }] } } };
    for (const err of [new Error("connection reset"), new DoorNotReady("42883")]) {
      const t = fakeDoor({ mailboxes: [BILLS] }, { timeoutAttachments: true, skipFailsWith: err });
      for (let i = 0; i < 4; i++) await runCycle({ ...base, door: t.door, graph: fakeGraph(script).graph });
      expect(t.cursors).toEqual([]);
    }
  });

  it("no bill file is fetched after the deadline: the page ends unsaved, and a both-purpose mailbox records no envelope of it (audit M#8)", async () => {
    let t = NOW.getTime();
    const clock = () => new Date(t);
    const d = fakeDoor({ mailboxes: [BOTH] });
    const { graph, requested } = fakeGraph({ "cat@carrier.com": {
      pages: { inbox: [[msg({ id: "m1", toRecipients: [{ emailAddress: { address: "cat@carrier.com" } }] }), msg({ id: "m2" })]] },
      attachments: { m1: [{ meta: file("A1"), bytes: PDF }], m2: [{ meta: file("A2"), bytes: PDF }] },
    } });
    const door = { ...d.door, recordAttachment: async (c: string, f: Parameters<typeof d.door.recordAttachment>[1]) => {
      const r = await d.door.recordAttachment(c, f);
      t += 30_000; // a slow store: the 25 s budget is spent after the first file
      return r;
    } };
    await runCycle({ ...base, now: clock, door, graph });
    expect(d.files.map((f) => f.internetMessageId)).toEqual(["<m1@x>"]);
    expect(requested.filter((u) => u.endsWith("/$value"))).toHaveLength(1);
    expect(d.cursors.filter((c) => c.mailbox === "cat@carrier.com" && c.folder === "inbox")).toEqual([]);
    expect(d.envelopes).toEqual([]);
  });

  it("a draft for a mailbox not read for broker mail is refused before any request", async () => {
    const w = fakeWrite();
    const d = fakeDoor({ mailboxes: [BILLS] }, { drafts: { create: [{ draft_id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", mailbox: "bills@carrier.com", text: "x", internet_message_id: "<m1@x>", conversation_id: "c" }], remove: [] } });
    const { graph, requested } = fakeGraph({ "bills@carrier.com": { pages: { inbox: [[]] } } });
    await runCycle({ ...base, write: w.write, door: d.door, graph });
    expect(d.completed).toEqual([{ draft: "dddddddd-dddd-4ddd-8ddd-dddddddddddd", result: "failed", id: null }]);
    expect(requested.some((u) => u.includes("$filter=internetMessageId"))).toBe(false);
    expect(w.writes).toEqual([]);
  });
});
