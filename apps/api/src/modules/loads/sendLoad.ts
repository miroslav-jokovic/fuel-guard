import type { SupabaseClient } from "@supabase/supabase-js";
import type { LoadDispatch } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { writeAudit } from "../../lib/audit.js";
import { dispatchLoad } from "./dispatchToDriver.js";
import type { DispatchResult } from "./dispatchLoads/shared.js";

/**
 * Send, as one act: the dispatch record and its `dispatch.load_dispatched` audit row.
 *
 * Two doors open it — the board's `POST /api/dispatch/loads/:id/dispatch` and the Stable tier's
 * `POST /v1/loads/{id}/dispatch` (INTEGRATION-API-PLAN API-5w). The audit lived in the board's route
 * until the second door arrived; left there, `/v1` would have needed its own copy of the meta, and the
 * first field added to one copy would have been missing from the other. An API token's id is added to
 * `meta.api_key_id` by `writeAudit` itself (API-2a), so the trail says which token sent it.
 */
export async function sendLoadToDriver(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  actorId: string,
  loadId: string,
  driverId: string,
): Promise<DispatchResult<LoadDispatch>> {
  const result = await dispatchLoad(admin, env, orgId, actorId, loadId, driverId);
  if (!result.ok) return result;
  await writeAudit(admin, {
    orgId,
    actorId,
    action: "dispatch.load_dispatched",
    entity: "loads",
    entityId: loadId,
    meta: {
      dispatchId: result.data.id,
      driverId: result.data.driverId,
      channel: result.data.channel,
      outcome: result.data.outcome,
      outcomeReason: result.data.outcomeReason,
    },
  });
  return result;
}
