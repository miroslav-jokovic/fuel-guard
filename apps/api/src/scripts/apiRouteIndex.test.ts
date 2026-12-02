import { describe, expect, it } from "vitest";
import { EDITABLE_PERMISSION_KEYS } from "@silvicom/shared";
import { requireAdminOnly, requireAuth, requireAuthFirstStep, requireRole, requireSection } from "../middleware/auth.js";
import { requireFreshAuth } from "../middleware/requireFreshAuth.js";
import { requireSurface } from "../middleware/requireSurface.js";
import { requireNamedPermission } from "../modules/org/namedPermissionGate.js";
import { refuseApiTokens } from "../modules/org/apiKeys/apiKeysRoutes.js";
import { classify, renderIndex } from "./apiRouteIndex.js";
import type { Layer } from "../testing/routeWalk.js";

/**
 * The API route index's verdicts (INTEGRATION-API-PLAN D-API9, D-API18), read off the REAL gate factories —
 * so a gate that stops marking itself, or a token rule that moves, changes a verdict here first.
 */
type H = NonNullable<Layer["handle"]>;
const at = (...hs: unknown[]) => classify("GET /api/x", hs as H[]);

describe("what an API token may do on a route", () => {
  it("within its scopes, where the route asks for a section", () => {
    expect(at(requireAuth, requireSection("fuel", "view")).token).toBe("within its scopes");
  });

  it("full-access only, where it asks for a role, an admin-only act, a named permission or an admin screen", () => {
    expect(at(requireAuth, requireRole("admin", "dispatcher")).token).toBe("full-access only");
    expect(at(requireAuth, requireAdminOnly("api.tokens")).token).toBe("full-access only");
    expect(at(requireAuth, requireNamedPermission(EDITABLE_PERMISSION_KEYS[0]!)).token).toBe("full-access only");
    expect(at(requireAuth, requireSurface("admin.settings.card-control")).token).toBe("full-access only");
  });

  it("a screen gated by a section is not role-gated", () => {
    expect(at(requireAuth, requireSurface("dispatch.loads")).token).toBe("within its scopes");
  });

  it("refused on a person's own device routes and on the token routes themselves", () => {
    expect(at(requireAuthFirstStep).token).toBe("refused");
    expect(at(requireAuth, refuseApiTokens, requireAdminOnly("api.tokens")).token).toBe("refused");
  });

  it("not by token where nothing signs the caller in", () => {
    expect(at(requireSection("fuel")).token).toBe("not by token");
  });

  it("marks a step-up route as a confirmed action", () => {
    const r = at(requireAuth, requireSection("fuel"), requireFreshAuth());
    expect(r.confirmed).toBe(true);
    expect(r.gates).toEqual(["section(fuel/manage)", "step-up"]);
  });
});

describe("the rendered index", () => {
  it("counts the role-gated list in its heading, which the gate's ceiling reads", () => {
    const md = renderIndex([at(requireAuth, requireRole("admin")), at(requireAuth, requireSection("fuel"))]);
    expect(md).toContain("## Role-gated: full-access tokens only (1)");
    expect(md).toContain("## Every route (2)");
  });
});
