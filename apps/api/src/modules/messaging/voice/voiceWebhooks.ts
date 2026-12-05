import { Router, type Request, type Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isRecordId } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { asyncHandler } from "../../../lib/http.js";
import { verifyTelnyxSignature } from "../../../lib/telnyxSignature.js";
import { closesUnanswered, recordAmd, recordCallOptOut, recordCallStatus, recordConversation, settleCall, type CallParams, type SettleDeps } from "./callEvents.js";
import { readCallByRef, type CallRow } from "./callLedger.js";

/**
 * `/api/webhooks/voice/*` — what Telnyx tells us about an automated call (ORC-V1, D-ORC75; checklist C12–C14).
 *
 * ── EVERY REQUEST IS VERIFIED (C12) ─────────────────────────────────────────────────────────────────
 * Ed25519 with `telnyxSignature.ts`, the SMS route's rule: unverifiable = 401, changes nothing. A POST is signed over
 * `timestamp|rawBody`; a GET over `timestamp|<query string>` (measured on the 2026-12-04 test calls: an empty body
 * fails, the query string verifies). All 95 requests of the nine test calls carried a valid signature, tool requests
 * included — so there is no unsigned path to allow.
 *
 * ── WHICH CALL (the binding) ────────────────────────────────────────────────────────────────────────
 * Each callback URL carries `ref`, our ledger id, set at the dial (telnyxVoice.ts). A POST's query string is NOT
 * signed, so `ref` alone could be swapped on a replayed request; the signed body's CallSid must equal the id Telnyx
 * returned at the dial (`provider_message_id`). A callback that arrives before that id is stored (Telnyx can call
 * back before its own dial response reaches us) is answered 503, which Telnyx retries. One exception, stated: the
 * assistant's `record_opt_out` tool sends only its arguments, so it is bound by `ref` (from `{{call_ref}}`) and the
 * `x-telnyx-call-control-id` header is compared and logged, not required — an opt-out is the direction a mistake may
 * err in, and the post-call scan writes it anyway (C14).
 *
 * ── ANSWER AT ONCE (C13) ────────────────────────────────────────────────────────────────────────────
 * Every verified request is answered 200 unless we want a retry; the facts are recorded once per key, so a
 * duplicate is a no-op, and status is derived from the set, so order does not matter. The facts webhook is not
 * here: D-ORC98 sends the facts in the dial request.
 */

export interface VoiceWebhookDeps {
  env: (req: Request) => Env;
  admin: (env: Env) => SupabaseClient;
  settle: (env: Env, admin: SupabaseClient) => SettleDeps;
  now?: () => Date;
}

type Raw = { rawBody?: Buffer };

/** Exactly what Telnyx signed: the raw body for a POST, the query string for a GET. */
export function signedBytes(req: Request): Buffer[] | null {
  if (req.method === "GET") {
    const q = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?") + 1) : "";
    // Both spellings of the same signed string: with and without the leading "?". Neither can be forged.
    return [Buffer.from(q, "utf8"), Buffer.from(`?${q}`, "utf8")];
  }
  const raw = (req as unknown as Raw).rawBody ?? (Buffer.isBuffer(req.body) ? (req.body as Buffer) : undefined);
  return raw ? [raw] : null;
}

export function verified(env: Env, req: Request, nowSeconds?: number): boolean {
  const bytes = signedBytes(req);
  if (!bytes) return false;
  return bytes.some((b) => verifyTelnyxSignature(env.TELNYX_PUBLIC_KEY, b, req.header("telnyx-signature-ed25519"), req.header("telnyx-timestamp"), nowSeconds));
}

/** The callback's fields: TeXML posts a form, the AI events post JSON, a GET carries them in the query. */
export function callParams(req: Request): CallParams {
  if (req.method === "GET") return { ...(req.query as Record<string, unknown>) };
  if (Buffer.isBuffer(req.body)) return Object.fromEntries(new URLSearchParams(req.body.toString("utf8")));
  return (req.body ?? {}) as CallParams;
}

/** The call id the signed body names, under whichever name this callback uses. */
export function signedCallSid(p: CallParams): string | null {
  const payload = (p.data as { payload?: Record<string, unknown> } | undefined)?.payload;
  for (const v of [p.CallSid, p.call_sid, p.CallControlId, p.call_control_id, payload?.call_control_id, payload?.call_sid]) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

type Bound = { call: CallRow } | { status: number; reason: string };

async function bind(req: Request, admin: SupabaseClient, p: CallParams, needSid: boolean): Promise<Bound> {
  const ref = String(req.query.ref ?? "");
  if (!isRecordId(ref)) return { status: 200, reason: "no_ref" };
  const call = await readCallByRef(admin, ref);
  if (!call) return { status: 200, reason: "unknown_call" };
  if (!needSid) return { call };
  if (!call.callSid) return { status: 503, reason: "dial_not_settled" };
  const sid = signedCallSid(p);
  if (sid !== call.callSid) {
    console.warn(`[voice] callback for ${call.id} names ${sid ? "another call" : "no call"} — not recorded`);
    return { status: 200, reason: "unbound" };
  }
  return { call };
}

export function voiceWebhooksRouter(deps: VoiceWebhookDeps): Router {
  const router = Router();
  const now = () => (deps.now ?? (() => new Date()))().toISOString();

  const handle = (needSid: boolean, act: (call: CallRow, p: CallParams, env: Env, admin: SupabaseClient, res: Response, req: Request) => Promise<void>) =>
    asyncHandler(async (req: Request, res: Response) => {
      const env = deps.env(req);
      if (!verified(env, req)) {
        res.status(401).json({ ok: false });
        return;
      }
      const admin = deps.admin(env);
      const p = callParams(req);
      const b = await bind(req, admin, p, needSid);
      if ("status" in b) {
        res.status(b.status).json({ ok: b.status === 200, ignored: b.reason });
        return;
      }
      await act(b.call, p, env, admin, res, req);
      if (!res.headersSent) res.json({ ok: true });
    });

  // Status callbacks: initiated … completed / no-answer / busy / canceled / failed, then analyzed (cost).
  router.post("/status", handle(true, async (call, p, env, admin) => {
    await recordCallStatus(admin, call, p, now());
    await recordConversation(admin, call, p); // a history update may arrive on this URL too; a no-op without messages
    const status = String(p.CallStatus ?? p.call_status ?? "").toLowerCase();
    if (closesUnanswered(p) || status === "analyzed") await settleCall(admin, call, deps.settle(env, admin), now());
  }));

  // Asynchronous answering-machine detection (`AsyncAmdStatusCallback`).
  router.post("/amd", handle(true, async (call, p, _env, admin) => {
    const by = p.AnsweredBy ?? p.answered_by;
    if (typeof by === "string") await recordAmd(admin, call, by, now());
  }));

  // The TeXML app's own voice_url, which Telnyx GETs with the AMD result (test log: 9 of 95 requests).
  router.get("/texml", handle(true, async (call, p, _env, admin) => {
    const by = p.AnsweredBy;
    if (typeof by === "string") await recordAmd(admin, call, by, now());
  }));

  // Conversation callbacks (`conversation_created`, `conversation_ended`) and the live history stream (D-ORC97).
  router.post("/conversation", handle(true, async (call, p, env, admin) => {
    await recordConversation(admin, call, p);
    const event = String(p.EventType ?? p.event_type ?? (p.data as { event_type?: string } | undefined)?.event_type ?? p.ConversationStatus ?? "").toLowerCase();
    if (event.includes("ended")) await settleCall(admin, call, deps.settle(env, admin), now());
  }));

  // The assistant's `record_opt_out` tool (D-ORC73): written FIRST, then the assistant says goodbye and hangs up.
  router.post("/tool/record_opt_out", handle(false, async (call, p, env, admin, res, req) => {
    const header = req.header("x-telnyx-call-control-id");
    if (header && call.callSid && header !== call.callSid) console.warn(`[voice] opt-out tool for ${call.id}: call-control id differs from the dialled call (recorded anyway)`);
    const words = typeof p.what_they_said === "string" ? p.what_they_said : "stop calling";
    await recordCallOptOut(admin, call, words, "tool", now(), deps.settle(env, admin).driverPhone);
    res.json({ result: "recorded" });
  }));

  return router;
}
