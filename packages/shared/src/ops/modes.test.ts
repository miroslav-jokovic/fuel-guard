import { describe, expect, it } from "vitest";
import {
  OPS_MODES,
  OPS_SWITCH_MODE,
  OPS_SWITCH_POSITIONS,
  effectiveMode,
  isModeRaise,
  orgPlaybookMode,
  playbookCeiling,
  policyPrincipal,
  switchPosition,
  type ModeInputs,
} from "./modes.js";

const base: ModeInputs = {
  globalDisabled: false,
  orgMode: "act",
  pilotVehicleIds: [],
  holdoutVehicleIds: [],
  vehicleId: "v-pilot",
  actionRisk: "reversible",
};

describe("effectiveMode (D-ORC11)", () => {
  it("the global kill switch wins over everything", () => {
    expect(effectiveMode({ ...base, globalDisabled: true })).toBe("off");
  });

  it("an empty pilot list is nobody: every vehicle stays in watch (D-ORC34)", () => {
    expect(effectiveMode(base)).toBe("watch");
    expect(effectiveMode({ ...base, orgMode: "confirm" })).toBe("watch");
  });

  it("pilot: all is the explicit fleet-wide act, and the holdout still holds under it", () => {
    expect(effectiveMode({ ...base, pilotAll: true })).toBe("act");
    expect(effectiveMode({ ...base, pilotAll: true, holdoutVehicleIds: ["v-pilot"] })).toBe("watch");
  });

  it("a non-empty pilot list keeps every other vehicle in watch", () => {
    const i = { ...base, pilotVehicleIds: ["v-pilot"] };
    expect(effectiveMode(i)).toBe("act");
    expect(effectiveMode({ ...i, vehicleId: "v-other" })).toBe("watch");
  });

  it("⚠ a driver-facing action with no vehicle is at most watch, whatever the org's mode or pilot: all (D-RW65)", () => {
    expect(effectiveMode({ ...base, vehicleId: null, driverFacing: true, pilotAll: true })).toBe("watch");
    expect(effectiveMode({ ...base, vehicleId: null, driverFacing: false })).toBe("act");
    expect(effectiveMode({ ...base, vehicleId: null })).toBe("act");
    expect(effectiveMode({ ...base, vehicleId: null, driverFacing: true, orgMode: "off" })).toBe("off");
  });

  it("a holdout vehicle is at most watch, even when it is also on the pilot list", () => {
    expect(effectiveMode({ ...base, pilotVehicleIds: ["v-pilot"], holdoutVehicleIds: ["v-pilot"] })).toBe("watch");
  });

  it("never raises a mode: an org in off stays off for a pilot vehicle", () => {
    expect(effectiveMode({ ...base, orgMode: "off", pilotVehicleIds: ["v-pilot"] })).toBe("off");
  });

  it("money and irreversible actions never run above confirm", () => {
    const pilot = { ...base, pilotVehicleIds: ["v-pilot"] };
    expect(effectiveMode({ ...pilot, actionRisk: "money" })).toBe("confirm");
    expect(effectiveMode({ ...pilot, actionRisk: "irreversible" })).toBe("confirm");
    expect(effectiveMode({ ...pilot, actionRisk: "read" })).toBe("act");
  });

  it("an org-level subject (no vehicle) ignores pilot and holdout lists", () => {
    expect(effectiveMode({ ...base, vehicleId: null, pilotVehicleIds: ["v-pilot"], holdoutVehicleIds: ["v-x"] })).toBe("act");
  });
});

describe("the switch (D-ORC50)", () => {
  it("off · shadow · on are stored as off · watch · act; confirm is no position", () => {
    expect(OPS_SWITCH_POSITIONS.map((p) => OPS_SWITCH_MODE[p])).toEqual(["off", "watch", "act"]);
    expect(OPS_MODES.map(switchPosition)).toEqual(["off", "shadow", null, "on"]);
  });
  it("a raise is any change that widens what automation may do; lowering never is", () => {
    expect(isModeRaise("off", "act")).toBe(true);
    expect(isModeRaise("watch", "act")).toBe(true);
    expect(isModeRaise("act", "off")).toBe(false);
    expect(isModeRaise("act", "watch")).toBe(false);
  });
});

describe("playbookCeiling", () => {
  it("is the highest any action allows; no actions means watch", () => {
    expect(playbookCeiling([])).toBe("watch");
    expect(playbookCeiling(["money"])).toBe("confirm");
    expect(playbookCeiling(["money", "reversible"])).toBe("act");
  });
});

it("names the policy principal policy:<key>", () => {
  expect(policyPrincipal("idling")).toBe("policy:idling");
});

describe("orgPlaybookMode — the playbook's row under the org cap", () => {
  it("defaults to watch with no row, and no cap leaves the row as it is", () => {
    expect(orgPlaybookMode(null, null)).toBe("watch");
    expect(orgPlaybookMode("act", null)).toBe("act");
  });
  it("the cap only ever lowers", () => {
    expect(orgPlaybookMode("act", "off")).toBe("off");
    expect(orgPlaybookMode("act", "confirm")).toBe("confirm");
    expect(orgPlaybookMode("watch", "act")).toBe("watch");
  });
});
