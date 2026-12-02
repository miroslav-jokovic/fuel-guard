import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { SURFACES } from "@silvicom/shared";
import type { Layer } from "../testing/routeWalk.js";

/**
 * The API route index (INTEGRATION-API-PLAN D-API9, D-API18; API-3b) — `docs/api/ROUTES.generated.md`.
 *
 * Derived from the running app, never written beside it: the walk is `testing/routeWalk.ts`'s, the one
 * the route-gate ledger already trusts, and each route's line is read off the handlers in front of it —
 * the markers the gates carry (`gateKind` + section/level, roles, adminOnly, permission; `surface` on
 * `requireSurface`) and, for the few plain functions that refuse a token outright, their names.
 *
 * What an API token may do on each route, in the words a partner's developer needs:
 *   - **refused** — never a token's: a person's own devices and second factor (D-API2), and the token
 *     management routes themselves (a leaked token must not mint its successor).
 *   - **full-access only** — the route asks for a ROLE (`requireRole`, `requireAdminOnly`,
 *     `requireNamedPermission`, or a screen kept for the admin). A token with any box unticked is refused
 *     there with 403 `token_scope_too_narrow` (D-API18). This list may only SHRINK: the ceiling is in
 *     `scripts/api-route-index.mjs`, and moving a route to `requireSection` is how one leaves it.
 *   - **within its scopes** — the route asks for sections, which a token's grid narrows.
 *   - **any signed-in token** — signed in, no section or role gate in front of the route (the handler
 *     may still decide; the ledger records why each such route is open to every member).
 *   - **not by token** — no `requireAuth` in front: public, or authenticated by its own credential.
 * A route that also asks for the password step-up is marked "confirmed action": a token passes it only
 * with "may perform confirmed actions" (D-API5).
 *
 * Run through `pnpm lint:api-route-index` (check) or `pnpm gen:api-route-index` (write).
 */

type Handle = NonNullable<Layer["handle"]>;

export type TokenAccess = "refused" | "full-access only" | "within its scopes" | "any signed-in token" | "not by token";

export interface IndexedRoute {
  method: string;
  path: string;
  gates: string[];
  token: TokenAccess;
  confirmed: boolean;
}

/** Plain functions (no marker) whose names say what they do to a token — matched by name, they are few. */
const SIGNS_IN = new Set(["requireAuth", "requireAuthFirstStep", "requireAuthOverLimit"]);
const REFUSES_TOKENS = new Set(["requireAuthFirstStep", "requireAuthOverLimit", "refuseApiTokens"]);

const adminScreen = (key: string) => SURFACES.find((s) => s.key === key)?.gate.kind === "admin";

/** A handler's gate, in the index's words, or null when it is not a gate. */
export function describeGate(h: Handle & { permission?: string }): string | null {
  if (h.surface) return `screen(${h.surface})`;
  if (!h.gateKind) return null;
  if (h.gateKind === "freshAuth") return "step-up";
  if (h.gateKind === "module") return "module";
  if (h.section) return `section(${h.section}/${h.level})`;
  if (h.specs) return `anySection(${(h.specs as Array<[string, string?]>).map(([s, l = "manage"]) => `${s}/${l}`).join(" | ")})`;
  if (h.adminOnly) return `adminOnly(${h.adminOnly})`;
  if (h.permission) return `permission(${h.permission})`;
  if (h.roles) return `role[${[...h.roles].sort().join(",")}]`;
  return "role check";
}

/** Is this handler a ROLE question that a narrowed token cannot answer (D-API18)? */
const asksForRole = (h: Handle & { permission?: string }) =>
  !!h.roles || !!h.adminOnly || !!h.permission || (!!h.surface && adminScreen(h.surface));

export function classify(key: string, handlers: readonly Handle[]): IndexedRoute {
  const space = key.indexOf(" ");
  const method = key.slice(0, space);
  const path = key.slice(space + 1);
  const gates = handlers.map(describeGate).filter((g): g is string => g !== null);
  const names = new Set(handlers.map((h) => h.name));
  const signsIn = [...names].some((n) => SIGNS_IN.has(n));
  let token: TokenAccess;
  if ([...names].some((n) => REFUSES_TOKENS.has(n))) token = "refused";
  else if (!signsIn) token = "not by token";
  else if (handlers.some(asksForRole)) token = "full-access only";
  else if (handlers.some((h) => h.section || h.specs || h.surface)) token = "within its scopes";
  else token = "any signed-in token";
  return { method, path, gates, token, confirmed: handlers.some((h) => h.gateKind === "freshAuth") };
}

const byPath = (a: IndexedRoute, b: IndexedRoute) => a.path.localeCompare(b.path) || a.method.localeCompare(b.method);

export function renderIndex(routes: readonly IndexedRoute[]): string {
  const sorted = [...routes].sort(byPath);
  const count = (t: TokenAccess) => sorted.filter((r) => r.token === t).length;
  const roleOnly = sorted.filter((r) => r.token === "full-access only");
  const line = (r: IndexedRoute) =>
    `| ${r.method} | \`${r.path}\` | ${r.gates.length ? r.gates.map((g) => `\`${g}\``).join(" ") : "—"} | ${r.token}${r.confirmed ? " · confirmed action" : ""} |`;
  return [
    "# API routes (generated)",
    "",
    "<!-- Generated by `pnpm gen:api-route-index` from the running app (apps/api/src/scripts/apiRouteIndex.ts). Do not edit: `pnpm lint:api-route-index` fails when this differs from a fresh run. -->",
    "",
    "Every `/api` and `/v1` route, the gates in front of it, and what an API token may do there (INTEGRATION-API-PLAN D-API9, D-API18).",
    "`/api` routes are the **complete tier**: unversioned, and they may change in any release. `/v1` routes are the **stable tier**: versioned, described in `docs/api/openapi.v1.json`, and changed only additively (`pnpm lint:api-compat`).",
    "",
    "| What a token may do | Routes |",
    "|---|---:|",
    ...(["within its scopes", "any signed-in token", "full-access only", "refused", "not by token"] as const).map((t) => `| ${t} | ${count(t)} |`),
    `| **all** | **${sorted.length}** |`,
    "",
    "- **within its scopes** — the route asks for sections; a token's Read/Write grid narrows them.",
    "- **any signed-in token** — no section or role gate in front of the route; the handler may still decide.",
    "- **full-access only** — the route asks for a role. A token with any box unticked gets 403 `token_scope_too_narrow`.",
    "- **refused** — a person's own devices and second factor, and the token management routes: never a token's.",
    "- **not by token** — public, or authenticated by its own credential.",
    "- **confirmed action** — also asks for the password step-up; a token passes only with \"may perform confirmed actions\".",
    "",
    `## Role-gated: full-access tokens only (${roleOnly.length})`,
    "",
    "This list may only shrink (D-API18). Moving a route from a role gate to `requireSection` takes it off the list and opens it to scoped tokens.",
    "",
    "| Method | Path | Gates | Token |",
    "|---|---|---|---|",
    ...roleOnly.map(line),
    "",
    `## Every route (${sorted.length})`,
    "",
    "| Method | Path | Gates | Token |",
    "|---|---|---|---|",
    ...sorted.map(line),
    "",
  ].join("\n");
}

async function main(): Promise<void> {
  const out = process.argv[2];
  if (!out) throw new Error("usage: apiRouteIndex.ts <output.md>");
  const { everyRouteHandlers } = await import("../testing/routeWalk.js");
  const routes = [...everyRouteHandlers(true, true)].map(([k, hs]) => classify(k, hs));
  writeFileSync(out, renderIndex(routes));
  process.exit(0);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
  });
}
