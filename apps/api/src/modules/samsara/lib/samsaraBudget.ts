import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../../env.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import type { SamsaraSharedBudget } from "./samsaraGovernor.js";

/**
 * The Samsara read budget every process shares (Q-ORC20, table and functions 0708): the governor's
 * `SamsaraSharedBudget` on `lease_samsara_read_tokens` and `penalize_samsara_read_tier`.
 *
 * No org filter, on purpose and by construction: the row is the SAMSARA account's (`governorOrgKey`, a digest of
 * its token), not a tenant's, and only these two service-role functions touch the table.
 */
export function supabaseSamsaraBudget(admin: SupabaseClient): SamsaraSharedBudget {
  return {
    async lease(orgKey, tier, rate, capacity, want) {
      const { data, error } = await admin.rpc("lease_samsara_read_tokens", { p_org_key: orgKey, p_tier: tier, p_rate: rate, p_capacity: capacity, p_want: want });
      if (error) throw new Error(`lease_samsara_read_tokens: ${error.message}`);
      const row = (Array.isArray(data) ? data[0] : data) as { granted: number; wait_ms: number } | null;
      if (!row) throw new Error("lease_samsara_read_tokens: no answer");
      return { granted: Number(row.granted), waitMs: Number(row.wait_ms) };
    },
    async penalize(orgKey, tier, retryAfterMs) {
      const { data, error } = await admin.rpc("penalize_samsara_read_tier", { p_org_key: orgKey, p_tier: tier, p_retry_after_ms: retryAfterMs === null ? null : Math.round(retryAfterMs) });
      if (error) throw new Error(`penalize_samsara_read_tier: ${error.message}`);
      const until = Date.parse(String(data));
      if (!Number.isFinite(until)) throw new Error("penalize_samsara_read_tier: no answer");
      return until;
    },
  };
}

/**
 * The shared budget for this server, or null where no database is configured (the unit tests' env): the
 * governor then uses its in-process bucket alone, as it did before Q-ORC20. Configured is the production case.
 */
export function samsaraBudgetFor(env: Env): SamsaraSharedBudget | null {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return null;
  return supabaseSamsaraBudget(getSupabaseAdmin(env));
}
