import { describe, expect, it } from "vitest";
import { NEVER_EXPOSED_FIELDS, runDataQuery } from "@silvicom/shared";
import { createSupabaseRecorder, expectOrgScoped } from "../../testing/supabaseRecorder.js";
import { ALERTS_DATASET, readAlertsDataset } from "./assistantAlertsDataset.js";

/**
 * `query_data`'s `alerts` dataset (Q-AIN14 (a)). Its header promises the Fuel alerts page's own rules
 * (`applyFuelAlertsList`, both tabs), the carrier's detection start date read from the org row, the fill's
 * driver through the foreign key, the fueling day on the carrier's clock, and no free text.
 */
const ORG = "org-1";
const NOV = { from: "2026-11-01", to: "2026-11-30", timezone: "America/Chicago" };
const alert = (o: Record<string, unknown>) => ({
  rule_id: "R1", severity: "high", status: "open", disposition: null, source: "engine", evidence: { axes: ["tractor"] },
  fueled_at: "2026-11-03T15:00:00Z", created_at: "2026-11-03T16:00:00Z",
  vehicles: { unit_number: "748" }, fuel_transactions: { drivers: { full_name: "Ana Diaz" } }, ...o,
});
const rec = () =>
  createSupabaseRecorder({
    tables: {
      organizations: [{ id: ORG, detection_epoch: "2026-10-01T05:00:00Z" }],
      anomalies: [
        alert({}),
        // 03:30 UTC on 11/05 is the 4th in Chicago.
        alert({ severity: "critical", status: "dismissed", disposition: "not_a_problem", evidence: { axes: ["reefer"] }, fueled_at: "2026-11-05T03:30:00Z", vehicles: null, fuel_transactions: { drivers: null } }),
      ],
    },
  });

describe("readAlertsDataset", () => {
  it("asks anomalies with the page's rules, both tabs, the org's detection date, org-scoped", async () => {
    const r = rec();
    await readAlertsDataset(r.client, ORG, NOV);
    const q = r.forTable("anomalies")[0]!;
    const ops = q.ops.map((o) => `${o.method} ${o.args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}`);
    expect(ops).toEqual(expect.arrayContaining([
      "eq org_id org-1",
      "neq status superseded",
      "or fueled_at.gte.2026-10-01T05:00:00.000Z,status.eq.investigating",
      "gte fueled_at 2026-11-01T05:00:00.000Z",
      "lt fueled_at 2026-12-01T06:00:00.000Z",
    ]));
    // `any`: neither the reefer tab's filter nor the main list's exclusion.
    expect(ops.some((o) => /^(contains|not) evidence/.test(o))).toBe(false);
    expectOrgScoped(r, ORG);
  });

  it("one row per case: fueling day on the carrier's clock, the fill's driver, the reefer tab marked", async () => {
    const rows = await readAlertsDataset(rec().client, ORG, NOV);
    expect(rows.map((r) => [r.date, r.truck, r.driver, r.severity, r.status, r.disposition, r.reefer])).toEqual([
      ["2026-11-03", "748", "Ana Diaz", "high", "open", null, "no"],
      ["2026-11-04", null, null, "critical", "dismissed", "not_a_problem", "yes"],
    ]);
    const out = runDataQuery(ALERTS_DATASET, rows, { group_by: ["reefer"], measures: [{ as: "n", fn: "count" }], order_by: [{ column: "reefer" }] });
    expect(out).toMatchObject({ ok: true, result: { rows: [{ reefer: "no", n: 1 }, { reefer: "yes", n: 1 }] } });
  });

  it("carries no free text (message, evidence, note) and no never-exposed field", () => {
    const fields = Object.keys(ALERTS_DATASET.fields);
    expect(fields.filter((f) => /message|evidence|note|assigned/i.test(f))).toEqual([]);
    for (const f of fields) expect(NEVER_EXPOSED_FIELDS).not.toContain(f);
  });
});
