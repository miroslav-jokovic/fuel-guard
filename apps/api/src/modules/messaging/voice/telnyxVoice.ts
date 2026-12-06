import { VOICE_CALL_RING_SECONDS, VOICE_CALL_TIME_LIMIT_SECONDS, VOICE_SHADOW_TO } from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { redactNumber } from "../../../lib/sms.js";

/**
 * The Telnyx side of one automated call (D-ORC75; ORC-V1): `POST /v2/texml/ai_calls/{app}` and nothing else. Plain
 * fetch, `sendSms`'s shape. Every DECISION about whether to call is the caller's (`callDriver`, `callPreDial`); this
 * file only refuses the two things no caller may get wrong:
 *
 *   · **The number.** V1 dials `VOICE_SHADOW_TO` and nothing else (coordinator, 2026-12-04). The check is here, at
 *     the last line before Telnyx, so a caller that passed a driver's number by mistake throws instead of ringing a
 *     driver. Lifting it is V2's code change.
 *   · **The pinned version.** Checklist B6: every call names `AIAssistantVersion`, so an edit to the assistant in the
 *     portal never reaches a live call until TELNYX_VOICE_ASSISTANT_VERSION is moved on purpose.
 *
 * The per-call settings are checklist B9–B10: premium AMD that also hears iPhone call screening, asynchronous so
 * the assistant is not held while it listens; a two-minute ceiling; 30 s of ringing. Recording is never asked for
 * (the assistant's own `recording_settings.enabled` is false, read 2026-12-04). Each callback URL carries `ref` — our
 * ledger id — so a callback names its call; the signed body's `CallSid` must then match the id Telnyx gave us here
 * (`voiceWebhooks.ts`), which is what makes an unsigned query parameter safe to read.
 */

export interface VoiceConfig {
  apiKey: string;
  appId: string;
  assistantId: string;
  assistantVersion: string;
  from: string;
  callbackBase: string;
}

/** Everything a call needs, or null — and then nothing dials (`not_configured`). */
export function voiceConfig(env: Env): VoiceConfig | null {
  const { TELNYX_API_KEY, TELNYX_VOICE_APP_ID, TELNYX_VOICE_ASSISTANT_ID, TELNYX_VOICE_ASSISTANT_VERSION, TELNYX_DRIVERS_FROM, PUBLIC_API_URL } = env;
  if (!TELNYX_API_KEY || !TELNYX_VOICE_APP_ID || !TELNYX_VOICE_ASSISTANT_ID || !TELNYX_VOICE_ASSISTANT_VERSION || !TELNYX_DRIVERS_FROM || !PUBLIC_API_URL) return null;
  return {
    apiKey: TELNYX_API_KEY,
    appId: TELNYX_VOICE_APP_ID,
    assistantId: TELNYX_VOICE_ASSISTANT_ID,
    assistantVersion: TELNYX_VOICE_ASSISTANT_VERSION,
    from: TELNYX_DRIVERS_FROM,
    callbackBase: `${PUBLIC_API_URL.replace(/\/+$/, "")}/api/webhooks/voice`,
  };
}

export type DialResult =
  | { ok: true; callSid: string }
  /** Telnyx answered no: nothing was placed. */
  | { ok: false; uncertain: false; status: number; detail: string }
  /** No answer from Telnyx (timeout, network): the call may have been placed. Never re-dialled (D-ORC15). */
  | { ok: false; uncertain: true; detail: string };

export type VoiceFetch = (url: string, init: RequestInit) => Promise<Response>;

export function dialRequestBody(cfg: VoiceConfig, to: string, ref: string, variables: Record<string, string>): Record<string, unknown> {
  const cb = (path: string) => `${cfg.callbackBase}/${path}?ref=${encodeURIComponent(ref)}`;
  return {
    From: cfg.from,
    To: to,
    AIAssistantId: cfg.assistantId,
    AIAssistantVersion: cfg.assistantVersion,
    AIAssistantDynamicVariables: variables,
    MachineDetection: "Enable",
    DetectionMode: "PremiumCallScreening",
    AsyncAmd: true,
    AsyncAmdStatusCallback: cb("amd"),
    TimeLimit: VOICE_CALL_TIME_LIMIT_SECONDS,
    Timeout: VOICE_CALL_RING_SECONDS,
    StatusCallback: cb("status"),
    StatusCallbackEvent: "initiated ringing answered completed no-answer busy canceled failed analyzed",
    ConversationCallback: cb("conversation"),
  };
}

export async function dialAiCall(cfg: VoiceConfig, to: string, ref: string, variables: Record<string, string>, doFetch: VoiceFetch = fetch): Promise<DialResult> {
  if (to !== VOICE_SHADOW_TO) throw new Error(`[voice] refused to dial ${redactNumber(to)}: V1 dials only the office test phone`);
  let r: Response;
  try {
    r = await doFetch(`https://api.telnyx.com/v2/texml/ai_calls/${encodeURIComponent(cfg.appId)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(dialRequestBody(cfg, to, ref, variables)),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    return { ok: false, uncertain: true, detail: e instanceof Error ? e.message : String(e) };
  }
  const body = (await r.json().catch(() => null)) as { call_sid?: string; data?: { call_sid?: string }; errors?: Array<{ title?: string; detail?: string }> } | null;
  const callSid = body?.call_sid ?? body?.data?.call_sid;
  if (r.ok && callSid) return { ok: true, callSid };
  const err = body?.errors?.[0];
  const detail = err ? [err.title, err.detail].filter(Boolean).join(": ") : `HTTP ${r.status}`;
  console.error(`[voice] telnyx ${r.status} ${detail} | to=${redactNumber(to)} ref=${ref}`);
  // A 2xx without an id is the one ambiguous answer: something was accepted, and we cannot name it.
  if (r.ok) return { ok: false, uncertain: true, detail: "accepted without a call_sid" };
  if (r.status >= 500) return { ok: false, uncertain: true, detail };
  return { ok: false, uncertain: false, status: r.status, detail };
}
