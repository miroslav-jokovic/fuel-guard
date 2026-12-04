import { describe, expect, it } from "vitest";
import type { SamsaraSubjects } from "../../roster/index.js";
import type { StoredWarning } from "../../samsara/index.js";
import { tireWarningOf } from "./tireFigures.js";

/**
 * ORC-R1 detail — the tire list names each unit, its truck and its driver the way the Follow-ups desk does
 * (`readSamsaraSubjects`): a trailer's truck is the one it was with when its lamp came on (recorded on the
 * episode, Q-BD1) and its driver is that truck's, a truck
 * alert's driver is Samsara's driver on the incident, and a shared yard login is never named.
 */

const warning = (over: Partial<StoredWarning>): StoredWarning => ({
  id: "w1",
  source: "atis",
  sourceKey: "k",
  kind: "atis",
  subjectKind: "trailer",
  vehicleSamsaraId: null,
  trailerSamsaraId: "st-1",
  driverSamsaraId: null,
  unitName: null,
  driverName: null,
  label: "Trailer tire losing air (ATIS lamp on)",
  happenedAt: "2026-12-03T10:00:00.000Z",
  endedAt: "2026-12-03T11:00:00.000Z",
  stillActive: false,
  samsaraUrl: null,
  detail: {},
  updatedAt: "2026-12-03T11:00:00.000Z",
  subjectId: "st-1",
  ...over,
});

const subjects = (): SamsaraSubjects => {
  const t812 = { id: "v-812", unitNumber: "812", driverId: "d-ana" };
  const t764 = { id: "v-764", unitNumber: "764", driverId: "d-shop" };
  const ana = { id: "d-ana", name: "Ana Road", phone: null, sharedLogin: false };
  const dee = { id: "d-dee", name: "Dee Hill", phone: null, sharedLogin: false };
  const shop = { id: "d-shop", name: "Shop Login", phone: null, sharedLogin: true };
  return {
    trucksBySamsaraId: new Map([["sv-812", t812], ["sv-764", t764]]),
    trailersBySamsaraId: new Map([["st-1", { id: "tr-1", unitNumber: "R535973", vehicleId: "v-812" }]]),
    driversBySamsaraId: new Map([["sd-dee", dee], ["sd-shop", shop]]),
    trucksById: new Map([["v-812", t812], ["v-764", t764]]),
    driversById: new Map([["d-ana", ana], ["d-dee", dee], ["d-shop", shop]]),
  };
};

describe("tireWarningOf — who has the unit with the tire warning", () => {
  it("names the truck the trailer was with when its lamp came on, and that truck's driver", () => {
    expect(tireWarningOf(warning({ vehicleSamsaraId: "sv-812" }), subjects())).toMatchObject({ kind: "trailer", unitKey: "st-1", unit: "R535973", truck: "812", driver: "Ana Road" });
  });

  it("never falls back to the trailer's five-day pairing when no truck was recorded for the lamp (Q-BD1)", () => {
    // st-1 is paired to 812 in the roster; the lamp has no truck of its own yet, so none is named.
    expect(tireWarningOf(warning({ vehicleSamsaraId: null }), subjects())).toMatchObject({ unit: "R535973", truck: null, driver: null });
    // …and a recorded truck wins over the pairing when they differ.
    expect(tireWarningOf(warning({ vehicleSamsaraId: "sv-764" }), subjects())).toMatchObject({ truck: "764", driver: null });
  });

  it("keeps a trailer the roster does not know, unpaired and with no driver, rather than dropping the leak", () => {
    expect(tireWarningOf(warning({ trailerSamsaraId: "st-unknown" }), subjects())).toMatchObject({ unit: "Trailer not in the roster", truck: null, driver: null });
  });

  it("names a truck alert's driver from the incident, and falls back to the truck's assigned driver", () => {
    const alert = { source: "alert", kind: "alert:c1", subjectKind: "truck" as const, trailerSamsaraId: null, vehicleSamsaraId: "sv-812" };
    expect(tireWarningOf(warning({ ...alert, driverSamsaraId: "sd-dee" }), subjects())).toMatchObject({ kind: "truck", unit: "812", truck: null, driver: "Dee Hill" });
    expect(tireWarningOf(warning({ ...alert }), subjects())).toMatchObject({ driver: "Ana Road" });
    expect(tireWarningOf(warning({ ...alert, driverSamsaraId: "sd-gone", driverName: "Samsara Name" }), subjects())).toMatchObject({ driver: "Samsara Name" });
  });

  it("never names a shared yard or shop login as the driver (Q-WD17)", () => {
    const alert = { source: "alert", kind: "alert:c1", subjectKind: "truck" as const, trailerSamsaraId: null, vehicleSamsaraId: "sv-764" };
    expect(tireWarningOf(warning({ ...alert, driverSamsaraId: "sd-shop" }), subjects())).toMatchObject({ unit: "764", driver: null });
  });
});
