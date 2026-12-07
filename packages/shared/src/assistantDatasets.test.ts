import { describe, expect, it } from "vitest";
import { ASSISTANT_DATASET_MODULES, ASSISTANT_DATASETS, ASSISTANT_DATASET_NAMES, assistantDatasetsFor } from "./assistantDatasets.js";
import { ASSISTANT_TOOL_MODULES, assistantToolsFor } from "./assistantContract.js";
import { MODULE_KEYS, type ModuleSet } from "./entitlements.js";
import { canReachSurface } from "./surfaces.js";
import { SURFACES } from "./surfaceCatalogue.js";
import type { UserRole } from "./constants.js";

/**
 * `query_data`'s per-dataset gate (D-AIN13, 2026-12-01): a dataset is offered exactly when its PAGE is.
 * The owner's facts are pinned by role so a matrix change that moves one shows up here by name.
 */
const ALL = new Set(MODULE_KEYS) as ModuleSet;
const NONE = new Set() as ModuleSet;

describe("assistantDatasetsFor", () => {
  it("every dataset names a real page, and offers it to exactly the roles that page's gate lets in", () => {
    for (const d of ASSISTANT_DATASET_NAMES) {
      const page = SURFACES.find((s) => s.key === ASSISTANT_DATASETS[d].surfaceKey);
      expect(page, d).toBeDefined();
      for (const role of ["admin", "fleet_manager", "dispatcher", "safety_manager", "accountant", "recruiter", "technician"] as UserRole[]) {
        expect(assistantDatasetsFor(role, null, ALL).includes(d), `${role} ${d}`).toBe(canReachSurface(page!, role, ALL, null));
      }
    }
  });

  it("the loads go to whoever may open Loads, and not to a safety manager or accountant who may not", () => {
    expect(assistantDatasetsFor("dispatcher", null, ALL)).toContain("loads");
    expect(assistantDatasetsFor("fleet_manager", null, ALL)).toContain("loads");
    expect(assistantDatasetsFor("safety_manager", null, ALL)).not.toContain("loads");
    expect(assistantDatasetsFor("accountant", null, ALL)).not.toContain("loads");
  });

  it("a carrier that never bought Dispatch gets no loads, as its Loads page refuses", () => {
    expect(assistantDatasetsFor("admin", null, NONE)).not.toContain("loads");
    expect(ASSISTANT_DATASET_MODULES).toContain("dispatch");
    for (const m of ASSISTANT_DATASET_MODULES) expect(ASSISTANT_TOOL_MODULES).toContain(m);
  });

  it("the idle days go to whoever may open Idling (safety view): a safety manager yes, a dispatcher no", () => {
    expect(assistantDatasetsFor("safety_manager", null, ALL)).toContain("idle_days");
    expect(assistantDatasetsFor("dispatcher", null, ALL)).not.toContain("idle_days");
  });

  it("the roadside inspections follow Roadside inspections (safety), the driver files follow Drivers (roster)", () => {
    expect(assistantDatasetsFor("safety_manager", null, ALL)).toEqual(expect.arrayContaining(["inspections", "driver_files"]));
    // A recruiter may open Drivers (roster view) and nothing else here: the data tool is now theirs, for the files.
    expect(assistantDatasetsFor("recruiter", null, ALL)).toEqual(["driver_files"]);
    expect(assistantDatasetsFor("dispatcher", null, ALL)).not.toContain("inspections");
  });

  it("the alerts follow Fuel alerts (safety view): a safety manager yes, a dispatcher no", () => {
    expect(assistantDatasetsFor("safety_manager", null, ALL)).toContain("alerts");
    expect(assistantDatasetsFor("dispatcher", null, ALL)).not.toContain("alerts");
  });

  it("a driver, and a role with no dataset page, is never offered query_data", () => {
    expect(assistantDatasetsFor("driver", null, ALL)).toEqual([]);
    // A technician narrowed off Vehicles opens no dataset's page.
    expect(assistantDatasetsFor("technician", { equipment: "none" }, ALL)).toEqual([]);
    expect(assistantToolsFor("technician", { equipment: "none" }, ALL)).not.toContain("query_data");
    expect(assistantToolsFor("safety_manager", null, ALL)).toContain("query_data");
  });

  it("the trucks follow Vehicles (equipment view): technician and dispatcher yes, recruiter no (D-AIN14)", () => {
    // 2026-12-07: "what is fuel level for 848" — the Vehicles page's Fuel level column, so whoever opens it.
    expect(assistantDatasetsFor("technician", null, ALL)).toEqual(["trucks"]);
    expect(assistantDatasetsFor("dispatcher", null, ALL)).toContain("trucks");
    expect(assistantDatasetsFor("admin", null, ALL)).toContain("trucks");
    expect(assistantDatasetsFor("recruiter", null, ALL)).not.toContain("trucks");
    expect(assistantDatasetsFor("dispatcher", { equipment: "none" }, ALL)).not.toContain("trucks");
  });
});
