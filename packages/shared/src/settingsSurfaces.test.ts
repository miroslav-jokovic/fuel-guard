import { describe, expect, it } from "vitest";
import { USER_ROLES } from "./constants.js";
import { callerCanView, type SectionClaim } from "./auth.js";
import { surfaceAllowed, surfaceGateAllows, surfaceStartsOn } from "./surfaces.js";
import { SURFACES } from "./surfaceCatalogue.js";
import { GRANTABLE_SURFACES, NAV_SURFACES } from "./surfaceLookups.js";
import { ADMIN_ONLY_SURFACES } from "./surfaceLookups.js";
import { directoryScreens } from "./surfaceLookups.js";

/**
 * The Settings screens as permissions (SETTINGS-PERMISSIONS-PLAN.md SP1, Q-SET1..3 ruled (a) on
 * 2026-09-30, and Q-SET2 revised by the owner the same day: *"make all admin only by default, hide
 * Settings too"*).
 *
 * So the day-one answer is one sentence, and the first block asserts it for every role against every
 * screen the directory links to — iterated from the catalogue, so a screen added later is held to it
 * without anyone remembering this file: with the shipped matrix and no org answers, only the admin
 * reaches any Settings screen, or the Settings entry itself.
 */
const surface = (key: string) => SURFACES.find((s) => s.key === key)!;
const SETTINGS = surface("admin.settings");
// A driver never reaches a web route (the guard sends them to the app first), so they are not a case.
const OFFICE_ROLES = USER_ROLES.filter((r) => r !== "driver");

describe("by default only the admin sees Settings (Q-SET2 as revised)", () => {
  it("links the directory to all twenty-nine screens, so this block is not vacuous", () => {
    expect(directoryScreens("admin.settings")).toHaveLength(29);
  });

  /**
   * The one exception the owner ruled (DQ-INTO-DRIVERS-PLAN D-DQ20, 2026-11-05): Carrier records starts
   * on for the two roles holding `roster: manage`, so for them the Settings entry opens onto that one
   * card. Every other screen, and every other role, keeps Q-SET2's closed default.
   */
  const STARTS_ON: Partial<Record<string, readonly string[]>> = {
    fleet_manager: ["safety.carrier-records"],
    safety_manager: ["safety.carrier-records"],
  };
  for (const r of OFFICE_ROLES) {
    it(`resolves every Settings screen, and the Settings entry, for ${r} by Q-SET2 and D-DQ20`, () => {
      const on = STARTS_ON[r] ?? [];
      for (const s of directoryScreens("admin.settings"))
        expect(surfaceAllowed(s, r, null, null), `${s.key} for ${r}`).toBe(r === "admin" || on.includes(s.key));
      expect(surfaceAllowed(SETTINGS, r, null, null), `the Settings entry for ${r}`).toBe(r === "admin" || on.length > 0);
    });
  }

  it("keeps a screen that starts off OFF when the screen claim could not be read", () => {
    // `surfaceClaimFor` fails open to `{}`. Before SP1, `{}` meant "no denials"; for a screen that
    // starts off it must still mean off, or a database blip would hand a fleet manager Organization.
    expect(surfaceAllowed(surface("admin.settings.org"), "fleet_manager", null, {})).toBe(false);
    expect(surfaceAllowed(SETTINGS, "fleet_manager", null, { "safety.carrier-records": false })).toBe(false);
    // …while the one screen that starts ON still opens on an unread claim: `{}` denies nothing.
    expect(surfaceAllowed(surface("safety.carrier-records"), "safety_manager", null, {})).toBe(true);
  });
});

describe("the Settings entry follows the screens behind it", () => {
  it("appears for a role the admin has turned one screen on for, and only that", () => {
    expect(surfaceAllowed(SETTINGS, "fleet_manager", null, { "admin.settings.org": true })).toBe(true);
    expect(surfaceAllowed(SETTINGS, "auditor", null, { "admin.settings.org": true })).toBe(false);
  });

  it("appears for a safety manager given Recruiting, though they hold no settings section", () => {
    // The directory has no section of its own to refuse them with — its screens ask their own.
    expect(callerCanView("safety_manager", "settings", null)).toBe(false);
    expect(surfaceAllowed(SETTINGS, "safety_manager", null, { "admin.recruiting": true })).toBe(true);
  });

  it("stays hidden when the only screen turned on is one the role's section cannot reach (D-SURF2)", () => {
    expect(surfaceAllowed(SETTINGS, "dispatcher", null, { "admin.settings.org": true })).toBe(false);
  });

  it("answers the role half too: every office role reaches the entry, since Chat teams can be given to any of them", () => {
    // `canReachSurface` is AND-ed with `surfaceAllowed` in the sidebar. Until D-CHAT21 (2026-10-25) a
    // technician's sections reached no Settings screen, so the role half said no; `chat.teams` is a
    // `STAFF` screen any office role may be given, so the role half now says yes for every office role
    // and the entry's answer is the screens' own: closed until one is turned on.
    for (const r of OFFICE_ROLES) expect(surfaceGateAllows(SETTINGS, r, null), r).toBe(true);
    expect(surfaceGateAllows(SETTINGS, "driver", null)).toBe(false);
    expect(surfaceAllowed(SETTINGS, "technician", null, {})).toBe(false);
    expect(surfaceAllowed(SETTINGS, "technician", null, { "chat.teams": true })).toBe(true);
  });

  it("is filled from `reachedFrom` alone, so the entry and the cards are one list", () => {
    expect(SETTINGS.gate.kind).toBe("directory");
    if (SETTINGS.gate.kind === "directory")
      expect(SETTINGS.gate.screens.map((s) => s.key)).toEqual(directoryScreens("admin.settings").map((s) => s.key));
  });
});

describe("a section can open the door, but only an admin's answer walks a role through it", () => {
  it("does not grant a screen that starts off when an org widens the role's section", () => {
    const widened: SectionClaim = { settings: "manage" };
    expect(surfaceAllowed(surface("admin.settings.org"), "dispatcher", widened, null)).toBe(false);
    expect(surfaceAllowed(surface("admin.settings.audit"), "dispatcher", widened, null)).toBe(false);
    // …while a screen outside Settings still follows the section alone, as it always has.
    expect(surfaceAllowed(surface("fuel.log"), "dispatcher", { fuel: "manage" }, null)).toBe(true);
  });

  it("turns a screen on for a role or a person that holds its section", () => {
    expect(surfaceAllowed(surface("admin.settings.org"), "fleet_manager", null, { "admin.settings.org": true })).toBe(true);
  });

  it("never lifts a role past a section it does not hold (D-SURF2)", () => {
    expect(surfaceAllowed(surface("admin.settings.org"), "dispatcher", null, { "admin.settings.org": true })).toBe(false);
    expect(
      surfaceAllowed(surface("admin.settings.org"), "fleet_manager", { settings: "none" }, { "admin.settings.org": true }),
    ).toBe(false);
  });

  it("turns the audit log on for an auditor only when the org says so (Q-SET3)", () => {
    expect(surfaceAllowed(surface("admin.settings.audit"), "auditor", null, null)).toBe(false);
    expect(surfaceAllowed(surface("admin.settings.audit"), "auditor", null, { "admin.settings.audit": true })).toBe(true);
  });

  it("starts off only editable roles: admin keeps every screen, since nobody can answer for them", () => {
    expect(surfaceStartsOn(surface("admin.settings.org"), "admin")).toBe(true);
    expect(surfaceStartsOn(surface("admin.settings.org"), "fleet_manager")).toBe(false);
    expect(surfaceStartsOn(surface("admin.settings.audit"), "auditor")).toBe(false);
    // A screen with no starting default still starts on — the rule is Settings', not everyone's.
    expect(surfaceStartsOn(surface("fuel.log"), "fleet_manager")).toBe(true);
  });
});

describe("the catalogue says what the rulings said", () => {
  // Q-SET1's four, FleetPal's connection (2026-10-04), and Med-Stop's (2026-10-13) — each vendor key
  // that speaks for the carrier is `ADMIN`, for its reason in namedGrants.ts. Broker mail (Q-BM9,
  // 2026-11-24): the admin alone decides whose Outlook is read. Follow-up rules (WARNING-DESK-PLAN D-WD10,
  // 2026-11-26): "only Admin set rules". Automatic checks (OPERATIONS-ORCHESTRATOR-PLAN Q-ORC7, ORC-R2b,
  // 2026-12-03): the admin alone moves a playbook's mode; the API's `ops.playbooks` grant is the gate there.
  it("keeps exactly Q-SET1's four screens, the two vendor-key screens, Broker mail, Follow-up rules and Automatic checks admin-only", () => {
    expect(ADMIN_ONLY_SURFACES.map((s) => s.key).sort()).toEqual(
      ["admin.settings.broker-mail", "admin.settings.card-control", "admin.settings.efs", "admin.settings.fleetpal", "admin.settings.medstop", "admin.settings.operations", "admin.settings.permissions", "admin.users", "maintenance.follow-ups.rules"],
    );
  });

  it("offers every other Settings screen as its own permission, and none of them in the sidebar", () => {
    const grantable = new Set(GRANTABLE_SURFACES.map((s) => s.key));
    const nav = new Set(NAV_SURFACES.map((s) => s.key));
    for (const s of directoryScreens("admin.settings")) {
      expect(grantable.has(s.key), s.key).toBe(s.gate.kind !== "admin");
      expect(nav.has(s.key), s.key).toBe(false);
    }
  });
});

describe("Chat teams is a permission any office role can be given (D-CHAT21)", () => {
  const TEAMS = surface("chat.teams");

  it("is a Permissions-page row, while the Chat screen itself is not", () => {
    const grantable = new Set(GRANTABLE_SURFACES.map((s) => s.key));
    expect(grantable.has("chat.teams")).toBe(true);
    expect(grantable.has("chat")).toBe(false);
  });

  it("is the admins' until somebody is given it", () => {
    expect(surfaceAllowed(TEAMS, "admin", null, {})).toBe(true);
    for (const r of OFFICE_ROLES.filter((x) => x !== "admin")) expect(surfaceAllowed(TEAMS, r, null, {}), r).toBe(false);
  });

  it("can be given to a role no section would have let near it, and never to a driver", () => {
    // The point of the ruling: a section gate would have capped it at that section's holders (D-SURF2).
    expect(surfaceAllowed(TEAMS, "dispatcher", null, { "chat.teams": true })).toBe(true);
    expect(surfaceAllowed(TEAMS, "technician", { settings: "none" }, { "chat.teams": true })).toBe(true);
    expect(surfaceAllowed(TEAMS, "driver", null, { "chat.teams": true })).toBe(false);
  });
});
