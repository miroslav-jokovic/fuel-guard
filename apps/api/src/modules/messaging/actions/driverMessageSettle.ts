import type { SupabaseClient } from "@supabase/supabase-js";
import type { Env } from "../../../env.js";
import { getSupabaseAdmin } from "../../../lib/supabaseAdmin.js";
import { settleDriverMessages } from "./driverMessageFacts.js";
import { recordDriverStartedAppMessages } from "./driverStartedAppMessages.js";

/**
 * The driver-message settle tier (ORC-M2, D-ORC15): every two minutes, each org's policy messages of the last
 * three days are settled against our own tables — sent, push delivered, read, replied — and, once a UTC day,
 * `communication_events` gets its next month (it has its own month function, 0694; `partition_health()`
 * pages if the catch-all ever fills). Registered once in `schedulers.ts` (`general` lane), so it runs in
 * exactly one process fleet-wide (docs/WORKER-DEPLOYMENT.md).
 *
 * `unverified` is logged, not acted on: the runner owns the action row and marks it (D-ORC14); nothing here
 * re-sends. Two minutes is the cadence the plan's 15-minute recheck needs with room to spare.
 *
 * After the settle pass, each org's driver-STARTED app messages are recorded (D-RW83,
 * `driverStartedAppMessages.ts`). Settle first, always: a reply recorded by the settle pass keeps its
 * `in_reply_to`, and the sweep then skips it by its shared dedup key.
 */
const INTERVAL_MS = 2 * 60 * 1000;

export async function settleAllOrgs(admin: SupabaseClient, now: Date, lastPartitionDay: { day: string }): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  if (lastPartitionDay.day !== day) {
    const { error } = await admin.rpc("communication_events_ensure_partitions", { p_from: day, p_months_ahead: 2 });
    if (error) console.error(`[driver-messages] partitions: ${error.message}`);
    else lastPartitionDay.day = day;
  }
  const { data: orgs, error } = await admin.from("organizations").select("id");
  if (error) throw new Error(`organizations: ${error.message}`);
  for (const { id } of (orgs ?? []) as Array<{ id: string }>) {
    try {
      const r = await settleDriverMessages(admin, id, now);
      const started = await recordDriverStartedAppMessages(admin, id, now);
      if (r.recorded > 0 || r.unverified.length > 0 || started.length > 0) {
        console.log(`[driver-messages] org=${id} recorded=${r.recorded} unverified=${r.unverified.length} started=${started.length}`);
      }
    } catch (e) {
      console.error(`[driver-messages] org=${id} settle failed: ${e instanceof Error ? e.message : e}`);
    }
  }
}

export function startDriverMessageSettleScheduler(env: Env): void {
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return;
  const lastPartitionDay = { day: "" };
  let inFlight = false;
  const run = async (): Promise<void> => {
    if (inFlight) return;
    inFlight = true;
    try {
      await settleAllOrgs(getSupabaseAdmin(env), new Date(), lastPartitionDay);
    } catch (e) {
      console.error("[driver-messages] tick failed:", e instanceof Error ? e.message : e);
    } finally {
      inFlight = false;
    }
  };
  const timer = setInterval(() => void run(), INTERVAL_MS);
  timer.unref?.();
  void run();
}
