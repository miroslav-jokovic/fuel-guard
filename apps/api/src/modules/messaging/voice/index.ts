import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../../env.js";
import { driverPhone } from "../driverVerbalConsent.js";
import type { SettleDeps } from "./callEvents.js";
import { callSummariser } from "./callSummary.js";

/**
 * The automated driver call (ORC-V1, lane V; OPERATIONS-ORCHESTRATOR-PLAN §7.1, D-ORC75). `modules/messaging/voice/`
 * is lane V's (plan §7.3): the dialer (`callDriver`), the Telnyx client, the ledger writes and the webhooks.
 */
export { callDriver, callDriverPrecheck, officeTestCall, type CallContext, type CallRails } from "./callDriver.js";
export { voiceWebhooksRouter, type VoiceWebhookDeps } from "./voiceWebhooks.js";
export { voiceConfig } from "./telnyxVoice.js";

/** What the post-call settle reads: our summariser, and the driver's number for a revocation's record. */
export function voiceSettleDeps(env: Env, admin: SupabaseClient): SettleDeps {
  return {
    summarise: callSummariser(env),
    driverPhone: async (orgId, driverId) => (await driverPhone(admin, orgId, driverId)).phone,
  };
}
