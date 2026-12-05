import { describe, expect, it } from "vitest";
import {
  BRIEFING_IDLE_MIN_HOURS,
  BRIEFING_LIST_CAP,
  briefingIdleTrucksView,
  briefingTables,
  briefingTiresView,
  tireFacts,
  type BriefingIdleTruck,
  type BriefingTireWarning,
} from "./briefingDetail.js";
import { briefingFacts, briefingPeriod, briefingViewFor, type BriefingOrgFigures } from "./briefings.js";
import { renderBriefingEmail } from "./briefingEmail.js";
import type { BriefingRecord } from "./briefingsContract.js";

/**
 * ORC-R1 detail (owner request 2026-12-04): the briefing names WHICH trucks idled and who drove them, and
 * which trucks and trailers had a tire warning and who has them.
 */

const truck = (unit: string, idleH: number, drivers: string[] = [`Driver ${unit}`]): BriefingIdleTruck => ({
  unit,
  drivers,
  idleH,
  avoidableH: idleH / 2,
  avoidableUsd: idleH * 3.1,
  idlePct: 40,
  judged: true,
});

describe("briefingIdleTrucksView — which trucks idled, and who was in them", () => {
  it("lists trucks at or over the floor, most idle first, and counts the rest", () => {
    const v = briefingIdleTrucksView([truck("1", 0.5), truck("2", 7.25), truck("3", BRIEFING_IDLE_MIN_HOURS), truck("4", 0)], true);
    expect(v.trucksIdled).toBe(3);
    expect(v.trucksOverMin).toBe(2);
    expect(v.rows.map((r) => [r.unit, r.idleHours, r.drivers])).toEqual([
      ["2", 7.3, ["Driver 2"]],
      ["3", 1, ["Driver 3"]],
    ]);
    expect(v.rows[0]!.avoidableUsd).toBe(22);
  });

  it("drops only the dollars for a reader who cannot view accounting", () => {
    const v = briefingIdleTrucksView([truck("2", 7.25)], false);
    expect(v.rows[0]).toMatchObject({ idleHours: 7.3, avoidableHours: 3.6, avoidableUsd: null });
  });

  it("says 'Not judged' for a truck the Idling page could not judge, never a zero avoidable", () => {
    const v = briefingIdleTrucksView([{ ...truck("790", 4.2), judged: false }], true);
    expect(v.rows[0]).toMatchObject({ avoidableHours: null, avoidableUsd: null });
    expect(briefingTables(v, null)[0]!.rows[0]).toEqual(["790", "Driver 790", "4.2 h", "Not judged", "40%"]);
  });

  it("caps the list and says how many more the Idling page has", () => {
    const many = Array.from({ length: BRIEFING_LIST_CAP + 5 }, (_, i) => truck(String(100 + i), 2 + i / 100));
    const v = briefingIdleTrucksView(many, true);
    expect(v.rows).toHaveLength(BRIEFING_LIST_CAP);
    const [table] = briefingTables(v, null);
    expect(table!.note).toContain("5 more on the Idling page");
  });
});

const W = { fromIso: "2026-12-03T06:00:00.000Z", toIso: "2026-12-04T06:00:00.000Z", nowMs: Date.parse("2026-12-04T13:00:00Z") };
const lamp = (over: Partial<BriefingTireWarning>): BriefingTireWarning => ({
  kind: "trailer",
  unitKey: "t1",
  unit: "R1",
  truck: "812",
  driver: "Ana Road",
  happenedAt: "2026-12-03T10:00:00.000Z",
  endedAt: "2026-12-03T11:00:00.000Z",
  stillActive: false,
  ...over,
});

describe("briefingTiresView — one row per truck or trailer with a tire warning", () => {
  it("counts a trailer's lamp episodes and sums the hours on inside the day", () => {
    const v = briefingTiresView(
      [
        lamp({}),
        // began the evening before: only its part of the day counts (06:00 → 07:30 = 1.5 h)
        lamp({ happenedAt: "2026-12-02T20:00:00.000Z", endedAt: "2026-12-03T07:30:00.000Z" }),
      ],
      W,
    );
    expect(v).toMatchObject({ trucks: 0, trailers: 1, stillOn: 0 });
    expect(v.rows[0]).toMatchObject({ unit: "R1", truck: "812", driver: "Ana Road", episodes: 2, hoursOn: 2.5, stillOn: false });
  });

  it("leaves out a trailer lamp shorter than the desk's ATIS minimum, so the email and the desk agree on a leak", () => {
    const v = briefingTiresView([lamp({ endedAt: "2026-12-03T10:05:00.000Z" })], W);
    expect(v.trailers).toBe(0);
    expect(tireFacts(v)).toEqual(["Tire pressure: no truck tire alert and no trailer tire lamp."]);
  });

  it("puts a warning still on first, counted to the end of the day, and names the latest truck and driver", () => {
    const v = briefingTiresView(
      [
        lamp({ unitKey: "t2", unit: "R2", truck: "700", driver: "Old Driver", happenedAt: "2026-12-03T08:00:00.000Z", endedAt: "2026-12-03T16:00:00.000Z" }),
        lamp({ happenedAt: "2026-12-04T04:00:00.000Z", endedAt: null, stillActive: true, truck: "905", driver: "Bo Lane" }),
        lamp({ truck: "812", driver: "Ana Road" }),
      ],
      W,
    );
    expect(v.rows.map((r) => [r.unit, r.stillOn, r.truck, r.driver, r.hoursOn])).toEqual([
      ["R1", true, "905", "Bo Lane", 3],
      ["R2", false, "700", "Old Driver", 8],
    ]);
    expect(v.stillOn).toBe(1);
  });

  it("gives a truck's instant TPMS alert no made-up duration", () => {
    const v = briefingTiresView([lamp({ kind: "truck", unitKey: "v1", unit: "764", truck: null, driver: "Dee Hill", endedAt: null })], W);
    expect(v.rows[0]).toMatchObject({ kind: "truck", unit: "764", episodes: 1, hoursOn: null });
    expect(tireFacts(v)).toEqual(["Tire pressure: 1 truck with a low tire pressure alert and 0 trailers with the tire lamp on."]);
  });
});

const FIGURES: BriefingOrgFigures = {
  idle: { current: null, previous: null },
  fuelProblemsByRole: {},
  followUpsOpen: { maintenance: 0, safety: 0, compliance: 0, route: 0, idling: 0 },
  connectors: [],
  onCallWithoutNumber: [],
  idleTrucks: [truck("812", 12.34, ["Ana Road"]), truck("790", 4.2, [])],
  tires: briefingTiresView([lamp({ stillActive: true, endedAt: null })], W),
  automations: { from: "2026-11-25", to: "2026-12-01", workers: [] },
  shadow: { from: "2026-12-01", to: "2026-12-01", workers: [] },
};

describe("the lists in the briefing — shown to who can open their page, in the email under the figures", () => {
  it("shows the idle list with the Idling page and the tire list with the Follow-ups desk, and neither without", () => {
    const admin = briefingViewFor({ userId: "a", role: "admin" }, FIGURES);
    expect(admin.idleTrucks?.rows.map((r) => r.unit)).toEqual(["812", "790"]);
    expect(admin.tires?.trailers).toBe(1);
    const shut = briefingViewFor({ userId: "d", role: "dispatcher", surfaces: { "safety.idling": false, "maintenance.follow-ups": false } }, FIGURES);
    expect(shut.idleTrucks).toBeNull();
    expect(shut.tires).toBeNull();
  });

  it("renders both tables in the email, driver names and still-on included, with no dollars a reader may not see", () => {
    const period = briefingPeriod("daily", "2026-12-04");
    const view = briefingViewFor({ userId: "a", role: "admin" }, FIGURES);
    const record: BriefingRecord = {
      version: 1,
      kind: "daily",
      period: { from: period.from, to: period.to, label: period.label },
      view,
      facts: briefingFacts(period, view),
      paragraphs: ["Summary."],
      prose: { source: "template", promptVersion: "v", model: null, inputHash: null, requestId: null, inputTokens: null, outputTokens: null, fallbackReason: "no_key" },
      generatedAt: "2026-12-04T13:00:00Z",
    };
    const email = renderBriefingEmail(record, "https://app.example", "/operations/briefings");
    expect(email.html).toContain("Trucks that idled");
    expect(email.html).toContain("<td style=\"padding:4px 8px;border-bottom:1px solid #e5e7eb;text-align:left;vertical-align:top\">Ana Road</td>");
    expect(email.text).toContain("812 · Ana Road · 12.3 h · 6.2 h · $38 · 40%");
    expect(email.text).toContain("790 · Not known · 4.2 h");
    expect(email.text).toContain("R1 · Trailer tire lamp · 812 · Ana Road · 1 · 20.0 h · Still on");

    const noMoney = { ...record, view: { ...view, idleTrucks: briefingIdleTrucksView(FIGURES.idleTrucks!, false) } };
    expect(renderBriefingEmail(noMoney, "https://app.example", "/b").text).not.toContain("$38");
  });
});
