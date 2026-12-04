import { describe, expect, it } from "vitest";
import { USER_ROLES } from "./constants.js";
import { alertDefinition } from "./alertRouting.js";
import { surfaceAllowed } from "./surfaces.js";
import { SURFACES } from "./surfaceCatalogue.js";
import { NAV_SURFACES } from "./surfaceLookups.js";

/**
 * ORC-W0 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC57; owner 2026-12-03: "no new pages", results show on the
 * Follow-ups desk, the bell and the daily email). The four Operations screens leave the product's doors
 * while their routes stay until W6 deletes the code.
 *
 * What can be wrong:
 *
 *  - A SCREEN STAYS IN THE SIDEBAR. The point of the step.
 *  - LEAVING WIDENS IT. A child answers to its parent's key but keeps its OWN gate and starts on for
 *    every role unless it says otherwise, so a STAFF child under an admin screen would open to every
 *    office role — the opposite of leaving. Each must be admin-gated itself.
 *  - THE EMAIL LOSES ITS READERS. The daily briefing's readers were "whoever can open Briefings"; with
 *    that page admin-only, a fleet manager would silently stop receiving the email the owner kept.
 */
const OPS = ["ops.overview", "ops.briefings", "ops.review"] as const;
const surface = (key: string) => SURFACES.find((s) => s.key === key)!;
const OFFICE_ROLES = USER_ROLES.filter((r) => r !== "driver");

describe("the Operations screens are out of the product's doors (ORC-W0)", () => {
  it("none of them, nor the Operations settings screen, is a sidebar entry", () => {
    const nav = NAV_SURFACES.map((s) => s.key);
    for (const k of [...OPS, "admin.settings.operations"]) expect(nav).not.toContain(k);
  });

  it("each answers to the admin's Automatic checks screen and opens for the admin alone", () => {
    for (const k of OPS) {
      expect(surface(k).parent).toBe("admin.settings.operations");
      for (const r of OFFICE_ROLES) expect(surfaceAllowed(surface(k), r, null, null), `${k} for ${r}`).toBe(r === "admin");
    }
  });

  it("the daily briefing still reaches admins and fleet managers: its readers are the routing, not the page", () => {
    const daily = alertDefinition("ops_briefing_daily");
    expect(daily.surface).toBeUndefined();
    expect(daily.defaults.map((d) => d.recipientKey).sort()).toEqual(["admin", "fleet_manager"]);
  });
});
