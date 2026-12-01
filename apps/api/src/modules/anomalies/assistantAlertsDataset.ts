import type { SupabaseClient } from "@supabase/supabase-js";
import {
  applyFuelAlertsList,
  DATA_CALENDAR_FIELDS,
  dataCalendarFields,
  isReeferAlert,
  RULE_LABELS,
  todayInZone,
  type DataDataset,
  type DataRow,
} from "@silvicom/shared";
import { fetchAllPaged } from "../../lib/paging.js";

/**
 * `query_data`'s `alerts` dataset (D-AIN13; Q-AIN14 (a), owner 2026-12-01): one row per case the Fuel alerts
 * page lists, both of its tabs (the reefer tab's cases carry `reefer = yes`), so Ask 360 can answer the
 * shapes `count_signal` does not: alerts per rule per month, which trucks or drivers draw the most critical
 * alerts, how many were dismissed as not a problem.
 *
 * ── WHICH CASES: THE PAGE'S OWN RULES ────────────────────────────────────────────────────────────
 * `applyFuelAlertsList` is the builder the page's query calls too (`fuelAlertsList.ts`): superseded cases
 * hidden, the carrier's detection start date (D-CF9), the window of FUELING time on the carrier's clock. Asked
 * with `reefer: "any"` because a count over the fleet means both tabs; the field lets a question pick one.
 * The page reads through RLS; this read is the service role's, so it filters `org_id` itself.
 *
 * ── THE DRIVER ───────────────────────────────────────────────────────────────────────────────────
 * A case belongs to a fill (`transaction_id`, NOT NULL, 0003), and the driver is the fill's — the name the
 * case's own page shows beside the transaction. Read through the foreign key in the same query, NAMED:
 * `fuel_transactions` has two foreign keys to `drivers`, and an unnamed embed fails every call with "more
 * than one relationship was found" — caught by the eval on production (2026-12-01), which a recorded
 * fake cannot see. `drivers!fuel_transactions_driver_id_fkey` is the name `reports.ts` already uses.
 *
 * Not fields: the case's message and evidence (free text and the scoring engine's internals), the person
 * it is assigned to and the resolution note — nothing a count needs, and a note is a person's words.
 */
export const ALERTS_DATASET: DataDataset = {
  key: "alerts",
  description:
    "Every fuel alert case the Fuel alerts page lists, one row each (both tabs; reefer = yes for the reefer tab): " +
    "fueling day, truck, driver, rule, severity, status and how it was closed. Use it for alerts per rule, truck, " +
    "driver or month, critical alerts, how many were dismissed as not a problem. Dated by the FUELING, not detection.",
  fields: {
    date: { type: "date", description: "Day of the fueling the case is about, on the carrier's clock, YYYY-MM-DD." },
    ...DATA_CALENDAR_FIELDS,
    truck: { type: "text", description: "Truck unit number; empty when the fill had none." },
    driver: { type: "text", description: "Driver on the fill; empty when none." },
    rule: { type: "text", description: "What the alert is about, as the page names the rule." },
    rule_id: { type: "text", description: "The rule's code." },
    severity: { type: "text", description: "critical, high, medium or low." },
    status: { type: "text", description: "open, investigating, resolved or dismissed." },
    disposition: { type: "text", description: "How a closed case was judged (e.g. confirmed fraud, not a problem); empty while open." },
    reefer: { type: "text", description: "yes for a reefer-tank case (the page's Reefer tab), else no." },
    source: { type: "text", description: "What raised it (the scoring engine, a sweep, a person)." },
  },
};

interface AlertRow {
  rule_id: string;
  severity: string;
  status: string;
  disposition: string | null;
  source: string | null;
  evidence: unknown;
  fueled_at: string | null;
  created_at: string;
  vehicles: { unit_number: string | null } | { unit_number: string | null }[] | null;
  fuel_transactions: { drivers: { full_name: string | null } | { full_name: string | null }[] | null } | { drivers: unknown }[] | null;
}

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null));
const text = (v: unknown): string | null => (v == null || String(v).trim() === "" ? null : String(v));

export async function readAlertsDataset(
  admin: SupabaseClient,
  orgId: string,
  range: { from: string; to: string; timezone: string },
): Promise<DataRow[]> {
  const { data: org, error: orgError } = await admin.from("organizations").select("detection_epoch").eq("id", orgId).maybeSingle();
  if (orgError) throw new Error(orgError.message);
  const epoch = (org as { detection_epoch?: string | null } | null)?.detection_epoch ?? null;
  const filters = { reefer: "any", from: range.from, to: range.to, zone: range.timezone, epoch } as const;
  const rows = await fetchAllPaged<AlertRow>((a, b) => {
    const q = admin
      .from("anomalies")
      .select("rule_id, severity, status, disposition, source, evidence, fueled_at, created_at, vehicles(unit_number), fuel_transactions(drivers!fuel_transactions_driver_id_fkey(full_name))")
      .eq("org_id", orgId);
    // Named, not inferred: the client's generated row types make inference against the builder's
    // signature recurse past TypeScript's depth limit (TS2589). The builder only adds filters.
    type Q = typeof q;
    return applyFuelAlertsList<Q>(q, filters).order("id").range(a, b);
  });
  return rows.map((r) => {
    const date = todayInZone(new Date(r.fueled_at ?? r.created_at), range.timezone);
    const txn = one(r.fuel_transactions as AlertRow["fuel_transactions"] & object) as { drivers?: unknown } | null;
    const driver = one(txn?.drivers as { full_name: string | null } | { full_name: string | null }[] | null);
    return {
      date,
      ...dataCalendarFields(date),
      truck: text(one(r.vehicles)?.unit_number),
      driver: text(driver?.full_name),
      rule: (RULE_LABELS as Record<string, string>)[r.rule_id] ?? r.rule_id,
      rule_id: r.rule_id,
      severity: r.severity,
      status: r.status,
      disposition: text(r.disposition),
      reefer: isReeferAlert(r.evidence) ? "yes" : "no",
      source: text(r.source),
    };
  });
}
