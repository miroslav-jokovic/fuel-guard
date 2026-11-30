import { createHash } from "node:crypto";
import sharp from "sharp";
import { beforeAll, describe, it, expect } from "vitest";
import { createSupabaseRecorder, expectOrgScoped, type SupabaseRecorder } from "../../testing/supabaseRecorder.js";
import { PART_ONE_ROW } from "../../testing/partOneRow.js";
import { hashInvitationToken } from "./applicationIntake.js";
import {
  confirmCapture,
  listCaptures,
  promoteCaptures,
  startCapture,
} from "./applicationCapture.js";

/**
 * Staged captures (A8, D-APP10).
 *
 * The property this file exists for is one sentence: **a row exists only when the bytes do.** Every
 * other pipeline in this product registers the row first, because for evidence the claim that a
 * document exists must outlive a dropped connection. Staging is the mirror image — a slot the driver
 * is told is filled must be filled — and the tests below are that inversion, stated three times: the
 * start call writes nothing, a confirm without an object is refused, and promotion copies before it
 * files.
 */

const ORG = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const DRIVER = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
const INVITATION = "11111111-2222-4333-8444-555555555555";
const TOKEN = "c".repeat(43);
const NOW = new Date("2026-08-21T12:00:00Z");
const SHA = "a1".repeat(32);

function seed(
  over: Record<string, unknown> = {},
  storage: Record<string, (...args: never[]) => unknown> = {},
  tables: Record<string, unknown[]> = {},
): SupabaseRecorder {
  return createSupabaseRecorder({
    tables: {
      application_invitations: [{
        id: INVITATION, org_id: ORG, driver_id: DRIVER,
        token_hash: hashInvitationToken(TOKEN),
        expires_at: "2099-01-01T00:00:00Z", revoked_at: null,
        // ⚠ Consented, since D-WORD1 (2026-09-14). The shipped catalogue is no longer draft, so
        // §390.32(d)'s gate is armed on every link and refuses every write before the consent
        // exists. An unconsented fixture now models a driver who has not started.
        consented_at: "2026-09-14T08:00:00Z", releases_completed_at: null, submitted_at: null,
        ...over,
      }],
      application_intakes: [PART_ONE_ROW],
      application_captures: [],
      ...tables,
    },
    rpc: { stage_application_capture: { capture_id: "cap-1", captured_at: NOW.toISOString(), replaced_path: null } },
    storage: {
      createSignedUploadUrl: (path: string) => ({
        data: { signedUrl: `https://storage.test/upload?token=t`, token: "t", path },
        error: null,
      }),
      ...storage,
    },
  });
}

describe("asking for somewhere to put a photograph", () => {
  it("writes nothing at all — the row belongs after the bytes, not before", async () => {
    const rec = seed();
    const result = await startCapture(
      rec.client, TOKEN, { slot: "cdl_front", content_type: "image/webp" }, NOW,
    );
    expect("captureId" in result).toBe(true);
    // The whole point of the ordering: a browser that never completes the PUT has changed nothing.
    expect(rec.writes()).toEqual([]);
    expect(rec.rpcs()).toEqual([]);
  });

  it("signs a key under this session's own prefix, minted server-side", async () => {
    const rec = seed();
    const result = await startCapture(
      rec.client, TOKEN, { slot: "cdl_front", content_type: "image/webp" }, NOW,
    );
    if (!("captureId" in result)) throw new Error("expected an upload URL");
    // org / invitation / capture — never the driver, and never anything the request named.
    expect(result.storagePath).toBe(`${ORG}/${INVITATION}/${result.captureId}.webp`);
    const [call] = rec.storageCalls();
    expect(call?.bucket).toBe("application-captures");
    expect(call?.fn).toBe("createSignedUploadUrl");
  });

  it("refuses before the 7001(c) consent, like every other write on this link", async () => {
    // ⚠ No version spy any more. A4's gate used to need one, because the catalogue was draft and a
    // draft consent cannot gate anything; since D-WORD1 the shipped wording is final and the gate
    // is simply live, so the only thing this test has to arrange is a driver who has not consented.
    const rec = seed({ consented_at: null });
    const result = await startCapture(
      rec.client, TOKEN, { slot: "cdl_front", content_type: "image/webp" }, NOW,
    );
    expect(result).toMatchObject({ code: "esign_consent_required" });
    expect(rec.storageCalls()).toEqual([]);
  });

  it("refuses once the application is certified — nothing would ever promote it", async () => {
    const rec = seed({ submitted_at: "2026-08-21T10:00:00Z" });
    const result = await startCapture(
      rec.client, TOKEN, { slot: "cdl_front", content_type: "image/webp" }, NOW,
    );
    expect(result).toMatchObject({ code: "already_submitted" });
  });
});

/**
 * C3s2a retired C0b's one exception to the refusal above (A-1): a filed invitation whose handbook had no
 * packet signature to borrow could stage a `signature_mark` for it. Since D-AW15 the handbook signs with
 * the link's adoption, so nothing is staged after filing — in `d61557dc`'s shape as in any other.
 */
describe("a filed application stages no signature picture (C0b retired)", () => {
  it("refuses a signature picture after filing, even with the handbook open and no packet marks", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        application_invitations: [{
          id: INVITATION, org_id: ORG, driver_id: DRIVER, token_hash: hashInvitationToken(TOKEN),
          expires_at: "2099-01-01T00:00:00Z", revoked_at: null, consented_at: "2026-09-14T08:00:00Z",
          releases_completed_at: "2026-09-14T08:30:00Z", submitted_at: "2026-09-14T10:00:00Z",
          signing_opened_at: "2026-09-14T09:00:00Z", handbook_filed_at: null,
        }],
        application_intakes: [PART_ONE_ROW],
        application_packet_marks: [],
        handbook_marks: [],
        application_captures: [],
      },
    });
    const result = await startCapture(rec.client, TOKEN, { slot: "signature_mark", content_type: "image/png" }, NOW);
    expect(result).toMatchObject({ code: "already_submitted" });
    expect(rec.storageCalls()).toEqual([]);
  });
});

describe("confirming that the bytes landed", () => {
  const CAPTURE = "99999999-8888-4777-8666-555555555555";
  const BODY = { slot: "cdl_front" as const, content_type: "image/webp" as const };
  /** A real photograph-sized WebP — the confirm decodes and measures it, so nothing here is faked. */
  let photo: Buffer;
  let photoSha: string;
  beforeAll(async () => {
    const px = Buffer.alloc(320 * 200 * 3);
    for (let i = 0; i < px.length; i++) px[i] = (i * 37) % 251;
    photo = await sharp(px, { raw: { width: 320, height: 200, channels: 3 } }).webp({ quality: 80 }).toBuffer();
    photoSha = createHash("sha256").update(photo).digest("hex");
  });
  const inBucket = (bytes: Buffer) => ({ download: () => ({ data: new Blob([new Uint8Array(bytes)]), error: null }) });
  const confirmRpc = (rec: SupabaseRecorder) => rec.rpcs().find((r) => r.fn === "confirm_application_capture");

  it("refuses a confirm for an object that is not in the bucket, and stages nothing", async () => {
    const rec = seed({}, { download: () => ({ data: null, error: { message: "Object not found" } }) });
    const result = await confirmCapture(rec.client, TOKEN, CAPTURE, { ...BODY, sha256: SHA }, NOW);
    expect(result).toMatchObject({ code: "capture_upload_failed" });
    expect(rec.rpcs()).toEqual([]);
  });

  it("reads the object at the key it recomputed — never a path the request named", async () => {
    const rec = seed({}, inBucket(photo));
    await confirmCapture(rec.client, TOKEN, CAPTURE, { ...BODY, sha256: photoSha }, NOW);
    const read = rec.storageCalls().find((c) => c.fn === "download");
    expect(read).toMatchObject({ bucket: "application-captures", args: [`${ORG}/${INVITATION}/${CAPTURE}.webp`] });
  });

  it("stages the size of the bytes it read, not a number the request supplied", async () => {
    const rec = seed({}, inBucket(photo));
    const result = await confirmCapture(rec.client, TOKEN, CAPTURE, { ...BODY, sha256: photoSha }, NOW);
    expect(result).toMatchObject({ slot: "cdl_front" });
    const [rpc] = rec.rpcs();
    expect(rpc?.fn).toBe("stage_application_capture");
    expect(rpc?.args).toMatchObject({
      p_org: ORG,
      p_invitation: INVITATION,
      p_driver: DRIVER,
      p_capture: CAPTURE,
      p_slot: "cdl_front",
      // Recomputed from the resolved token — the request never names a path.
      p_path: `${ORG}/${INVITATION}/${CAPTURE}.webp`,
      p_bytes: photo.byteLength,
      p_sha256: photoSha,
    });
  });

  it("records the server's own hash and measurements on the row it staged (D-AW9)", async () => {
    const rec = seed({}, inBucket(photo));
    await confirmCapture(rec.client, TOKEN, CAPTURE, { ...BODY, sha256: photoSha.toUpperCase() }, NOW);
    expect(rec.rpcs().map((r) => r.fn)).toEqual(["stage_application_capture", "confirm_application_capture"]);
    const args = confirmRpc(rec)?.args as Record<string, unknown>;
    expect(args).toMatchObject({ p_org: ORG, p_invitation: INVITATION, p_capture: CAPTURE, p_server_sha256: photoSha, p_bytes: photo.byteLength });
    // The measurement of the photo itself, at the capture config's analysis scale (320 px wide ≤ 1024).
    expect(args.p_metrics).toMatchObject({ longEdgePx: 320, analysisLongEdgePx: 320, configVersion: "capture-2026.08.0" });
    expect((args.p_metrics as { blurVariance: number }).blurVariance).toBeGreaterThan(0);
  });

  it("refuses bytes that are not the ones the browser sent, stages nothing, and clears them out", async () => {
    const rec = seed({}, { ...inBucket(photo), remove: () => ({ data: [], error: null }) });
    const result = await confirmCapture(rec.client, TOKEN, CAPTURE, { ...BODY, sha256: SHA }, NOW);
    expect(result).toMatchObject({ code: "capture_not_intact" });
    expect(rec.rpcs()).toEqual([]);
    expect(rec.storageCalls().filter((c) => c.fn === "remove")[0]?.args[0]).toEqual([`${ORG}/${INVITATION}/${CAPTURE}.webp`]);
  });

  it("refuses an object that is not a picture, whatever its hash", async () => {
    const junk = Buffer.from("this is not an image at all");
    const rec = seed({}, { ...inBucket(junk), remove: () => ({ data: [], error: null }) });
    const result = await confirmCapture(
      rec.client, TOKEN, CAPTURE, { ...BODY, sha256: createHash("sha256").update(junk).digest("hex") }, NOW,
    );
    expect(result).toMatchObject({ code: "capture_not_intact" });
    expect(rec.rpcs()).toEqual([]);
  });

  it("checks a drawn mark's bytes but does not measure it — a signature has no focus or glare", async () => {
    const mark = await sharp({ create: { width: 60, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    const rec = seed({}, inBucket(mark));
    await confirmCapture(
      rec.client, TOKEN, CAPTURE,
      { slot: "signature_mark", content_type: "image/png", sha256: createHash("sha256").update(mark).digest("hex") }, NOW,
    );
    expect(confirmRpc(rec)?.args).toMatchObject({ p_metrics: null, p_bytes: mark.byteLength });
  });

  it("keeps a staged photo when only the record of its check fails — the bytes were checked", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        application_invitations: [{
          id: INVITATION, org_id: ORG, driver_id: DRIVER, token_hash: hashInvitationToken(TOKEN),
          expires_at: "2099-01-01T00:00:00Z", revoked_at: null,
          consented_at: "2026-09-14T08:00:00Z", releases_completed_at: null, submitted_at: null,
        }],
        application_intakes: [PART_ONE_ROW],
      },
      rpc: {
        stage_application_capture: { capture_id: CAPTURE, captured_at: NOW.toISOString(), replaced_path: null },
        confirm_application_capture: { error: { message: "DA042" } },
      },
      storage: inBucket(photo),
    });
    const result = await confirmCapture(rec.client, TOKEN, CAPTURE, { ...BODY, sha256: photoSha }, NOW);
    expect(result).toMatchObject({ slot: "cdl_front" });
  });

  it("collects the photograph it replaced, so a re-shoot does not leave its predecessor behind", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        application_invitations: [{
          id: INVITATION, org_id: ORG, driver_id: DRIVER,
          token_hash: hashInvitationToken(TOKEN),
          expires_at: "2099-01-01T00:00:00Z", revoked_at: null,
          consented_at: "2026-09-14T08:00:00Z", releases_completed_at: null, submitted_at: null,
        }],
        application_intakes: [PART_ONE_ROW],
      },
      rpc: {
        stage_application_capture: {
          capture_id: CAPTURE, captured_at: NOW.toISOString(),
          replaced_path: `${ORG}/${INVITATION}/old.jpg`,
        },
      },
      storage: {
        createSignedUploadUrl: () => ({ data: { signedUrl: "u", token: "t" }, error: null }),
        ...inBucket(photo),
        remove: () => ({ data: [], error: null }),
      },
    });
    await confirmCapture(rec.client, TOKEN, CAPTURE, { ...BODY, sha256: photoSha }, NOW);
    const removals = rec.storageCalls().filter((c) => c.fn === "remove");
    expect(removals).toHaveLength(1);
    expect(removals[0]?.args[0]).toEqual([`${ORG}/${INVITATION}/old.jpg`]);
  });
});

/**
 * §9 P9, the reader of 0534: several of the documents that come in several, and a PDF sent as it is.
 */
describe("every document, as a photo or a PDF, and several training certificates (§9 P9)", () => {
  const CAPTURE = "99999999-8888-4777-8666-555555555555";
  const SENT = { application_sent_at: "2026-09-14T09:00:00Z" };
  const pdf = Buffer.from("%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n");
  const pdfSha = createHash("sha256").update(pdf).digest("hex");
  const inBucket = (bytes: Buffer) => ({ download: () => ({ data: new Blob([new Uint8Array(bytes)]), error: null }) });

  it("stages a second training certificate through 0534's 10-argument overload, at its own ordinal", async () => {
    const rec = seed(SENT, inBucket(pdf));
    const result = await confirmCapture(
      rec.client, TOKEN, CAPTURE,
      { slot: "training_certificate", content_type: "application/pdf", sha256: pdfSha, ordinal: 1 }, NOW,
    );
    expect(result).toMatchObject({ slot: "training_certificate", ordinal: 1 });
    const stage = rec.rpcs().find((r) => r.fn === "stage_application_capture");
    expect(stage?.args).toMatchObject({
      p_org: ORG, p_invitation: INVITATION, p_slot: "training_certificate", p_ordinal: 1,
      p_content_type: "application/pdf", p_path: `${ORG}/${INVITATION}/${CAPTURE}.pdf`, p_bytes: pdf.byteLength,
    });
    // A PDF is not a photograph: the server's record of the check carries no measurement.
    expect(rec.rpcs().find((r) => r.fn === "confirm_application_capture")?.args).toMatchObject({ p_metrics: null });
  });

  it("stages a single-document slot at ordinal 0 when the page names none", async () => {
    const rec = seed(SENT, inBucket(pdf));
    await confirmCapture(rec.client, TOKEN, CAPTURE, { slot: "medical_card", content_type: "application/pdf", sha256: pdfSha }, NOW);
    expect(rec.rpcs().find((r) => r.fn === "stage_application_capture")?.args).toMatchObject({ p_slot: "medical_card", p_ordinal: 0 });
  });

  it("refuses a file sent as a PDF that is not one, and stages nothing", async () => {
    const junk = Buffer.from("not a pdf");
    const rec = seed(SENT, { ...inBucket(junk), remove: () => ({ data: [], error: null }) });
    const result = await confirmCapture(
      rec.client, TOKEN, CAPTURE,
      { slot: "passport", content_type: "application/pdf", sha256: createHash("sha256").update(junk).digest("hex") }, NOW,
    );
    expect(result).toMatchObject({ code: "capture_not_intact" });
    expect(rec.rpcs()).toEqual([]);
  });

  describe("§11 D-RS6: a document the carrier withheld", () => {
    const withheld = { recruiting_settings: [{ invite_ttl_days: 14, reminders_enabled: true, reminder_after_hours: 48, offered_document_slots: ["twic"], updated_at: "x" }] };

    it("is refused, before any upload is signed", async () => {
      const rec = seed(SENT, {}, withheld);
      const result = await startCapture(rec.client, TOKEN, { slot: "passport", content_type: "application/pdf" }, NOW);
      expect(result).toMatchObject({ code: "capture_slot_not_offered" });
      // The carrier's settings are read for the org the token resolved to. The token lookup itself is the
      // public door and is scoped by the token's hash, not an org (`resolveInvitation`).
      expectOrgScoped(rec, ORG, { exempt: ["application_invitations"] });
    });

    it("is refused at the confirm too, and nothing is staged", async () => {
      const rec = seed(SENT, {}, withheld);
      const result = await confirmCapture(
        rec.client, TOKEN, CAPTURE, { slot: "passport", content_type: "application/pdf", sha256: "a".repeat(64) }, NOW,
      );
      expect(result).toMatchObject({ code: "capture_slot_not_offered" });
      expect(rec.rpcs()).toEqual([]);
    });

    it("leaves an offered slot, the licence, the medical card and the marks alone", async () => {
      for (const slot of ["twic", "cdl_front", "medical_card"] as const) {
        const rec = seed(SENT, {}, withheld);
        expect(await startCapture(rec.client, TOKEN, { slot, content_type: "image/jpeg" }, NOW)).toHaveProperty("captureId");
      }
      const rec = seed(SENT, {}, withheld);
      expect(await startCapture(rec.client, TOKEN, { slot: "signature_mark", content_type: "image/png" }, NOW)).toHaveProperty("captureId");
    });

    it("is offered to a carrier that never chose (no row: every slot)", async () => {
      const rec = seed(SENT, {}, { recruiting_settings: [] });
      expect(await startCapture(rec.client, TOKEN, { slot: "passport", content_type: "application/pdf" }, NOW)).toHaveProperty("captureId");
    });
  });

  it("waits for the office's send before taking a passport, as the SSN card does", async () => {
    const rec = seed({ application_sent_at: null });
    const result = await startCapture(rec.client, TOKEN, { slot: "passport", content_type: "application/pdf" }, NOW);
    expect(result).toMatchObject({ code: "application_not_sent" });
  });

  /**
   * AS-3 (D-AS9): a link the office sent FOR the document photos takes them before any form is sent — the
   * office asked for the papers now. A link sent for anything else, or the full link, keeps AF4's wait.
   */
  it("takes the papers before the form when the office sent the link for them, and only then", async () => {
    const ask = (requested_parts: string[] | null) =>
      startCapture(seed({ application_sent_at: null, requested_parts }).client, TOKEN, { slot: "passport", content_type: "application/pdf" }, NOW);
    expect(await ask(["documents"])).toHaveProperty("captureId");
    expect(await ask(["part1", "documents"])).toHaveProperty("captureId");
    expect(await ask(["part1"])).toMatchObject({ code: "application_not_sent" });
    expect(await ask(null)).toMatchObject({ code: "application_not_sent" });
  });

  it("files every staged paper under its own kind — the SSN card as `ssn_card`, two certificates as two", async () => {
    const rows = [
      { id: "c1", slot: "ssn_card", ordinal: 0, content_type: "image/webp" },
      { id: "c2", slot: "training_certificate", ordinal: 0, content_type: "application/pdf" },
      { id: "c3", slot: "training_certificate", ordinal: 1, content_type: "application/pdf" },
      { id: "c4", slot: "hazmat_endorsement", ordinal: 0, content_type: "image/jpeg" },
    ].map((r) => ({ ...r, storage_path: `${ORG}/${INVITATION}/${r.id}`, bytes: 1, sha256: SHA, captured_at: NOW.toISOString() }));
    const rec = createSupabaseRecorder({
      tables: { application_captures: rows },
      storage: { copy: () => ({ data: { path: "x" }, error: null }) },
    });
    const result = await promoteCaptures(rec.client, ORG, INVITATION, DRIVER);
    if ("code" in result) throw new Error("expected a promotion");
    expect(result.map((r) => [r.capture_id, r.kind, r.storage_path.slice(-4)])).toEqual([
      ["c1", "ssn_card", "webp"],
      ["c2", "training_certificate", ".pdf"],
      ["c3", "training_certificate", ".pdf"],
      ["c4", "endorsement", ".jpg"],
    ]);
    expectOrgScoped(rec, ORG);
  });

  it("tells the page which of several each staged paper is", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        application_captures: [
          { id: "c2", org_id: ORG, invitation_id: INVITATION, slot: "training_certificate", ordinal: 1, storage_path: "p", content_type: "application/pdf", bytes: 9, sha256: SHA, captured_at: NOW.toISOString() },
        ],
      },
    });
    expect(await listCaptures(rec.client, ORG, INVITATION)).toEqual([
      { slot: "training_certificate", ordinal: 1, contentType: "application/pdf", bytes: 9, capturedAt: NOW.toISOString() },
    ]);
    expectOrgScoped(rec, ORG);
  });
});

describe("promoting a staged set into the qualification file", () => {
  const CAP_A = "aaaaaaaa-1111-4111-8111-111111111111";
  const CAP_B = "bbbbbbbb-2222-4222-8222-222222222222";

  const staged = (storage: Record<string, (...args: never[]) => unknown> = {}): SupabaseRecorder =>
    createSupabaseRecorder({
      tables: {
        application_captures: [
          { id: CAP_A, slot: "cdl_front", storage_path: `${ORG}/${INVITATION}/${CAP_A}.webp`, content_type: "image/webp", bytes: 1, sha256: SHA, captured_at: NOW.toISOString() },
          { id: CAP_B, slot: "cdl_back", storage_path: `${ORG}/${INVITATION}/${CAP_B}.webp`, content_type: "image/webp", bytes: 1, sha256: SHA, captured_at: NOW.toISOString() },
        ],
      },
      storage: { copy: () => ({ data: { path: "x" }, error: null }), ...storage },
    });

  it("copies each object into the evidence bucket and files it under the capture's own id", async () => {
    const rec = staged();
    const result = await promoteCaptures(rec.client, ORG, INVITATION, DRIVER);
    if ("code" in result) throw new Error("expected a promotion");
    // Two sides of one licence: one kind, two pages — so the pair stays ordered in the file.
    expect(result).toEqual([
      { capture_id: CAP_A, kind: "cdl", page: 1, storage_path: `${ORG}/driver/${DRIVER}/${CAP_A}.webp` },
      { capture_id: CAP_B, kind: "cdl", page: 2, storage_path: `${ORG}/driver/${DRIVER}/${CAP_B}.webp` },
    ]);
    const copies = rec.storageCalls().filter((c) => c.fn === "copy");
    expect(copies).toHaveLength(2);
    expect(copies[0]?.bucket).toBe("application-captures");
    expect(copies[0]?.args[2]).toEqual({ destinationBucket: "compliance-docs" });
    expectOrgScoped(rec, ORG);
  });

  /**
   * The one thing a derivative may do and a photograph may not. `ensureApplicationPdf` swallows its
   * failures because the PDF can be drawn again from evidence that never moved; the only copy of a
   * driver's licence photograph is in a staging bucket A11 will prune, so filing the application
   * without it would put the document beyond reach of the file it belongs to, silently.
   */
  it("refuses the submission when a copy fails and the destination is not there either", async () => {
    const rec = staged({
      copy: () => ({ data: null, error: { message: "boom" } }),
      list: () => ({ data: [], error: null }),
    });
    const result = await promoteCaptures(rec.client, ORG, INVITATION, DRIVER);
    expect(result).toMatchObject({ code: "capture_promotion_failed" });
  });

  /** A retried submission copies onto a key that already exists — success wearing an error's clothes. */
  it("treats an already-copied object as copied, so pressing send twice works", async () => {
    const rec = staged({
      copy: () => ({ data: null, error: { message: "The resource already exists" } }),
      list: (dir: string) => ({ data: [{ name: `${CAP_A}.webp` }, { name: `${CAP_B}.webp` }], error: null, dir }),
    });
    const result = await promoteCaptures(rec.client, ORG, INVITATION, DRIVER);
    expect("code" in result).toBe(false);
    expect((result as unknown[]).length).toBe(2);
  });

  /** AW6: the selfie stays in staging — copied into `compliance-docs` it would be kept forever. */
  it("never copies the selfie into the evidence bucket, nor offers it for filing", async () => {
    const CAP_S = "cccccccc-3333-4333-8333-333333333333";
    const rec = createSupabaseRecorder({
      tables: {
        application_captures: [
          { id: CAP_A, slot: "cdl_front", storage_path: `${ORG}/${INVITATION}/${CAP_A}.webp`, content_type: "image/webp", bytes: 1, sha256: SHA, captured_at: NOW.toISOString() },
          { id: CAP_S, slot: "selfie", storage_path: `${ORG}/${INVITATION}/${CAP_S}.webp`, content_type: "image/webp", bytes: 1, sha256: SHA, captured_at: NOW.toISOString() },
        ],
      },
      storage: { copy: () => ({ data: { path: "x" }, error: null }) },
    });
    const result = await promoteCaptures(rec.client, ORG, INVITATION, DRIVER);
    if ("code" in result) throw new Error("expected a promotion");
    expect(result.map((p) => p.capture_id)).toEqual([CAP_A]);
    const copies = rec.storageCalls().filter((c) => c.fn === "copy");
    expect(copies.map((c) => c.args[0])).toEqual([`${ORG}/${INVITATION}/${CAP_A}.webp`]);
  });

  it("promotes nothing when nothing was staged", async () => {
    const rec = createSupabaseRecorder({ tables: { application_captures: [] } });
    expect(await promoteCaptures(rec.client, ORG, INVITATION, DRIVER)).toEqual([]);
  });
});

describe("what the page is told", () => {
  it("lists slots and dates, and no way to fetch the photograph back", async () => {
    const rec = createSupabaseRecorder({
      tables: {
        application_captures: [{
          id: "cap-1", slot: "medical_card", storage_path: "p", content_type: "image/webp",
          bytes: 2048, sha256: SHA, captured_at: NOW.toISOString(),
        }],
      },
    });
    const views = await listCaptures(rec.client, ORG, INVITATION);
    expect(views).toEqual([
      { slot: "medical_card", ordinal: 0, contentType: "image/webp", bytes: 2048, capturedAt: NOW.toISOString() },
    ]);
    // No signed read URL is minted on an unauthenticated surface for a picture the driver just took.
    expect(rec.storageCalls()).toEqual([]);
    expectOrgScoped(rec, ORG);
  });
});

describe("what the confirm refuses before the bucket (2026-10-20 audit)", () => {
  let photo: Buffer;
  let photoSha: string;
  beforeAll(async () => {
    const px = Buffer.alloc(3 * 3 * 3);
    for (let i = 0; i < px.length; i++) px[i] = (i * 29) % 251;
    photo = await sharp(px, { raw: { width: 3, height: 3, channels: 3 } }).png().toBuffer();
    photoSha = createHash("sha256").update(photo).digest("hex");
  });
  const BODY = { slot: "cdl_front" as const, content_type: "image/png" as const };

  it("refuses a capture id that is not an id, and touches neither storage nor the database", async () => {
    const rec = seed({}, { download: () => ({ data: new Blob([new Uint8Array(photo)]), error: null }) });
    const result = await confirmCapture(rec.client, TOKEN, "../../other-org/x", { ...BODY, sha256: photoSha }, NOW);
    expect(result).toMatchObject({ code: "capture_upload_failed" });
    // Nothing downloaded, nothing removed: the id never became part of a key.
    expect(rec.storageCalls()).toEqual([]);
    expect(rec.rpcs()).toEqual([]);
  });

  it("answers a picture over the ceiling by name, removes it, and stages nothing", async () => {
    const captureId = "99999999-8888-4777-8666-555555555555";
    const rec = seed({}, { download: () => ({ data: new Blob([new Uint8Array(photo)]), error: null }) });
    // A 3 × 3 picture against a ceiling of 4 — `captureVerification.test.ts` says why the real
    // number is not encoded here.
    const result = await confirmCapture(rec.client, TOKEN, captureId, { ...BODY, sha256: photoSha }, NOW, 4);
    expect(result).toMatchObject({ code: "capture_too_large" });
    expect(rec.rpcs()).toEqual([]);
    expect(rec.storageCalls().filter((c) => c.fn === "remove")[0]?.args[0]).toEqual([`${ORG}/${INVITATION}/${captureId}.png`]);
  });
});
