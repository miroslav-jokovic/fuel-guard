import { z } from "zod";
import { recordId } from "./recordId.js";
import type { UserRole } from "./constants.js";

/**
 * HazmatGuard API DTOs (plan H4). App-layer contracts live in `@silvicom/shared`, NEVER in `@hazmat/*`,
 * so the engine + data packages stay dependency-free and extractable (D3/G5).
 */

// ── /hazmat/calc — stateless placard calculator (also the H12 licensed-API surface) ──────────────
export const hazmatCalcRequestSchema = z.object({
  datasetVersion: z.string().optional(),
  load: z.record(z.string(), z.unknown()),
});
export type HazmatCalcRequest = z.infer<typeof hazmatCalcRequestSchema>;

export interface HazmatCalcResponse {
  engineVersion: string;
  datasetVersion: string;
  datasetProvisional: boolean;
  /** M7: the placard-art release version — provisional (SPECIMENS) until M10 (§11.7). */
  placardArtVersion?: string;
  verdict: unknown;
}

// ── GET /hazmat/products — HMT product lookup for the manual pickers (plan H5) ────────────────────
// The web app cannot import @hazmat/data (Node-only, ~2–4 MB whole-file JSON), so the picker resolves
// products through the API. One row per (HMT entry × pg-row) so a selection yields a canonical `hmtRef`
// directly (no second PG step in the common case). With no `q`, the curated fuel shortlist is returned
// (D4 launch scope); with `q`, the full HMT is searched by UN/NA number, PSN, or 'or'-alternate name.
//
// `refs` (comma-separated `hmtRef`s) asks for exactly those rows instead of a search: the document
// reader's calculator prefill (DOCUMENT-READER-PLAN §7A N6) holds the table's own `hmtRef` for each read
// line and needs the product it names, not a list to pick from. A ref the dataset does not hold is
// left out, so the line stays unresolved rather than taking a neighbour.
export const hazmatProductsQuerySchema = z.object({
  q: z.string().trim().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  refs: z
    .string()
    .transform((s) => s.split(",").map((r) => r.trim()).filter((r) => r.length > 0))
    .pipe(z.array(z.string().max(200)).min(1).max(50))
    .optional(),
});
export type HazmatProductsQuery = z.infer<typeof hazmatProductsQuerySchema>;

export interface HazmatProduct {
  /** Canonical engine reference `${entryId}#${pg ?? 'none'}` — drop straight into a LoadInput line. */
  hmtRef: string;
  entryId: string;
  idPrefix: "UN" | "NA";
  idNumber: string;
  /** Display id, e.g. "UN1203". */
  idLabel: string;
  /** Proper shipping name as printed (§172.101(c)). */
  psn: string;
  hazardClass: string | null;
  subsidiaryClasses: string[];
  pg: "I" | "II" | "III" | null;
  symbols: string[];
  /** Human-readable one-line label for the picker, e.g. "UN1203 · Gasoline · Class 3 · PG II". */
  label: string;
  /** true when this is one of the curated common-fuel rows (the no-query default set). */
  isFuelCommon: boolean;
  /**
   * On appendix B to §172.101, or one of the two UN3077/UN3082 entries SP 441 names (§172.322).
   *
   * The picker carries it so the form can ask about §171.8 concentration ONLY where the answer can
   * change anything — roughly 132 of 2,479 HMT entries plus the two n.o.s. ones. Asking every line
   * "is this a solution or mixture, and at what strength?" would be noise on the other 95%, and a
   * question people learn to skip is worse than no question.
   */
  isMarinePollutant: boolean;
  /**
   * Appendix B's "PP" column: true severe, false listed-but-not-severe, null when the entry is a
   * marine pollutant by SP-441 identity and the pollutant is a component nobody named. Null takes
   * the stricter 1% threshold.
   */
  marinePollutantSevere: boolean | null;
}

export interface HazmatProductsResponse {
  datasetVersion: string;
  products: HazmatProduct[];
}

// ── role sets ─────────────────────────────────────────────────────────────────
// The `hazmat` SECTION (auth.ts) gates general management (loads CRUD, documents). Clearing + review is
// TIGHTER — separation of duties (D6): dispatchers create loads, they do NOT clear them.
export const HAZMAT_REVIEW_ROLES: readonly UserRole[] = ["admin", "fleet_manager", "safety_manager"];

// ── shared enums (mirror the migration check constraints) ─────────────────────
export const hazmatTankStateSchema = z.enum(["loaded", "residue_uncleaned", "cleaned_and_purged"]);
export const hazmatCarrierRelationshipSchema = z.enum([
  "carrier_supplied_cargo_tank", "shipper_supplied_common_carrier", "private_carrier", "unknown",
]);
export const hazmatDocKindSchema = z.enum(["bol", "securement", "placard_photo", "special_permit", "other"]);

// ── POST /hazmat/loads ─────────────────────────────────────────────────────────
export const hazmatCreateLoadRequestSchema = z.object({
  id: recordId(), // client-generated (idempotency, 02 §10.2)
  vehicleId: recordId().nullable().default(null),
  trailerId: recordId().nullable().default(null),
  driverId: recordId().nullable().default(null),
  tankState: hazmatTankStateSchema.default("loaded"),
  carrierRelationship: hazmatCarrierRelationshipSchema.default("unknown"),
  plannedPickupAt: z.string().nullable().default(null),
  declaredLines: z.array(z.record(z.string(), z.unknown())).default([]), // LoadInput.lines
  specialPermitNumbers: z.array(z.string()).default([]),
  claimedNoPlacards: z.boolean().default(false),
  supersedesLoadId: recordId().nullable().default(null),
});
export type HazmatCreateLoadRequest = z.infer<typeof hazmatCreateLoadRequestSchema>;

// ── PATCH /hazmat/loads/:id (draft only — enforced by the state machine `canEditLoad`) ──────────
export const hazmatUpdateLoadRequestSchema = z
  .object({
    vehicleId: recordId().nullable().optional(),
    trailerId: recordId().nullable().optional(),
    driverId: recordId().nullable().optional(),
    tankState: hazmatTankStateSchema.optional(),
    carrierRelationship: hazmatCarrierRelationshipSchema.optional(),
    plannedPickupAt: z.string().nullable().optional(),
    declaredLines: z.array(z.record(z.string(), z.unknown())).optional(),
    specialPermitNumbers: z.array(z.string()).optional(),
    claimedNoPlacards: z.boolean().optional(),
  })
  .strict();
export type HazmatUpdateLoadRequest = z.infer<typeof hazmatUpdateLoadRequestSchema>;

// ── GET /hazmat/loads?status=&cursor=&limit= (keyset-paginated, 01 §9) ──────────
export const hazmatListLoadsQuerySchema = z.object({
  status: z.string().optional(),
  cursor: z.string().optional(), // opaque: the created_at of the last row on the previous page
  limit: z.coerce.number().int().min(1).max(100).default(25),
  /** "asc" = oldest-first (the review queue: longest-waiting at the top); default newest-first. */
  order: z.enum(["asc", "desc"]).default("desc"),
});
export type HazmatListLoadsQuery = z.infer<typeof hazmatListLoadsQuerySchema>;

// ── POST /hazmat/loads/:id/cancel — reason required (plan H4 state machine) ─────
export const hazmatCancelRequestSchema = z.object({ reason: z.string().min(1) });
export type HazmatCancelRequest = z.infer<typeof hazmatCancelRequestSchema>;

/**
 * `POST /api/hazmat/loads/:id/link` — say that this hazmat record describes that dispatch load
 * (H-C1, migration 0148).
 *
 * The link is what turns hazmat from a second product back into a property of a load: once it exists,
 * the hazmat workspace can open FROM the load rather than from a parallel list of its own.
 */
export const hazmatLinkLoadRequestSchema = z.object({ loadId: recordId() });
export type HazmatLinkLoadRequest = z.infer<typeof hazmatLinkLoadRequestSchema>;

export const hazmatLinkLoadResponseSchema = z.object({
  linked: recordId(),
  /** The record the link was taken from, when this one supersedes it. Null in the ordinary case. */
  unlinked: recordId().nullable(),
});
export type HazmatLinkLoadResponse = z.infer<typeof hazmatLinkLoadResponseSchema>;

// ── POST /hazmat/loads/:id/documents → registers a row + returns a signed upload URL ────────────
export const hazmatRegisterDocumentRequestSchema = z.object({
  id: recordId(), // client-generated document id (idempotent replay)
  kind: hazmatDocKindSchema,
  page: z.number().int().min(1).default(1),
  sha256: z.string().min(1),
  contentType: z.string().default("image/webp"),
  /** M6 driver capture provenance (DCE §7). Optional — managers registering documents omit it. */
  capture: z
    .object({
      configVersion: z.string(),
      mode: z.enum(["system_scanner", "raw_capture", "expo_camera"]),
      osEnhanced: z.boolean(),
      /**
       * sha256 over the ORIGINAL-of-record bytes (0133, restated by 0328) — NOT over the bytes being
       * uploaded to `storagePath`, which is what the sibling `sha256` above describes. The two are
       * equal on any capture that produced a single artifact, which is every capture before Phase 4.
       */
      integrityHash: z.string().min(1),
      quality: z.record(z.string(), z.unknown()),
      ocrEvidence: z.record(z.string(), z.unknown()).nullable().default(null),
      /**
       * D-SCAN11's three outputs, declared at registration because the server cannot measure them:
       * the upload happens afterwards, so a size the client does not state is a size nobody records.
       *
       * `archiveBytes` sizes the object being registered now. `original` declares that an untouched
       * ORIGINAL exists and will be uploaded separately — its hash is `integrityHash` above, so only
       * the size is new. Both optional: a manager registering a document has neither, and a driver
       * app older than Phase 4b sends neither. The server writes the original's columns only when
       * `original` is present, so a build that cannot produce one never claims one.
       */
      archiveBytes: z.number().int().nonnegative().optional(),
      original: z.object({ bytes: z.number().int().nonnegative() }).optional(),
      /**
       * Shadow-mode capture telemetry (D-SCAN10, plan Step 5.1) → `hazmat_documents.capture_metrics`.
       *
       * Deliberately `z.record(...)` rather than a mirrored shape, and this is the one place in this
       * file where that is the right answer. `CaptureTelemetry` is defined in
       * `packages/capture-engine`, which the driver, the web capture surface and the API all already
       * depend on; restating its fields here would create a second definition of a record whose
       * whole purpose is to be interpreted consistently months later by Step 5.2. The server does not
       * read it — it stores it — so the value of validating each field here is a shape check, and the
       * cost is a copy that drifts.
       */
      metrics: z.record(z.string(), z.unknown()).optional(),
    })
    .optional(),
});
export type HazmatRegisterDocumentRequest = z.infer<typeof hazmatRegisterDocumentRequestSchema>;

export interface HazmatRegisterDocumentResponse {
  documentId: string;
  storagePath: string;
  /** Supabase signed upload URL + token; the client PUTs the image to it. */
  uploadUrl: string;
  token: string;
  /**
   * Where the untouched ORIGINAL goes, present only when the request declared one (D-SCAN11).
   *
   * ⚠ **A signed upload URL is valid for two hours** (`storage-js`: "They are valid for 2 hours"),
   * and D-SCAN11 defers this upload until the driver reaches an unmetered connection — which may be
   * days. So this token is NOT the one a deferred upload should rely on. Registration is idempotent
   * (`onConflict: "id", ignoreDuplicates: true`, and the page cap excludes the row's own id), so the
   * client asks again when it is ready to upload and gets a fresh token. That property is what the
   * outbox already depends on for replay, and it is why no separate "give me a URL" endpoint exists.
   */
  original?: {
    storagePath: string;
    uploadUrl: string;
    token: string;
  };
}

// ── GET/PUT /hazmat/policy (admin-only write; H8 locks the OrgHazmatPolicy shape) ───────────────
/**
 * OrgHazmatPolicy — LOCKED (M5.1). Two keys exist because two behaviors exist; a key with no
 * consuming code is a lie waiting to be believed. `strictObject` makes PUT reject unknown keys —
 * a typo'd knob must 400, never be silently stored and silently ignored.
 *
 *   extractionEnabled           — the org-level kill-switch the extraction orchestrator reads, and the
 *                                 document reader's shipping-document reads (documentReadGate.ts).
 *   extractionMonthlyTokenBudget — the D17 monthly budget (null = unlimited), for both readers.
 *
 * Engine-side policy semantics (thresholds, auto-clear preferences) are a SEPARATE, later lock —
 * the engine's LoadInput.policy stays null in v1 and is audited as not_evaluated if provided
 * (M5.3), so nothing can smuggle behavior through an untyped bag.
 */
export const orgHazmatPolicySchema = z.strictObject({
  extractionEnabled: z.boolean().default(true),
  extractionMonthlyTokenBudget: z.number().int().positive().nullable().default(null),
});
export type OrgHazmatPolicy = z.infer<typeof orgHazmatPolicySchema>;

export const hazmatPolicyPutRequestSchema = z.strictObject({ policy: orgHazmatPolicySchema });
export type HazmatPolicyPutRequest = z.infer<typeof hazmatPolicyPutRequestSchema>;

// ── cargo-tank data — H-C2 (D-H3): the profile table, API and page are GONE. Capacity and
// compartments live on `trailers`/`vehicles` (shared/fleet.ts `trailerInputSchema`), entered on the
// Trailers page when a trailer is marked `tanker`, and read by the analysis paths via
// `readEquipmentKind`. Only the compartment shape survives here — it is the engine's input shape.
export const hazmatCompartmentSchema = z.object({
  index: z.number().int().min(1),
  capacityGal: z.number().nonnegative(),
});
export type HazmatCompartment = z.infer<typeof hazmatCompartmentSchema>;


// ── POST /hazmat/loads/:id/analyze — kicks off the in-process manual analysis (202 + runId) ─────
export interface HazmatAnalyzeResponse {
  /** Null while a record's BOL pages are read first (W5b): its run starts when the read ends. */
  runId: string | null;
}

// ── load + run read shapes (GET /hazmat/loads, /loads/:id, /loads/:id/runs) — plan H5 workspace ──
// Typed views of the DB rows (snake_case as returned by the service). The web app reads these; the
// verdict is the engine's Verdict (opaque here to keep @silvicom/shared free of @hazmat/* deps).
export interface HazmatLoadRow {
  id: string;
  org_id: string;
  vehicle_id: string | null;
  trailer_id: string | null;
  driver_id: string | null;
  status: string;
  tank_state: string;
  carrier_relationship: string;
  planned_pickup_at: string | null;
  declared_lines: unknown[];
  bol_fields: unknown | null;
  special_permit_numbers: string[] | null;
  claimed_no_placards: boolean;
  supersedes_load_id: string | null;
  /** The DISPATCH load this record belongs to (0148). Null for a record never linked to one. */
  load_id?: string | null;
  /** That load's human reference, attached by the list/detail read — never stored here. */
  load_ref?: string | null;
  /**
   * Detail read only (D-LW15): whether the CALLER may approve or send back this record — a HazmatGuard reviewer, or
   * the load's dispatcher for placards proposed from the driver's BOL. Server-decided; never a role list on screen.
   */
  canApprove?: boolean;
  /**
   * Detail read only (Q-LW6 (b)): for the load's dispatcher whose hazmat training is not current, the §172.704(a)
   * training types still missing — the screen says why Approve is not offered. Empty otherwise.
   */
  approveBlockedBy?: string[];
  /** The driver's read this record was proposed from (W6b, 0705); null for a record the office wrote. */
  source_read_id?: string | null;
  /**
   * Detail read only (D-LW7, D-LW16): the driver's newest photo of each side of the placarded truck, signed for five
   * minutes. Empty until the driver takes them.
   */
  placard_photos?: { slot: string; captured_at: string | null; uploaded_at: string; url: string | null }[];
  version: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface HazmatRunQualFinding {
  /** e.g. `driver_unqualified:medical`, `org_unqualified:phmsa_registration`. */
  code: string;
  message: string;
  citation: string;
}
/** §5 qualification-gate evidence recorded on a run (M3). */
export interface HazmatRunQualification {
  evalDate: string;
  usedFallback: boolean;
  driver: HazmatRunQualFinding[];
  org: HazmatRunQualFinding[];
}

/** A non-blocking advisory recorded on a run (D3): an engine conditional/warning/info finding, or the
 *  §10.3 "qualification evaluated at analysis time" note. Rendered as reviewer decision-support. */
export interface HazmatRunAdvisory {
  ruleId: string;
  tier: string;
  message: string;
  citations?: unknown[];
}
/** Extraction evidence recorded on a photo run (D3): what the model read, both vision passes, and the
 *  cross-validation flags — the audit trail behind a photo verdict. Null on manual runs. */
export interface HazmatRunExtraction {
  usable: boolean;
  usabilityReasons: string[];
  passA: unknown | null;
  passB: unknown | null;
  engineLineCount: number;
  flags: string[];
  engineLines: unknown[];
}

export interface HazmatRunRow {
  id: string;
  load_id: string;
  engine_version: string;
  dataset_version: string;
  /** The engine Verdict (or `{ error }` when analysis threw). Opaque at the shared boundary. */
  verdict: unknown;
  outcome: "green" | "flagged";
  flags: string[];
  input_hash: string;
  created_at: string;
  /** §5 qualification-gate evidence (M3): driver/org findings with citations. Null on pre-gate runs. */
  qualification?: HazmatRunQualification | null;
  /** Non-blocking advisories (D3): conditional/warning/info findings + the §10.3 eval-at-now note. */
  advisories?: HazmatRunAdvisory[] | null;
  /** Extraction evidence (D3, photo runs only): usability, both vision passes, cross-validation flags. */
  extraction?: HazmatRunExtraction | null;
}

export interface HazmatLoadsListResponse {
  loads: HazmatLoadRow[];
  nextCursor: string | null;
}
export interface HazmatRunsResponse {
  runs: HazmatRunRow[];
}

// ── GET /hazmat/loads/:id/documents — signed download urls for review evidence (plan H7) ──────────
export interface HazmatDocumentRow {
  id: string;
  kind: string;
  page: number;
  contentType: string | null;
  /** Short-lived signed download url (null if signing failed). */
  url: string | null;
}
export interface HazmatDocumentsResponse {
  documents: HazmatDocumentRow[];
}

// ── POST /hazmat/loads/:id/review — reviewer field action (the clear itself is POST /clear) ─────
export const hazmatReviewActionSchema = z.enum(["field_confirmed", "field_corrected", "cant_read", "rejected", "override"]);
export const hazmatReviewRequestSchema = z.object({
  runId: recordId(),
  action: hazmatReviewActionSchema,
  fieldPath: z.string().optional(),
  oldValue: z.unknown().optional(),
  newValue: z.unknown().optional(),
});
export type HazmatReviewRequest = z.infer<typeof hazmatReviewRequestSchema>;

// ── POST /hazmat/loads/:id/clear — the server enforces the full clearing gate (provisional block,
// unusable-read block, SP attestation, override reason) via checkHazmatClear AND composes the stored
// attestation itself via buildHazmatAttestation (D4) — a client-authored attestation string is never
// stored. `attestation` is accepted for backward compatibility and ignored server-side.
export const hazmatClearRequestSchema = z.object({
  runId: recordId(),
  /** Deprecated (D4): ignored — the server composes the attestation from the verified gate result. */
  attestation: z.string().optional(),
  overrideReason: z.string().nullable().default(null),
  spAcknowledged: z.boolean().default(false),
});
export type HazmatClearRequest = z.infer<typeof hazmatClearRequestSchema>;

// ── GET /api/me/hazmat/loads — the driver's own capture history (drivers-app hazmat hub) ──────────
// Parsed by the app with zod (D24, parse-not-cast). `latest_outcome` is the newest run's outcome or
// null while a load has never been analyzed.
export const meHazmatLoadRowSchema = z.object({
  id: z.string(),
  status: z.string(),
  created_at: z.string(),
  latest_outcome: z.string().nullable(),
  /**
   * The dispatch load the record belongs to (0148) — how a load's screen finds the placard check its BOL scan
   * proposed (W6d). Optional so an API older than the app still parses.
   */
  load_id: z.string().nullable().optional(),
  /**
   * The stop whose BOL the driver scanned to propose this record (W6b's read → photos → stop join), null for a
   * check the driver captured in the hazmat hub. Where the four-side placard photo is asked for (D-LW16).
   */
  placard_stop_id: z.string().nullable().optional(),
  /** Approved and at least one placard required — set only for a `cleared` record (D-LW16). */
  placards_required: z.boolean().nullable().optional(),
});
export type MeHazmatLoadRow = z.infer<typeof meHazmatLoadRowSchema>;

export const meHazmatLoadsResponseSchema = z.object({
  loads: z.array(meHazmatLoadRowSchema),
});
export type MeHazmatLoadsResponse = z.infer<typeof meHazmatLoadsResponseSchema>;
