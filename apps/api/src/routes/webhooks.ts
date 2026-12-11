import { Router } from "express";
import { asyncHandler } from "../lib/http.js";
import { getSupabaseAdmin } from "../lib/supabaseAdmin.js";
import { getAppLocals } from "../lib/appLocals.js";
import { processSamsaraWebhook } from "../modules/samsara/index.js";
import { handleInboundSms, recordDeliveryReceipt } from "../modules/recruiting/index.js";
import { handleAlertInboundSms, handleDriverLineInboundSms, recordAlertTextReceipt, recordDriverSmsReceipt, voiceSettleDeps, voiceWebhooksRouter } from "../modules/messaging/index.js";
import { inboundSmsLine, parseTelnyxDeliveryReceipt, parseTelnyxInboundSms } from "../lib/sms.js";
import { verifyTelnyxSignature } from "../lib/telnyxSignature.js";
import { receiveDelivery } from "../modules/fleetpal/index.js";
import { dispatchJob } from "../queue/dispatch.js";
import { openDriverStopCases } from "../orchestration/driverStopCases.js";
import { driverBreakdownTextDeps, openDriverBreakdownTexts } from "../orchestration/driverBreakdownTexts.js";
import { isRecordId } from "@silvicom/shared";

/** Inbound integration webhooks. No user auth — authenticated by provider signature instead. */
export function webhooksRouter(): Router {
  const router = Router();

  // Samsara alert webhook (sudden fuel-level drop → siphoning signal).
  router.post(
    "/samsara",
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      const admin = getSupabaseAdmin(env);
      const rawBody: Buffer =
        (req as unknown as { rawBody?: Buffer }).rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}));
      const result = await processSamsaraWebhook(admin, env, rawBody, {
        signature: req.header("X-Samsara-Signature") ?? undefined,
        timestamp: req.header("X-Samsara-Timestamp") ?? undefined,
      });
      // Reject only bad signatures (401). Accepted-but-ignored events return 200 so Samsara won't retry.
      if (!result.ok && result.reason === "bad_signature") {
        res.status(401).json({ ok: false });
        return;
      }
      res.json({ ok: true, stored: result.stored, reason: result.reason });
    }),
  );

  /**
   * Inbound SMS — the opt-out path (A11b, D-APP13). Telnyx since 2026-09-06.
   *
   * ⚠ An unverifiable receiver REJECTS. The recruiting plan's rule for webhooks, and it bites harder
   * here than anywhere else in the product: a forged inbound message could revoke a real driver's
   * consent, and — worse in the other direction — an attacker who could make us BELIEVE a STOP had
   * arrived when it had not would leave us texting somebody who had opted out. So a request with no
   * verifiable signature is a 401 and changes nothing.
   *
   * Telnyx retries a non-2xx, so a genuine message we choose to ignore — anything that is not an
   * opt-out, and every non-`message.received` event type the messaging profile emits — answers 200.
   * There is no TwiML equivalent to return: the carrier sends its own STOP confirmation, and Telnyx
   * reads a 200 with any body as delivered.
   */
  router.post(
    "/sms",
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      // The bytes Telnyx signed.
      //
      // ⚠ Note what this does NOT do, because the Samsara receiver twelve lines above DOES do it:
      // `?? Buffer.from(JSON.stringify(req.body))`. That fallback is safe for an HMAC over a body we
      // also re-encode, and unsafe here — a re-serialised object has different key order and
      // whitespace, so it would verify by luck on simple payloads and fail on real ones, which is
      // the worst possible failure mode for an opt-out. No signature over bytes we no longer hold.
      //
      // ⚠ And no test can isolate this guard, which is stated rather than hidden: whenever `rawBody`
      // is absent the signature cannot match an empty buffer either, so the request is refused twice
      // over. Its value is that it forbids the fallback above from ever being added back.
      const rawBody = (req as unknown as { rawBody?: Buffer }).rawBody;
      if (
        !rawBody ||
        !verifyTelnyxSignature(
          env.TELNYX_PUBLIC_KEY,
          rawBody,
          req.header("telnyx-signature-ed25519"),
          req.header("telnyx-timestamp"),
        )
      ) {
        res.status(401).json({ ok: false });
        return;
      }

      const receipt = parseTelnyxDeliveryReceipt(req.body);
      if (receipt) {
        // A-11 (C2d): what the carrier did with a text we sent. Answered 200 whether or not the id is
        // ours — a message sent before the outbox existed has no row, and a retry would not give it one.
        await recordDeliveryReceipt(getSupabaseAdmin(env), receipt, new Date());
        // …and the same for an office alert text (HOME-TIME HT6): the id is on one table or the other.
        await recordAlertTextReceipt(getSupabaseAdmin(env), receipt);
        // …and the communication ledger's row for a text on the driver line (ORC-M2, D-ORC15).
        await recordDriverSmsReceipt(getSupabaseAdmin(env), receipt);
        res.json({ ok: true });
        return;
      }

      const inbound = parseTelnyxInboundSms(req.body);
      const { from, text, isInbound } = inbound;
      if (!isInbound) {
        // A profile event (`message.sent`), not a message. Accepted so it is not retried.
        res.json({ ok: true, ignored: true });
        return;
      }

      const admin = getSupabaseAdmin(env);
      // Three numbers share this webhook, and a reply is about the number it was sent to (`inboundSmsLine`):
      // an office person's STOP, START or HELP on the alert number (HOME-TIME D-HT17) never touches an
      // applicant's consent, an applicant's STOP on the recruiting number never touches alert texts, and a
      // driver's STOP on the driver-operations number (D-TR19) stops only that line.
      const line = inboundSmsLine(env, inbound);
      if (line === "staff_alerts") await handleAlertInboundSms(admin, env, from, text);
      else if (line === "drivers") {
        const at = new Date();
        const r = await handleDriverLineInboundSms(admin, env, from, text, at, inbound.id);
        // Q-ORC22: each STOP opens one case for the driver's managers, after the STOP stands (driverStopCases.ts).
        if (r.stops.length > 0) await openDriverStopCases(admin, r.stops, inbound.id, at).catch((e: unknown) => console.error("[driver-texts] STOP cases failed", e));
        // D-RW83: a BREAKDOWN text puts a signal on the driver's truck's ONE case, after the ledger holds it.
        if (r.breakdowns.length > 0) {
          await openDriverBreakdownTexts(r.breakdowns, at, driverBreakdownTextDeps(admin, env, from))
            .catch((e: unknown) => console.error("[driver-texts] BREAKDOWN cases failed", e));
        }
      }
      else await handleInboundSms(admin, env, from, text);
      res.json({ ok: true });
    }),
  );

  /**
   * FleetPal's instant updates (FLEETPAL-INTEGRATION-PLAN.md F15, D-FP10). The org is in the path so
   * the receiver knows whose subscription secret to verify against; the signature is what
   * authenticates, and an unverifiable delivery is a 401 that changes nothing.
   *
   * ⚠ FleetPal is answered BEFORE the sweep is asked for. In `inprocess` job mode `dispatchJob` runs
   * the whole sweep before it returns — minutes — and FleetPal retries an endpoint that does not answer
   * quickly. A sweep already running for the org answers `conflict`, which is the coalescing: twenty
   * events in one minute are one sweep, and anything it misses the hourly sweep reads anyway.
   */
  router.post(
    "/fleetpal/:orgId",
    asyncHandler(async (req, res) => {
      const env = getAppLocals(req).env;
      const orgId = String(req.params.orgId ?? "");
      if (!isRecordId(orgId)) {
        res.status(401).json({ ok: false });
        return;
      }
      const admin = getSupabaseAdmin(env);
      const outcome = await receiveDelivery(admin, env, orgId, (req as unknown as { rawBody?: Buffer }).rawBody, {
        event: req.header("X-Fleetpal-Event") ?? undefined,
        delivery: req.header("X-Fleetpal-Delivery") ?? undefined,
        eventTimestamp: req.header("X-Fleetpal-Event-Timestamp") ?? undefined,
        timestamp: req.header("X-Fleetpal-Timestamp") ?? undefined,
        signature: req.header("X-Fleetpal-Signature") ?? undefined,
      });
      res.status(outcome.status).json({ ok: outcome.status === 200, reason: outcome.reason });
      if (outcome.reason === "accepted") {
        void dispatchJob(admin, env, "fleetpal_sync", { orgId, payload: { orgId, trigger: "webhook" } }).catch((e) => {
          console.error("[fleetpal webhook] could not start the sweep", e instanceof Error ? e.message : e);
        });
      }
    }),
  );

  /**
   * The automated driver call's callbacks (ORC-V1, D-ORC75): status, answering-machine result, conversation and the
   * assistant's opt-out tool. Every request Ed25519-verified, GETs over their query string (voiceWebhooks.ts).
   */
  router.use("/voice", voiceWebhooksRouter({ env: (req) => getAppLocals(req).env, admin: getSupabaseAdmin, settle: voiceSettleDeps }));

  return router;
}
