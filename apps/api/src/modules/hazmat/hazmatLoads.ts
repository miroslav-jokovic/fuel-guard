import type { SupabaseClient } from "@supabase/supabase-js";
import {
  hazmatTransition, canEditLoad, isClearingEvent, checkHazmatClear, buildHazmatAttestation,
  type OrgHazmatPolicy,
  type HazmatLoadStatus, type HazmatLoadEvent,
  type HazmatCreateLoadRequest, type HazmatUpdateLoadRequest, type HazmatListLoadsQuery,
  type HazmatRegisterDocumentRequest, type HazmatRegisterDocumentResponse,
  type HazmatReviewRequest,
} from "@silvicom/shared";

/**
 * HazmatGuard load service (plan H4-3). Thin data layer over Supabase (service-role client; RLS is the
 * backstop for direct PostgREST, the route's requireRole is the API-layer gate). The load state machine
 * lives in `@silvicom/shared` (hazmatLifecycle) so it is pure + tested; this module enforces it against
 * the DB. Corrections never edit runs/reviews — those are immutable (H4-2 migration).
 */

export const HAZMAT_LOAD_COLUMNS =
  "id, org_id, vehicle_id, trailer_id, driver_id, status, tank_state, carrier_relationship, " +
  "planned_pickup_at, declared_lines, bol_fields, special_permit_numbers, claimed_no_placards, " +
  "supersedes_load_id, load_id, source_read_id, version, created_by, created_at, updated_at";

export type ServiceError = { error: string; code: string };
const err = (code: string, error: string): ServiceError => ({ error, code });

/**
 * `opts.sourceReadId` is service-only (W6b, 0704): the driver stop BOL read a proposal was made from. It is never on
 * the request contract — a client naming a read could occupy that read's one proposal slot (the unique index).
 * `userId` is null for a proposal whose driver has no app login.
 */
export async function createLoad(
  admin: SupabaseClient, orgId: string, userId: string | null, req: HazmatCreateLoadRequest,
  opts: { sourceReadId?: string } = {},
): Promise<{ id: string } | ServiceError> {
  const { error } = await admin.from("hazmat_loads").upsert({
    id: req.id, org_id: orgId, created_by: userId, source_read_id: opts.sourceReadId ?? null,
    vehicle_id: req.vehicleId, trailer_id: req.trailerId, driver_id: req.driverId,
    tank_state: req.tankState, carrier_relationship: req.carrierRelationship,
    planned_pickup_at: req.plannedPickupAt, declared_lines: req.declaredLines,
    special_permit_numbers: req.specialPermitNumbers, claimed_no_placards: req.claimedNoPlacards,
    supersedes_load_id: req.supersedesLoadId,
  }, { onConflict: "id", ignoreDuplicates: true }); // idempotent replay (client-UUID PK) — offline outbox re-drains safely
  if (error) return err("insert_failed", error.message);
  return { id: req.id };
}

export async function listLoads(
  admin: SupabaseClient, orgId: string, q: HazmatListLoadsQuery,
): Promise<{ rows: unknown[]; nextCursor: string | null }> {
  const asc = q.order === "asc";
  let query = admin.from("hazmat_loads").select(HAZMAT_LOAD_COLUMNS).eq("org_id", orgId);
  if (q.status) query = query.eq("status", q.status);
  // keyset (01 §9): asc → newer than the last seen (oldest-first); desc → older than the last seen.
  if (q.cursor) query = asc ? query.gt("created_at", q.cursor) : query.lt("created_at", q.cursor);
  query = query.order("created_at", { ascending: asc }).limit(q.limit + 1);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as unknown as Array<{ created_at: string; load_id?: string | null }>;
  const hasMore = rows.length > q.limit;
  const page = hasMore ? rows.slice(0, q.limit) : rows;
  const nextCursor = hasMore && page.length > 0 ? page[page.length - 1]!.created_at : null;
  return { rows: await withLoadRefs(admin, orgId, page), nextCursor };
}

/**
 * Attach the DISPATCH load's reference to each record (H-U3).
 *
 * The review queue is a work queue: a reviewer is being asked to clear a specific truckload, and
 * until now every row said "2 products" and nothing else — no load number, so the one identifier the
 * rest of the business uses to talk about that freight was the one thing missing. `hazmat_loads` has
 * carried `load_id` since 0148; nothing read it back.
 *
 * One batched read, mirroring the dispatch board's own hazmat lookup in the opposite direction, and
 * org-scoped in its own right because the service role bypasses RLS.
 */
async function withLoadRefs<T extends { load_id?: string | null }>(
  admin: SupabaseClient, orgId: string, rows: T[],
): Promise<Array<T & { load_ref: string | null }>> {
  const ids = [...new Set(rows.map((r) => r.load_id).filter((id): id is string => typeof id === "string"))];
  const refBy = new Map<string, string>();
  if (ids.length > 0) {
    const { data } = await admin.from("loads").select("id, ref").eq("org_id", orgId).in("id", ids);
    for (const l of (data ?? []) as Array<{ id: string; ref: string | null }>) {
      if (l.ref) refBy.set(l.id, l.ref);
    }
  }
  return rows.map((r) => ({ ...r, load_ref: r.load_id ? (refBy.get(r.load_id) ?? null) : null }));
}

/**
 * Map the RPC's SQLSTATEs to API results (H-C1). The distinction between HZ001 and HZ002 is worth
 * keeping: "your hazmat record does not exist" and "that load does not exist" send an operator to two
 * completely different places, and collapsing both into 404 is how a linking bug becomes unreportable.
 */
const LINK_ERRORS: Record<string, { code: string; message: string }> = {
  HZ001: { code: "not_found", message: "Hazmat record not found." },
  HZ002: { code: "load_not_found", message: "Load not found." },
  HZ003: {
    code: "already_linked",
    message: "That load is already linked to a different hazmat record. Unlink it first, or supersede the record that holds it.",
  },
};

/** Point a dispatch load at this hazmat record. The invariant — one CURRENT record per load, moved
 *  forward along the supersede chain and takeable from nowhere else — lives in `link_hazmat_load`
 *  (0148), not here: it needs a transaction and a row lock, which is the database's job. */
export async function linkDispatchLoad(
  admin: SupabaseClient, orgId: string, hazmatLoadId: string, loadId: string,
): Promise<{ linked: string; unlinked: string | null } | ServiceError> {
  const { data, error } = await admin.rpc("link_hazmat_load", {
    p_org: orgId, p_hazmat_load: hazmatLoadId, p_load: loadId,
  });
  if (error) {
    const mapped = LINK_ERRORS[error.code ?? ""];
    return mapped ? err(mapped.code, mapped.message) : err("link_failed", error.message);
  }
  const row = (Array.isArray(data) ? data[0] : data) as { linked: string; unlinked: string | null } | undefined;
  return { linked: row?.linked ?? hazmatLoadId, unlinked: row?.unlinked ?? null };
}

/** Detach the record from its dispatch load. Deliberately does NOT clear `loads.hazmat`: dispatch may
 *  have marked that load hazmat for its own reasons, and unlinking is not this endpoint's licence to
 *  overrule them. */
export async function unlinkDispatchLoad(
  admin: SupabaseClient, orgId: string, hazmatLoadId: string,
): Promise<{ ok: true } | ServiceError> {
  const { data } = await admin.from("hazmat_loads").select("id").eq("org_id", orgId).eq("id", hazmatLoadId).maybeSingle();
  if (!data) return err("not_found", "Load not found.");
  const { error } = await admin.from("hazmat_loads").update({ load_id: null }).eq("org_id", orgId).eq("id", hazmatLoadId);
  if (error) return err("update_failed", error.message);
  return { ok: true };
}

export async function getLoad(admin: SupabaseClient, orgId: string, loadId: string): Promise<unknown | null> {
  const { data } = await admin
    .from("hazmat_loads").select(HAZMAT_LOAD_COLUMNS)
    .eq("org_id", orgId).eq("id", loadId).maybeSingle();
  return data ?? null;
}

// M4.1: extraction (per-field evidence incl. pass-A regions), advisories, and the M3 qualification
// record ride along — the review UI is decision support, and evidence hidden from the reviewer is
// evidence that does not exist.
export const HAZMAT_RUN_COLUMNS =
  "id, load_id, engine_version, dataset_version, verdict, outcome, flags, advisories, extraction, qualification, input_hash, created_at";

/** Runs for a load, newest first — the analysis history (immutable). Powers the H5 detail verdict view. */
export async function listRuns(
  admin: SupabaseClient, orgId: string, loadId: string,
): Promise<{ rows: unknown[] } | ServiceError> {
  const { data: load } = await admin.from("hazmat_loads").select("id").eq("org_id", orgId).eq("id", loadId).maybeSingle();
  if (!load) return err("not_found", "Load not found.");
  const { data, error } = await admin
    .from("hazmat_runs").select(HAZMAT_RUN_COLUMNS)
    .eq("org_id", orgId).eq("load_id", loadId)
    .order("created_at", { ascending: false });
  if (error) return err("query_failed", error.message);
  return { rows: (data ?? []) as unknown[] };
}

function mapPatch(patch: HazmatUpdateLoadRequest): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (patch.vehicleId !== undefined) out.vehicle_id = patch.vehicleId;
  if (patch.trailerId !== undefined) out.trailer_id = patch.trailerId;
  if (patch.driverId !== undefined) out.driver_id = patch.driverId;
  if (patch.tankState !== undefined) out.tank_state = patch.tankState;
  if (patch.carrierRelationship !== undefined) out.carrier_relationship = patch.carrierRelationship;
  if (patch.plannedPickupAt !== undefined) out.planned_pickup_at = patch.plannedPickupAt;
  if (patch.declaredLines !== undefined) out.declared_lines = patch.declaredLines;
  if (patch.specialPermitNumbers !== undefined) out.special_permit_numbers = patch.specialPermitNumbers;
  if (patch.claimedNoPlacards !== undefined) out.claimed_no_placards = patch.claimedNoPlacards;
  return out;
}

export async function updateLoad(
  admin: SupabaseClient, orgId: string, loadId: string, patch: HazmatUpdateLoadRequest,
): Promise<{ ok: true } | ServiceError> {
  const { data } = await admin.from("hazmat_loads").select("status").eq("org_id", orgId).eq("id", loadId).maybeSingle();
  if (!data) return err("not_found", "Load not found.");
  if (!canEditLoad((data as { status: HazmatLoadStatus }).status)) {
    return err("not_editable", "Only a draft load may be edited; cleared loads are immutable — create a new load (link supersedes_load_id).");
  }
  const dbPatch = mapPatch(patch);
  if (Object.keys(dbPatch).length === 0) return { ok: true };
  const { error } = await admin.from("hazmat_loads").update(dbPatch).eq("org_id", orgId).eq("id", loadId);
  if (error) return err("update_failed", error.message);
  return { ok: true };
}

/** Apply a state-machine event to a load. Clearing events are refused on a provisional dataset (H1.6/D2). */
export async function transitionLoad(
  admin: SupabaseClient, orgId: string, loadId: string, event: HazmatLoadEvent,
  opts: { datasetProvisional?: boolean } = {},
): Promise<{ to: HazmatLoadStatus } | ServiceError> {
  const { data } = await admin.from("hazmat_loads").select("status").eq("org_id", orgId).eq("id", loadId).maybeSingle();
  if (!data) return err("not_found", "Load not found.");
  const from = (data as { status: HazmatLoadStatus }).status;
  const t = hazmatTransition(from, event);
  if (!t.ok) return err("illegal_transition", t.error ?? "Illegal transition.");
  if (isClearingEvent(event) && opts.datasetProvisional) {
    return err("provisional_dataset",
      "Clearing is refused: the active regulatory dataset is provisional (not second-source-verified). No load may be auto-cleared or attested against it (H1.6/D2).");
  }
  const { error } = await admin.from("hazmat_loads").update({ status: t.to }).eq("org_id", orgId).eq("id", loadId);
  if (error) return err("update_failed", error.message);
  return { to: t.to as HazmatLoadStatus };
}

/** D19 (§14.1): hard cap on documents per load, enforced at registration — never at extraction,
 *  where the spend has already been queued. 10 pages × 2 models = 20 vision calls is the ceiling
 *  one load may cost. */
export const MAX_BOL_PAGES = 10;

export async function registerDocument(
  admin: SupabaseClient, orgId: string, userId: string, loadId: string, req: HazmatRegisterDocumentRequest,
): Promise<HazmatRegisterDocumentResponse | ServiceError> {
  const { data: load } = await admin.from("hazmat_loads").select("id").eq("org_id", orgId).eq("id", loadId).maybeSingle();
  if (!load) return err("not_found", "Load not found.");
  // D19: idempotent replay of an already-registered id must not count against the cap.
  const { count } = await admin.from("hazmat_documents")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId).eq("load_id", loadId).neq("id", req.id);
  if ((count ?? 0) >= MAX_BOL_PAGES) {
    return err("too_many_pages", `A load may carry at most ${MAX_BOL_PAGES} documents (D19 spend cap). Remove or supersede before adding more.`);
  }
  const ext = req.contentType === "image/jpeg" ? "orig.jpg" : "webp";
  const storagePath = `${orgId}/${loadId}/${req.id}.${ext}`;
  const { data: signed, error: signErr } = await admin.storage.from("hazmat").createSignedUploadUrl(storagePath);
  if (signErr || !signed) return err("sign_failed", signErr?.message ?? "Failed to sign upload URL.");
  const row: Record<string, unknown> = {
    id: req.id, org_id: orgId, load_id: loadId, kind: req.kind, page: req.page,
    storage_path: storagePath, sha256: req.sha256, uploaded_by: userId,
    content_type: req.contentType, // D1: recorded at registration; consumers no longer guess
  };
  if (req.capture) {
    // M6 driver capture: persist the on-device usability/scan provenance (DCE §7). `quality` reuses the
    // column 0092 already provisioned; the rest land in 0133's additive columns.
    row.quality = req.capture.quality;
    row.capture_config_version = req.capture.configVersion;
    row.capture_mode = req.capture.mode;
    row.os_enhanced = req.capture.osEnhanced;
    row.integrity_hash = req.capture.integrityHash;
    row.ocr_evidence = req.capture.ocrEvidence ?? null;
    if (req.capture.archiveBytes !== undefined) row.archive_bytes = req.capture.archiveBytes;
    // D-SCAN10 / Step 5.1: the shadow-mode record Step 5.2 derives every threshold from. Stored, never
    // read by the request path — a column rather than a table because it is one document's own
    // provenance and a second RLS surface would be a second thing to get wrong (0326's header).
    if (req.capture.metrics !== undefined) row.capture_metrics = req.capture.metrics;
  }
  // ── D-SCAN11's ORIGINAL of record (columns from 0327) ────────────────────────────────────────
  // Computed here, at registration, alongside the archive's: `hazmat_documents` is insert-only
  // evidence, so a path that is not known at INSERT is a path that can never be recorded without an
  // UPDATE the table has no policy for.
  //
  // ⚠ **Why the key is `.original.jpg` and not `.orig.jpg`, which is what the plan wrote.**
  // §4 Step 4b of SCANNER-UPGRADE-PLAN.md names the two keys `{id}.orig.jpg` and
  // `{id}.archive.webp`. The first is already taken — `storagePath` above has used `{id}.orig.jpg`
  // for every `image/jpeg` registration since this function was written, where `orig` meant "the
  // original upload" back when a capture produced exactly one artifact. Following the plan literally
  // would put both artifacts at the same key, and the failure would be SILENT rather than loud: the
  // `hazmat` bucket denies overwrite, so the second upload returns "already exists", and the outbox
  // handler treats already-exists as success on purpose (it is what makes a re-drained record a
  // no-op instead of a duplicate). The original would never upload and every layer would report that
  // it had. Renaming the archive's key to something clearer is the tidier repair and is deliberately
  // NOT done: every existing row's `storage_path` is that string, and rewriting a stored key is a
  // data migration on an insert-only evidence table to fix a name that stops misleading anyone the
  // moment this comment exists.
  let original: { storagePath: string; uploadUrl: string; token: string } | null = null;
  if (req.capture?.original) {
    const originalPath = `${orgId}/${loadId}/${req.id}.original.jpg`;
    const { data: signedOriginal, error: originalErr } = await admin.storage.from("hazmat").createSignedUploadUrl(originalPath);
    if (originalErr || !signedOriginal) return err("sign_failed", originalErr?.message ?? "Failed to sign the original's upload URL.");
    original = { storagePath: originalPath, uploadUrl: signedOriginal.signedUrl, token: signedOriginal.token };
    row.original_storage_path = originalPath;
    row.original_bytes = req.capture.original.bytes;
  }
  const { error } = await admin.from("hazmat_documents").upsert(row, { onConflict: "id", ignoreDuplicates: true });
  if (error) return err("insert_failed", error.message);
  return {
    documentId: req.id, storagePath, uploadUrl: signed.signedUrl, token: signed.token,
    ...(original ? { original: { storagePath: original.storagePath, uploadUrl: original.uploadUrl, token: original.token } } : {}),
  };
}


/** BOL/securement documents for a load, each with a short-lived signed DOWNLOAD url (review evidence, H7). */
export async function listDocuments(
  admin: SupabaseClient, orgId: string, loadId: string,
): Promise<{ rows: Array<{ id: string; kind: string; page: number; contentType: string | null; url: string | null }> } | ServiceError> {
  const { data: load } = await admin.from("hazmat_loads").select("id").eq("org_id", orgId).eq("id", loadId).maybeSingle();
  if (!load) return err("not_found", "Load not found.");
  const { data, error } = await admin
    .from("hazmat_documents").select("id, kind, page, content_type, storage_path")
    .eq("org_id", orgId).eq("load_id", loadId).order("page", { ascending: true });
  if (error) return err("query_failed", error.message);
  const docs = (data ?? []) as Array<{ id: string; kind: string; page: number; content_type: string | null; storage_path: string }>;
  // D20: ONE batch Storage call for the whole load, not one round trip per row.
  const byPath = new Map<string, string>();
  if (docs.length > 0) {
    const { data: signed } = await admin.storage.from("hazmat")
      .createSignedUrls(docs.map((d) => d.storage_path), 300); // 5-min TTL
    for (const s of signed ?? []) if (s.signedUrl && s.path) byPath.set(s.path, s.signedUrl);
  }
  const rows = docs.map((d) => ({
    id: d.id, kind: d.kind, page: d.page, contentType: d.content_type,
    url: byPath.get(d.storage_path) ?? null,
  }));
  return { rows };
}

export async function getPolicy(admin: SupabaseClient, orgId: string): Promise<unknown | null> {
  const { data } = await admin
    .from("hazmat_policies").select("policy, updated_at, updated_by")
    .eq("org_id", orgId).maybeSingle();
  return data ?? null;
}

export async function putPolicy(
  admin: SupabaseClient, orgId: string, userId: string, policy: OrgHazmatPolicy,
): Promise<{ ok: true } | ServiceError> {
  const { error } = await admin.from("hazmat_policies").upsert({
    org_id: orgId, policy, updated_by: userId, updated_at: new Date().toISOString(),
  });
  if (error) return err("upsert_failed", error.message);
  return { ok: true };
}


export async function recordReview(
  admin: SupabaseClient, orgId: string, userId: string, loadId: string, req: HazmatReviewRequest,
): Promise<{ ok: true; to?: HazmatLoadStatus } | ServiceError> {
  const { data: run } = await admin.from("hazmat_runs").select("id").eq("org_id", orgId).eq("load_id", loadId).eq("id", req.runId).maybeSingle();
  if (!run) return err("not_found", "Run not found for this load.");
  const { error } = await admin.from("hazmat_reviews").insert({
    org_id: orgId, load_id: loadId, run_id: req.runId, reviewer_id: userId,
    action: req.action, field_path: req.fieldPath ?? null, old_value: req.oldValue ?? null, new_value: req.newValue ?? null,
  });
  if (error) return err("insert_failed", error.message);
  if (req.action === "rejected") {
    const t = await transitionLoad(admin, orgId, loadId, "review_rejected");
    if ("error" in t) return t;
    return { ok: true, to: t.to };
  }
  return { ok: true };
}

/**
 * Clear a load after review — the ONLY auto/attested path to `cleared` from `needs_review`. Refused on a
 * provisional dataset (H1.6/D2, via transitionLoad). The attestation is recorded as an immutable review
 * row; the route additionally writes it to audit_logs, so the attestation survives even if this insert
 * races (a future SECURITY DEFINER RPC would make the transition+review atomic — noted for post-pilot).
 */
export interface ClearOptions {
  overrideReason: string | null;
  spAcknowledged: boolean;
  datasetProvisional: boolean;
}
/**
 * Clear a load — the ONLY attested path to `cleared`. The FULL fail-closed gate (D2/D8) is enforced HERE,
 * server-side, via the shared `checkHazmatClear`: a UI-only guard is not a guard. A violation run demands
 * an override reason (and records an `override` review row for the H12 report); a special-permit load
 * demands the SP acknowledgement; an unusable-read or provisional-dataset run cannot clear at all.
 */
export async function clearLoad(
  admin: SupabaseClient, orgId: string, userId: string, loadId: string, runId: string, opts: ClearOptions,
): Promise<{ to: HazmatLoadStatus } | ServiceError> {
  const { data: run } = await admin
    .from("hazmat_runs").select("id, flags").eq("org_id", orgId).eq("load_id", loadId).eq("id", runId).maybeSingle();
  if (!run) return err("not_found", "Run not found for this load.");
  const { data: load } = await admin
    .from("hazmat_loads").select("special_permit_numbers").eq("org_id", orgId).eq("id", loadId).maybeSingle();
  const flags = ((run as { flags?: string[] }).flags ?? []) as string[];
  const specialPermits = ((load as { special_permit_numbers?: string[] } | null)?.special_permit_numbers ?? []) as string[];

  const check = checkHazmatClear({ flags, datasetProvisional: opts.datasetProvisional, specialPermits, overrideReason: opts.overrideReason, spAcknowledged: opts.spAcknowledged });
  if (!check.ok) {
    // provisional/unusable → 409 (state); missing override/SP → 400 (bad request).
    const code = check.code === "provisional_dataset" ? "provisional_dataset" : check.code === "document_unusable" ? "not_clearable" : "attestation_incomplete";
    return err(code, check.message ?? "This load cannot be cleared.");
  }

  // A cleared violation is recorded as an explicit override review row (surfaced in the H12 report).
  if (check.requiresOverride) {
    await admin.from("hazmat_reviews").insert({
      org_id: orgId, load_id: loadId, run_id: runId, reviewer_id: userId, action: "override", new_value: (opts.overrideReason ?? "").trim(),
    });
  }

  const t = await transitionLoad(admin, orgId, loadId, "review_cleared", { datasetProvisional: opts.datasetProvisional });
  if ("error" in t) return t;
  // D4: the SERVER composes the attestation from what the gate actually verified — the client's
  // string is never stored. A client that could write its own attestation could write a weaker one.
  const attestation = buildHazmatAttestation(check, specialPermits, opts.overrideReason ?? "");
  const { error } = await admin.from("hazmat_reviews").insert({
    org_id: orgId, load_id: loadId, run_id: runId, reviewer_id: userId, action: "cleared", attestation,
  });
  if (error) return err("insert_failed", error.message);

  // M4.3 (D5): clearing a superseding load retires the load it replaces (cleared → superseded).
  // Best-effort by design: the new load IS cleared either way; a predecessor in any other state
  // simply isn't transitioned (the illegal-transition result is recorded, not thrown).
  const { data: withPred } = await admin.from("hazmat_loads")
    .select("supersedes_load_id").eq("org_id", orgId).eq("id", loadId).maybeSingle();
  const predecessorId = (withPred as { supersedes_load_id: string | null } | null)?.supersedes_load_id ?? null;
  if (predecessorId) {
    const sup = await transitionLoad(admin, orgId, predecessorId, "supersede");
    if ("error" in sup) console.warn(`[hazmat] predecessor ${predecessorId} not superseded: ${sup.error}`);
  }
  return { to: t.to };
}

/**
 * W5 (LOAD-WIZARD-PLAN D-LW1): the reader's read of a driver's own hazmat check is attached to that record while it
 * is still `extracting` — its `source_read_id` (so every run holds it for a person, D-LW2.7, and the office sees the
 * pages beside it) and, only when the read passed every check, the lines it proposes. The status guard makes a late
 * or replayed job a no-op on a record a person has already moved on. `duplicate` is 0704's unique index: the same
 * paper already proposed another record, so this one is attached to nothing and the caller blocks it instead.
 */
export async function attachCaptureRead(
  admin: SupabaseClient, orgId: string, id: string, sourceReadId: string, declaredLines: unknown[] | null,
): Promise<"attached" | "not_extracting" | "duplicate"> {
  const { data, error } = await admin
    .from("hazmat_loads")
    .update({ source_read_id: sourceReadId, ...(declaredLines ? { declared_lines: declaredLines } : {}) })
    .eq("org_id", orgId).eq("id", id).eq("status", "extracting")
    .select("id");
  if (error) {
    if (error.code === "23505") return "duplicate";
    throw new Error(`hazmat_loads capture read: ${error.message}`);
  }
  return (data ?? []).length ? "attached" : "not_extracting";
}
