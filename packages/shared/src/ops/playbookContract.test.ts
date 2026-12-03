import { describe, expect, it } from "vitest";
import { decide, definePlaybook, evidenceVersions, freshnessHold, opsDeferredMaxMin, isRecheckHold, limitHold, playbookHoldLabel, type OpsFactSource, type PlaybookContract } from "./playbookContract.js";

interface Facts {
  position: { idle: boolean };
  hos: { onDuty: boolean };
}
type Hold = "not_idle" | "off_duty";

const valid: PlaybookContract<Facts, Hold> = {
  key: "test_idling",
  label: "Test idling",
  version: 1,
  signals: ["idle_episodes"],
  facts: [
    { key: "position", maxAgeMs: 2 * 60_000, source: "samsara_positions" },
    { key: "hos", maxAgeMs: 10 * 60_000, source: "samsara_hos" },
  ],
  holdReasons: ["not_idle", "off_duty"],
  gate: (f) => (!f.position.idle ? { hold: "not_idle" } : !f.hos.onDuty ? { hold: "off_duty" } : { act: true }),
  actions: ["messaging.message_driver"],
  recheckAfterMin: 15,
  maxAttempts: 2,
  escalation: [{ afterMin: 30, toRole: "fleet_manager" }, { afterMin: 60, toRole: "admin" }],
  caseCategory: "maintenance",
  severityOf: () => "normal",
  weeklyReport: { metrics: ["idle_hours"] },
  limits: { perDriverPerDay: 3, perOrgPerDay: 200 },
};

describe("definePlaybook (D-ORC20)", () => {
  it("accepts a consistent declaration", () => {
    expect(definePlaybook(valid)).toBe(valid);
  });

  it.each<[string, Partial<PlaybookContract<Facts, Hold>>]>([
    ["a bad key", { key: "Idling!" }],
    ["version 0", { version: 0 }],
    ["no signals", { signals: [] }],
    ["duplicate facts", { facts: [valid.facts[0]!, valid.facts[0]!] }],
    ["a fact with no max age", { facts: [{ key: "position", maxAgeMs: 0, source: "samsara_positions" }] }],
    ["a fact with no source", { facts: [{ key: "position", maxAgeMs: 1, source: " " as OpsFactSource }] }],
    ["a fact from a source no freshness reader watches (D-ORC36)", { facts: [{ key: "position", maxAgeMs: 1, source: "samsara" as OpsFactSource }] }],
    ["the breaker's hold reused as its own (D-ORC36)", { holdReasons: ["not_idle", "connector_stale" as Hold] }],
    ["an engine hold reused", { holdReasons: ["not_idle", "stale_fact" as Hold] }],
    ["duplicate actions", { actions: ["a.b", "a.b"] }],
    ["recheck 0", { recheckAfterMin: 0 }],
    ["maxAttempts 0", { maxAttempts: 0 }],
    ["escalation not rising", { escalation: [{ afterMin: 30, toRole: "admin" }, { afterMin: 30, toRole: "admin" }] }],
    ["a zero limit", { limits: { perDriverPerDay: 0, perOrgPerDay: 1 } }],
    ["a re-check hold that is not a hold reason", { recheckHolds: ["counting" as Hold], holdRecheckMin: 1 }],
    ["duplicate re-check holds", { recheckHolds: ["off_duty", "off_duty"], holdRecheckMin: 1 }],
    ["re-check holds with no holdRecheckMin", { recheckHolds: ["off_duty"] }],
    ["holdRecheckMin 0", { recheckHolds: ["off_duty"], holdRecheckMin: 0 }],
    ["holdRecheckMin with no re-check hold", { holdRecheckMin: 1 }],
    ["a hold label for a key that is not a hold reason", { holdLabels: { counting: "Counting" } as Partial<Record<Hold, string>> }],
    ["an empty hold label", { holdLabels: { off_duty: "  " } }],
    ["evidence carried from its own version", { version: 3, evidenceCarriesFrom: 3 }],
    ["evidence carried from version 0", { version: 3, evidenceCarriesFrom: 0 }],
    ["an empty label", { label: "  " }],
    ["a suppression hold reused as its own (D-ORC35)", { holdReasons: ["not_idle", "in_shop" as Hold] }],
    ["the execution hold reused as its own (D-ORC38)", { holdReasons: ["not_idle", "opted_out" as Hold] }],
    ["the deferral hold reused as its own (D-ORC38)", { holdReasons: ["not_idle", "deferred" as Hold] }],
    ["maxDeferMin 0", { maxDeferMin: 0 }],
    ["a fractional maxDeferMin", { maxDeferMin: 1.5 }],
  ])("refuses %s", (_name, patch) => {
    expect(() => definePlaybook({ ...valid, ...patch })).toThrow(/Playbook/);
  });
});

describe("freshness first (D-ORC6)", () => {
  const now = new Date("2026-12-02T15:00:00Z");
  const fresh = { position: "2026-12-02T14:59:00Z", hos: "2026-12-02T14:55:00Z" };

  it("passes fresh facts", () => {
    expect(freshnessHold(valid.facts, fresh, now)).toBeNull();
  });

  it("holds on a missing fact before a stale one, in declaration order", () => {
    expect(freshnessHold(valid.facts, { hos: "2026-12-02T10:00:00Z" }, now)).toEqual({ hold: "missing_fact", fact: "position" });
    expect(freshnessHold(valid.facts, { ...fresh, position: "2026-12-02T14:57:59Z" }, now)).toEqual({ hold: "stale_fact", fact: "position" });
    expect(freshnessHold(valid.facts, { ...fresh, hos: "garbage" }, now)).toEqual({ hold: "missing_fact", fact: "hos" });
  });

  it("a stale fact never reaches the gate, even when the gate would act", () => {
    let gateCalls = 0;
    const p = { ...valid, gate: () => { gateCalls++; return { act: true } as const; } };
    const facts = { position: { idle: true }, hos: { onDuty: true } };
    expect(decide(p, facts, { ...fresh, hos: "2026-12-02T14:00:00Z" }, now)).toEqual({ hold: "stale_fact", fact: "hos" });
    expect(gateCalls).toBe(0);
    expect(decide(p, facts, fresh, now)).toEqual({ act: true });
    expect(gateCalls).toBe(1);
  });

  it("passes the gate's own hold through", () => {
    expect(decide(valid, { position: { idle: false }, hos: { onDuty: true } }, fresh, now)).toEqual({ hold: "not_idle" });
  });
});

describe("limits (D-ORC11)", () => {
  it("holds at the limit, org before driver; no driver means only the org limit applies", () => {
    expect(limitHold(valid.limits, { driverToday: 2, orgToday: 199 })).toBeNull();
    expect(limitHold(valid.limits, { driverToday: 3, orgToday: 0 })).toBe("driver_limit");
    expect(limitHold(valid.limits, { driverToday: 3, orgToday: 200 })).toBe("org_limit");
    expect(limitHold(valid.limits, { driverToday: null, orgToday: 5 })).toBeNull();
  });
});

describe("re-check holds (ORC-K3b)", () => {
  it("accepts a declared \"not yet\" hold and names it; every other hold and every engine hold is final", () => {
    const p = definePlaybook({ ...valid, recheckHolds: ["off_duty"], holdRecheckMin: 1 });
    expect(isRecheckHold(p, "off_duty")).toBe(true);
    expect(isRecheckHold(p, "not_idle")).toBe(false);
    expect(isRecheckHold(p, "stale_fact")).toBe(false);
    expect(isRecheckHold(valid, "off_duty")).toBe(false);
  });
});

describe("hold labels (ORC-K4b)", () => {
  it("names a declared hold in words, and a hold with no label (or an engine hold) has none, so the desk shows its key", () => {
    const p = definePlaybook({ ...valid, holdLabels: { off_duty: "Driver is off duty" } });
    expect(playbookHoldLabel(p, "off_duty")).toBe("Driver is off duty");
    expect(playbookHoldLabel(p, "not_idle")).toBeNull();
    expect(playbookHoldLabel(p, "stale_fact")).toBeNull();
    expect(playbookHoldLabel(valid, "off_duty")).toBeNull();
  });
});

describe("version-scoped evidence (D-ORC32, ORC-K5)", () => {
  it("counts the current version alone, or from the version it declares its evidence carries from", () => {
    expect(evidenceVersions(definePlaybook({ ...valid, version: 3 }))).toEqual({ from: 3, to: 3 });
    expect(evidenceVersions(definePlaybook({ ...valid, version: 3, evidenceCarriesFrom: 2 }))).toEqual({ from: 2, to: 3 });
  });
});

describe("how long a decision may wait (D-ORC38, ORC-K6)", () => {
  it("a playbook that declared no maxDeferMin keeps a deferred decision no longer than it takes to decide again", () => {
    expect(opsDeferredMaxMin(definePlaybook(valid))).toBe(valid.recheckAfterMin);
    expect(opsDeferredMaxMin(definePlaybook({ ...valid, maxDeferMin: 600 }))).toBe(600);
  });
});
