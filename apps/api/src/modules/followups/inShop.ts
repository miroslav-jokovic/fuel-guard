/**
 * Is the truck in the shop? (OPERATIONS-ORCHESTRATOR-PLAN D-ORC10, D-ORC35; ORC-C4.)
 *
 * The office says so on the desk: a follow-up on the truck, still open, set aside with the reason
 * `unit_in_shop` until a date (0665, WARNING-DESK-V2-PLAN D-WD25). The engine's suppression
 * (`subjectSuppression`, ORC-K6) asks this before every driver-facing action and holds `in_shop` while it is
 * true, so a driver whose truck is on a lift is not told to stop idling it.
 *
 * ── WHAT COUNTS ────────────────────────────────────────────────────────────────────────────────────
 * - Open, subject a TRUCK, snoozed `unit_in_shop`, the snooze not yet over. A trailer in the shop does not
 *   put the truck there; a closed line's snooze is history.
 * - The snooze's DATE, not `isSnoozed`: an urgent warning that arrives during the snooze puts the line back
 *   on the desk (D-WD25), but the truck is still where the person said it is until the date they gave.
 *
 * `follow_ups` names a truck by Samsara's id (0653 §1: no roster foreign key), so the matches are turned into
 * roster ids through the roster's own read (`readSamsaraSubjects`, D-ARC3). The lines read are the org's
 * open in-shop snoozes — a handful — not one per asked truck. Every query is org-scoped.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readSamsaraSubjects } from "../roster/index.js";

export interface InShop {
  /** The open follow-up that says so. */
  followUpId: string;
  /** The snooze's end: in the shop until then. */
  until: string;
}

/** The trucks among `vehicleIds` (roster ids) that are in the shop now, each with the line that says so and until when. */
export async function vehicleInShop(admin: SupabaseClient, orgId: string, vehicleIds: readonly string[], now: Date = new Date()): Promise<Map<string, InShop>> {
  const out = new Map<string, InShop>();
  const asked = new Set(vehicleIds);
  if (asked.size === 0) return out;
  const { data, error } = await admin
    .from("follow_ups")
    .select("id, subject_samsara_id, snoozed_until")
    .eq("org_id", orgId)
    .eq("subject_kind", "truck")
    .eq("snooze_reason", "unit_in_shop")
    .neq("status", "closed")
    .gt("snoozed_until", now.toISOString())
    .limit(1000);
  if (error) throw new Error(`follow_ups in shop: ${error.message}`);
  const rows = (data ?? []) as { id: string; subject_samsara_id: string; snoozed_until: string }[];
  if (rows.length === 0) return out;
  const subjects = await readSamsaraSubjects(admin, orgId, { vehicleSamsaraIds: rows.map((r) => r.subject_samsara_id), trailerSamsaraIds: [], driverSamsaraIds: [] });
  for (const r of rows) {
    const truck = subjects.trucksBySamsaraId.get(r.subject_samsara_id);
    if (!truck || !asked.has(truck.id)) continue;
    const until = new Date(Date.parse(r.snoozed_until)).toISOString();
    // Two lines on one truck: the later date is when it is out.
    const seen = out.get(truck.id);
    if (!seen || Date.parse(until) > Date.parse(seen.until)) out.set(truck.id, { followUpId: r.id, until });
  }
  return out;
}
