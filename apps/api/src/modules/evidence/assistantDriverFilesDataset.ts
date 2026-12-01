import type { SupabaseClient } from "@supabase/supabase-js";
import type { DataDataset, DataRow } from "@silvicom/shared";
import { getComplianceOverview } from "./complianceOverview.js";
import { orgToday } from "../org/index.js";

/**
 * `query_data`'s `driver_files` dataset (D-AIN13, 2026-12-01): one row per item of a driver's qualification
 * file that needs attention TODAY — expired, expiring or missing — as the Drivers page judges it, so Ask 360
 * can answer the shapes `driver_file_expirations` does not: which item is most often missing, how many
 * medical cards expire per month ahead, which active drivers have more than two open items.
 *
 * ── WHY `getComplianceOverview` ──────────────────────────────────────────────────────────────────
 * It is `GET /api/compliance/overview` — the one derivation of a driver's file the roster, the binder and
 * `driver_file_expirations` share (the "founding invariant") — asked with the route's own `today`
 * (`orgToday`, the carrier's day) and default horizon. Its `attention` list is every item not current,
 * already judged; this file flattens it and never judges a date itself.
 *
 * ── AS OF TODAY, AND WHAT IS NOT PASSED (D-AI7) ───────────────────────────────────────────────────
 * A file is judged on today, so the question's period is ignored and the answer says "as of" the day.
 * Drivers whose every item is current have no row (the dataset says so). Med-Stop violations and the papers'
 * thumbnails are not asked for, exactly as `driver_file_expirations` does not: a "return to duty" item
 * exists only because of a positive test, so passing it would disclose one.
 *
 * ORG-SCOPED: `getComplianceOverview` and `orgToday` filter `org_id` themselves.
 */
export const DRIVER_FILES_DATASET: DataDataset = {
  key: "driver_files",
  description:
    "Driver qualification files AS OF TODAY (the period is ignored): one row per file item that is expired, " +
    "expiring or missing for a driver, as the Drivers page judges it. Drivers with every item current have no " +
    "row. Use it for which items are most often missing, expirations per month ahead, drivers with several open " +
    "items, by driver status. Say the day the answer is as of.",
  fields: {
    driver: { type: "text", description: "Driver's full name." },
    driver_status: { type: "text", description: "The driver's roster status (e.g. active, inactive, terminated)." },
    file_state: { type: "text", description: "The driver's whole file: not_started, incomplete or complete." },
    item: { type: "text", description: "The file item, e.g. Medical certificate, CDL, Annual review." },
    group: { type: "text", description: "The item's group on the file." },
    state: { type: "text", description: "expired, expiring or missing." },
    good_until: { type: "date", description: "Day the item stops being valid, YYYY-MM-DD; empty for missing or non-expiring items." },
    good_until_month: { type: "text", description: "YYYY-MM of good_until." },
    days_remaining: { type: "number", description: "Days until good_until; negative when already expired." },
    as_of: { type: "date", description: "The carrier's day the file was judged on (today)." },
  },
};

export async function readDriverFilesDataset(admin: SupabaseClient, orgId: string): Promise<DataRow[]> {
  const today = await orgToday(admin, orgId);
  const overview = await getComplianceOverview(admin, orgId, today);
  const out: DataRow[] = [];
  for (const d of overview.drivers) {
    for (const a of d.attention) {
      if (a.state === "current") continue;
      out.push({
        driver: d.driver_name,
        driver_status: d.driver_status,
        file_state: d.state,
        item: a.label,
        group: a.group,
        state: a.state,
        good_until: a.goodUntil,
        good_until_month: a.goodUntil ? a.goodUntil.slice(0, 7) : null,
        days_remaining: a.daysRemaining,
        as_of: today,
      });
    }
  }
  return out;
}
