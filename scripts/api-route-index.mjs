#!/usr/bin/env node
/**
 * The API route index (INTEGRATION-API-PLAN D-API9, D-API18; API-3b).
 *
 *   node scripts/api-route-index.mjs           write docs/api/ROUTES.generated.md from the running app
 *   node scripts/api-route-index.mjs --check   fail when the committed file differs from a fresh run,
 *                                              or the role-gated list grew past ROLE_GATED_CEILING
 *
 * The index itself is built in TypeScript (`apps/api/src/scripts/apiRouteIndex.ts`), because it walks the
 * real Express app — the same walk the route-gate ledger trusts. This file only runs it and compares.
 *
 * ── THE ROLE-GATED LIST MAY ONLY SHRINK (D-API18) ────────────────────────────────────────────────
 * A route that asks for a ROLE refuses every narrowed API token, so each new one takes a little of the
 * product away from scoped partners. The ceiling below is the count on the day the index was born; the
 * check fails if the list grows past it, and asks for the ceiling to come DOWN when it shrinks, so the
 * gain is kept. Raising it is a deliberate, reviewed edit of this line — the LEGACY_TOOLS ratchet.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// 271 → 275 (ORC-K4b, 2026-12-03): the orchestrator's four settings routes are the admin's alone by ruling
// (Q-ORC7, `requireAdminOnly("ops.playbooks")`); a section gate would hand them to every fleet manager.
// 273 → 280 (LOAD-WIZARD-PLAN W7c, 2026-12-03): ONE driver route, `GET /api/me/loads/:id/stops/:stopId/read-check`,
// listed seven times because the index reaches every `/api/me` sub-router through each prefix (every driver load
// route already appears seven times). `requireRole("driver")` is right: an API token is never a driver.
// 280 → 287 (DRIVER-APP-ENTERPRISE-PLAN S8d, 2026-12-04): ONE driver route, `POST /api/me/loads/:id/late` ("Running
// late", DF-10), listed seven times for the same reason.
// 287 → 294 (S8b, 2026-12-04): ONE driver route, `GET /api/me/hos` (DF-12), listed seven times for the same reason.
// 294 → 301 (S8e, 2026-12-04): ONE driver route, `GET /api/me/home-time` (DF-18), listed seven times for the same reason.
// 301 → 308 (S8f, 2026-12-04): ONE driver route, `GET /api/me/idle` (DF-13), listed seven times for the same reason.
// 308 → 315 (S8h, 2026-12-04): ONE driver route, `POST /api/me/referrals` (DF-19), listed seven times for the same reason.
// 315 → 318 (ORC-W0, 2026-12-04, D-ORC57): `/api/briefings/`, `/api/briefings/:id` and `/api/operations/overview` —
// the retiring Operations screens became admin-only children of Automatic checks, so a scoped token no longer reaches
// them. No integration ever read them; ORC-W6 deletes the routes and this goes back down by three.
// 318 → 332 (S8a, 2026-12-04): TWO driver routes, `GET /api/me/breakdowns/units` and `POST /api/me/breakdowns` (DF-11), seven listings each for the same reason.
// 332 → 346 (S8g, 2026-12-04): TWO driver routes, `POST /api/me/documents/uploads` and `POST /api/me/documents` (DF-14), seven listings each for the same reason.
// 346 → 345 (ORC B1, 2026-12-04): `POST /api/ops/playbooks/:key/promote` is gone — the v1 evidence ladder, replaced
// by D-ORC50's switch on the existing settings route.
// 344 → 346 (D-ORC121, 2026-12-07): `POST /api/driver-consent/attest/plan` and `/attest` — the owner's statement, for the
// carrier, that its company drivers already agreed to work texts and calls (`requireAdminOnly("drivers.consent-attestation")`).
// An API token must never make that statement for the owner, so a section gate is the wrong door.
// 346 → 349 (RW-W2, 2026-12-07): `PATCH /api/maintenance/repair-work-orders/:id`, `POST …/:id/approve` and `…/:id/reject`
// behind `requireNamedPermission("maintenance.approve_work_orders")` (D-RW25). A named permission is a role's grant,
// and a token narrowed below its role is refused (D-API18), as for home time and the full SSN: approving a repair
// spend is a person's act, so a section gate is the wrong door.
// 349 → 351 (REPAIR-WORKER-PLAN RW-M2, 2026-12-07): `POST /api/broker-mail/list` and `/list/remove` — Settings › Mail
// reading's added mailboxes, behind the same `admin.settings.broker-mail` gate as that screen's four routes (Q-BM9:
// the admin's alone). Choosing which Outlook mailboxes 360 reads is never a scoped token's act.
// 351 → 354 (audit W#7, MAIN's rulings 2026-12-09): `POST /api/maintenance/repair-work-orders/:id/submit`, `…/cancel` and
// `…/note`, behind the same `requireNamedPermission("maintenance.approve_work_orders")` as approve and reject (RW-W2
// above): submitting asks for a spend's approval, cancelling closes it, and a note is the approver's record — a
// person's acts, never a scoped token's.
// 354 → 355 (REPAIR-WORKER-PLAN D-RW56, 2026-12-10): `POST /api/maintenance/repair-work-orders/can-wait/:breakdownId/approve`,
// behind the same `requireNamedPermission("maintenance.approve_work_orders")` as approve (RW-W2 above): approving the
// road worker's FleetPal issue sends it to FleetPal — a person's act (D-RW60), never a scoped token's.
const ROLE_GATED_CEILING = 355;

const ROOT = new URL("..", import.meta.url).pathname;
const TARGET = join(ROOT, "docs/api/ROUTES.generated.md");
const check = process.argv.includes("--check");

const fresh = join(mkdtempSync(join(tmpdir(), "api-route-index-")), "ROUTES.md");
execFileSync("pnpm", ["--silent", "--filter", "@silvicom/api", "exec", "tsx", "src/scripts/apiRouteIndex.ts", fresh], {
  cwd: ROOT,
  stdio: ["ignore", "ignore", "inherit"],
  env: { ...process.env, NODE_ENV: "test" },
});
const next = readFileSync(fresh, "utf8");

const roleGated = Number(/## Role-gated: full-access tokens only \((\d+)\)/.exec(next)?.[1] ?? NaN);
if (!Number.isFinite(roleGated)) {
  console.error("✗ api-route-index: the generated file has no role-gated count — the generator changed shape.");
  process.exit(1);
}
const problems = [];
if (roleGated > ROLE_GATED_CEILING) {
  problems.push(
    `the role-gated list grew to ${roleGated} (ceiling ${ROLE_GATED_CEILING}). A new route that asks for a role refuses every scoped API token — ` +
      `gate it with requireSection instead, or raise ROLE_GATED_CEILING in scripts/api-route-index.mjs with the reason in the PR.`,
  );
}
if (roleGated < ROLE_GATED_CEILING) {
  problems.push(`the role-gated list shrank to ${roleGated}: lower ROLE_GATED_CEILING in scripts/api-route-index.mjs to ${roleGated} to keep the gain.`);
}

if (!check) {
  mkdirSync(join(ROOT, "docs/api"), { recursive: true });
  writeFileSync(TARGET, next);
  console.log(`✓ wrote docs/api/ROUTES.generated.md (${roleGated} role-gated routes)`);
  for (const p of problems) console.log(`  note: ${p}`);
  process.exit(0);
}

const committed = existsSync(TARGET) ? readFileSync(TARGET, "utf8") : "";
if (committed !== next) problems.unshift("docs/api/ROUTES.generated.md is stale — run `pnpm gen:api-route-index` and commit it.");
if (problems.length) {
  console.error(`✗ api-route-index:\n${problems.map((p) => `  - ${p}`).join("\n")}`);
  process.exit(1);
}
console.log(`✓ api-route-index ok — docs/api/ROUTES.generated.md matches the app; ${roleGated} role-gated routes (ceiling ${ROLE_GATED_CEILING}).`);
