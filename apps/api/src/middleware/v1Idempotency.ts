import { createHash } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apiError } from "../lib/http.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { getAppLocals } from "../lib/appLocals.js";

/**
 * `Idempotency-Key` on `/v1` writes (INTEGRATION-API-PLAN API-4i part 2, D-API7, D-API13; the store is
 * migration 0698).
 *
 * ── WHAT A CALLER GETS ──────────────────────────────────────────────────────────────────────────
 * A partner whose write timed out cannot know whether it happened. With a key, it simply sends the same
 * request again: the first answer comes back (`Idempotent-Replayed: true`), and the write never runs
 * twice. Required on POST — a create is the write a blind retry duplicates. Optional on PUT, PATCH and
 * DELETE, which are naturally repeatable but still benefit when a caller sends one.
 *
 *   400 idempotency_key_required   a POST without the header, or a key outside 1–255 visible characters
 *   409 idempotency_in_progress    the first request with this key is still running; retry shortly
 *   422 idempotency_key_reused     this key was used for a DIFFERENT request (method, path or body)
 *   503 unavailable                the store could not be reached — the write is NOT run unprotected
 *
 * ── WHAT IS HASHED ──────────────────────────────────────────────────────────────────────────────
 * The method, the full path with its query, and the body's RAW bytes (`rawBody`, which `mountBodyParsers`
 * keeps for webhook signatures). Raw rather than re-serialised JSON: the caller retries by resending its
 * bytes, and two bodies that parse alike but differ as bytes are two requests as far as the caller knows.
 *
 * ── WHAT IS STORED ──────────────────────────────────────────────────────────────────────────────
 * The first answer below 500, status and JSON body, written BEFORE it is sent, so a retry arriving after
 * the caller saw the answer always replays it. A 5xx is not an answer worth repeating: the key is released
 * instead, and the retry runs fresh. A key is the CALLER's — the token, or the signed-in person.
 *
 * ⚠ `/v1` has no writes yet. This runs on every `/v1` request and passes reads straight through; the
 * first write (API-5w) inherits it with no edit here.
 */

const KEY_SHAPE = /^[\x21-\x7e]{1,255}$/;
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

type Claim = { outcome: "claimed" | "replay" | "in_progress" | "mismatch"; response_status: number | null; response_body: unknown };

interface Caller {
  org: string;
  kind: "api_key" | "session";
  id: string;
}

function callerOf(req: Request): Caller {
  return req.apiKey
    ? { org: req.auth!.orgId!, kind: "api_key", id: req.apiKey.id }
    : { org: req.auth!.orgId!, kind: "session", id: req.auth!.userId };
}

/** SHA-256 over method, path-with-query and the raw body. Pure; exported for the test. */
export function requestHash(method: string, url: string, rawBody: Buffer | undefined): string {
  return createHash("sha256")
    .update(`${method}\n${url}\n`)
    .update(rawBody ?? Buffer.alloc(0))
    .digest("hex");
}

function callerArgs(c: Caller, key: string) {
  return { p_org_id: c.org, p_principal_kind: c.kind, p_principal_id: c.id, p_key: key };
}

export async function v1Idempotency(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!WRITES.has(req.method)) return next();

  const key = req.get("idempotency-key");
  if (key === undefined) {
    if (req.method !== "POST") return next();
    res.status(400).json(apiError("idempotency_key_required", "Send an Idempotency-Key header with every POST: a unique value per attempt, reused only to retry that attempt."));
    return;
  }
  if (!KEY_SHAPE.test(key)) {
    res.status(400).json(apiError("idempotency_key_required", "Idempotency-Key must be 1–255 visible characters with no spaces."));
    return;
  }

  const admin: SupabaseClient = getSupabaseAdmin(getAppLocals(req).env);
  const caller = callerOf(req);
  const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody;
  const { data, error } = await admin.rpc("api_idempotency_claim", {
    ...callerArgs(caller, key),
    p_method: req.method,
    p_path: req.originalUrl,
    p_hash: requestHash(req.method, req.originalUrl, rawBody),
  });
  const claim = (Array.isArray(data) ? data[0] : data) as Claim | null;
  if (error || !claim) {
    console.error(`[v1-idempotency] claim failed: ${error?.message ?? "no row"}`);
    res.status(503).json(apiError("unavailable", "The request could not be checked against earlier retries, so it was not run. Retry shortly with the same key."));
    return;
  }

  if (claim.outcome === "replay") {
    res.setHeader("Idempotent-Replayed", "true");
    res.status(claim.response_status ?? 200);
    if (claim.response_body === null) res.end();
    else res.json(claim.response_body);
    return;
  }
  if (claim.outcome === "in_progress") {
    res.setHeader("Retry-After", "1");
    res.status(409).json(apiError("idempotency_in_progress", "The first request with this Idempotency-Key is still running. Retry shortly with the same key."));
    return;
  }
  if (claim.outcome === "mismatch") {
    res.status(422).json(apiError("idempotency_key_reused", "This Idempotency-Key was already used for a different request. Use a new key for a new request."));
    return;
  }

  // Claimed: record the answer on its way out. `res.json` is wrapped so the store is written before the
  // caller can see the answer; a response sent another way (an empty 204) is recorded when it finishes.
  const send = res.json.bind(res);
  let settled = false;
  const settle = async (status: number, body: unknown) => {
    settled = true;
    const rpc = status < 500
      ? admin.rpc("api_idempotency_complete", { ...callerArgs(caller, key), p_status: status, p_body: body ?? null })
      : admin.rpc("api_idempotency_release", callerArgs(caller, key));
    const { error: storeError } = await rpc;
    if (storeError) console.error(`[v1-idempotency] storing the ${status} answer failed: ${storeError.message}`);
  };
  res.json = (body: unknown) => {
    void settle(res.statusCode, body).finally(() => send(body));
    return res;
  };
  res.on("finish", () => {
    if (!settled) void settle(res.statusCode, null);
  });
  next();
}
