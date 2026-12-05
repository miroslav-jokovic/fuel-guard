import type { SupabaseClient } from "@supabase/supabase-js";
import {
  categoriesStartLifts,
  optedOutCategories,
  type DriverMessageCategory,
  type DriverMessageOptOutChannel,
  type DriverMessageOptOutFact,
  type DriverMessageOptOutSource,
  type DriverMessageOptOutState,
  type DriverSendKind,
} from "@silvicom/shared";

/**
 * A driver's opt-outs by message category (OPERATIONS-ORCHESTRATOR-PLAN D-ORC37, ORC-M4; table
 * `driver_message_optouts`, 0702). The one reader and the one writer: the two driver actions ask the reader
 * before they send, the playbooks may ask it before they plan (so a gate holds instead of an action being
 * refused), and the driver line's STOP and START write through the writer.
 *
 * ── WHAT DECIDES ────────────────────────────────────────────────────────────────────────────────
 * The rows are facts, append-only; the NEWEST per (driver, category) decides (`optedOutCategories`, shared).
 * A STOP to a categorised text writes `opted_out`; the driver's START writes `resumed` for what the line's
 * STOP recorded (`categoriesStartLifts`). Nothing is ever edited, so "what had the driver asked by 14:02?"
 * stays answerable for the harm check (D-ORC33 `after_opt_out`).
 *
 * Every query is org-scoped: the API reads with the service role, which bypasses RLS.
 */

interface OptOutRow {
  driver_id: string;
  category: DriverMessageCategory;
  channel: DriverMessageOptOutChannel;
  state: DriverMessageOptOutState;
  source: DriverMessageOptOutSource;
  recorded_at: string;
}

const CHUNK = 200;

async function readFacts(admin: SupabaseClient, orgId: string, driverIds: readonly string[]): Promise<Map<string, DriverMessageOptOutFact[]>> {
  const out = new Map<string, DriverMessageOptOutFact[]>();
  const ids = [...new Set(driverIds)];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await admin.from("driver_message_optouts")
      .select("driver_id, category, channel, state, source, recorded_at")
      .eq("org_id", orgId).in("driver_id", ids.slice(i, i + CHUNK));
    if (error) throw new Error(`driver_message_optouts: ${error.message}`);
    for (const r of (data ?? []) as OptOutRow[]) {
      out.set(r.driver_id, [...(out.get(r.driver_id) ?? []), { category: r.category, channel: r.channel, state: r.state, source: r.source, recordedAt: r.recorded_at }]);
    }
  }
  return out;
}

/**
 * The categories each driver has opted out of, now, for a message (default) or a call (D-ORC73: "stop calling"
 * holds calls only). Every asked id is in the map (an empty set when none). Read on every send, so an opt-out is
 * honoured on the next action, not within the FCC's ten business days. A read error THROWS: a send that cannot
 * tell whether the driver said stop must not guess "no".
 */
export async function driverMessageOptOuts(admin: SupabaseClient, orgId: string, driverIds: readonly string[], kind: DriverSendKind = "message"): Promise<Map<string, Set<DriverMessageCategory>>> {
  const facts = await readFacts(admin, orgId, driverIds);
  return new Map(driverIds.map((id) => [id, optedOutCategories(facts.get(id) ?? [], kind)]));
}

/**
 * Records one fact. The table's CHECKs refuse a STOP that resumes or a START that opts out. `channel` is `all` unless
 * said otherwise; the call's "stop calling" (ORC-V1) writes `calls` — the driver keeps the texts they agreed to.
 */
export async function recordDriverMessageChoice(
  admin: SupabaseClient,
  f: { orgId: string; driverId: string; category: DriverMessageCategory; state: DriverMessageOptOutState; source: DriverMessageOptOutSource; at: string; channel?: DriverMessageOptOutChannel },
): Promise<void> {
  const { error } = await admin.from("driver_message_optouts").insert({
    org_id: f.orgId, driver_id: f.driverId, category: f.category, channel: f.channel ?? "all", state: f.state, source: f.source, recorded_at: f.at,
  });
  if (error) throw new Error(`driver_message_optouts: ${error.message}`);
}

/** A START on the driver line: every category the line's STOP opted this driver out of is resumed. */
export async function resumeLineOptOuts(admin: SupabaseClient, orgId: string, driverId: string, at: string): Promise<DriverMessageCategory[]> {
  const lifted = categoriesStartLifts((await readFacts(admin, orgId, [driverId])).get(driverId) ?? []);
  for (const category of lifted) {
    await recordDriverMessageChoice(admin, { orgId, driverId, category, state: "resumed", source: "sms_start", at });
  }
  return lifted;
}
