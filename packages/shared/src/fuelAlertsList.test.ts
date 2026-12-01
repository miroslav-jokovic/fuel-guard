import { describe, expect, it } from "vitest";
import { applyFuelAlertsList, compareFuelAlerts, isReeferAlert, type FuelAlertsQuery } from "./fuelAlertsList.js";

/**
 * The Fuel alerts list's rules, shared by the page and Ask 360's `alerts` dataset (Q-AIN14 (a)). A recording
 * query stands in for PostgREST: every filter the rules add is a line, so each rule is pinned by what it asks.
 */
class Recorder implements FuelAlertsQuery<Recorder> {
  calls: string[] = [];
  private add(s: string) { this.calls.push(s); return this; }
  eq(c: string, v: string) { return this.add(`eq ${c} ${v}`); }
  neq(c: string, v: string) { return this.add(`neq ${c} ${v}`); }
  in(c: string, v: readonly string[]) { return this.add(`in ${c} ${v.join(",")}`); }
  contains(c: string, v: Record<string, unknown>) { return this.add(`contains ${c} ${JSON.stringify(v)}`); }
  not(c: string, o: string, v: string) { return this.add(`not ${c} ${o} ${v}`); }
  gte(c: string, v: string) { return this.add(`gte ${c} ${v}`); }
  lt(c: string, v: string) { return this.add(`lt ${c} ${v}`); }
  or(f: string) { return this.add(`or ${f}`); }
}
const base = { reefer: "exclude" as const, zone: "America/Chicago", epoch: null };

describe("applyFuelAlertsList", () => {
  it("the main list: superseded hidden, reefer cases left to their tab, nothing else", () => {
    expect(applyFuelAlertsList(new Recorder(), base).calls).toEqual(["neq status superseded", 'not evidence cs {"axes":["reefer"]}']);
  });

  it("a status asked by name replaces the superseded rule; filters and the reefer tab as the page sets them", () => {
    const q = applyFuelAlertsList(new Recorder(), { ...base, status: "open", severity: "high", vehicleIds: ["v1", "v2"], ruleId: "R7", reefer: "only" });
    expect(q.calls).toEqual(["eq status open", "eq severity high", "in vehicle_id v1,v2", "eq rule_id R7", 'contains evidence {"axes":["reefer"]}']);
  });

  it("counting every case (`any`) adds no reefer filter", () => {
    expect(applyFuelAlertsList(new Recorder(), { ...base, reefer: "any" }).calls).toEqual(["neq status superseded"]);
  });

  it("the detection start date hides earlier cases except one still being investigated (D-CF9)", () => {
    const q = applyFuelAlertsList(new Recorder(), { ...base, epoch: "2026-10-01T05:00:00Z" });
    expect(q.calls).toContain("or fueled_at.gte.2026-10-01T05:00:00.000Z,status.eq.investigating");
  });

  it("a window is of the fueling, on the carrier's clock, the day after `to` exclusive (D-PREC5)", () => {
    const q = applyFuelAlertsList(new Recorder(), { ...base, reefer: "any", from: "2026-11-01", to: "2026-11-30" });
    expect(q.calls).toEqual(["neq status superseded", "gte fueled_at 2026-11-01T05:00:00.000Z", "lt fueled_at 2026-12-01T06:00:00.000Z"]);
  });
});

describe("the list's order and the reefer test", () => {
  it("severity first, then the newest fueling (detection time when the fill time is unknown)", () => {
    const rows = [
      { id: "a", severity: "low", fueled_at: "2026-11-30T00:00:00Z", created_at: "2026-11-30T00:00:00Z" },
      { id: "b", severity: "critical", fueled_at: "2026-11-01T00:00:00Z", created_at: "2026-11-01T00:00:00Z" },
      { id: "c", severity: "critical", fueled_at: null, created_at: "2026-11-20T00:00:00Z" },
    ];
    expect([...rows].sort(compareFuelAlerts).map((r) => r.id)).toEqual(["c", "b", "a"]);
  });

  it("isReeferAlert is the tab's test on a row already read", () => {
    expect(isReeferAlert({ axes: ["reefer", "tractor"] })).toBe(true);
    expect(isReeferAlert({ axes: ["tractor"] })).toBe(false);
    expect(isReeferAlert(null)).toBe(false);
  });
});
