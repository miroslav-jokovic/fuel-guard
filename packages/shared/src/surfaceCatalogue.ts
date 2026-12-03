import {
  ADMIN,
  ALWAYS,
  STAFF,
  directory,
  linkSurfaces,
  manage,
  manageAny,
  section,
  type Surface,
} from "./surfaces.js";
import { FOLLOW_UP_DESK_SECTIONS } from "./followUpDesks.js";

/**
 * THE CATALOGUE — every screen this product has, and which permission each one needs
 * (`docs/plans/permissions/SURFACE-ENTITLEMENTS-PLAN.md` S1, D-SURF3).
 *
 * ── WHY THIS IS A SEPARATE FILE FROM `surfaces.ts`, AND WHERE THE SEAM IS ─────────────────────
 * Split out on 2026-09-18 (Q-HM8) when the combined file reached **500 of its 500 lines** — B4 had
 * fitted inside the budget by cutting its own comments back, which works exactly once and leaves
 * the next person to add a screen with no room and less context. The alternative on offer was a
 * waiver, and `lint:filesize` names that a deliberate, reviewable act for a reason.
 *
 * The seam is the one `hiringSteps.ts` / `hiringChecklist.ts` took at its own 450 warning, and it
 * is a real one rather than wherever the line count fell: **this file is the DATA** — which screens
 * exist, what each is called, where it lives, what it needs — and its neighbour is the TYPES and
 * the LOGIC that answers *may this caller see it*. The dependency runs one way, catalogue →
 * surfaces, so there is no cycle and the gate functions can be read without scrolling past 280
 * entries.
 *
 * ⚠ **A key is the primary key an override is stored against (S3/S4).** `maintenance.repair-spend`
 * below carries the measurement: renaming one silently resets every org's and every user's answer
 * about that screen. Nothing in this file is safe to rename for tidiness.
 *
 * ⚠ **`scripts/check-surfaces.mjs` PARSES this file** rather than importing it — for the reason
 * every gate in this repo does, that a gate needing the workspace built cannot run before the
 * build. Its `CATALOGUE` constant names this path, and its parser finds the `SURFACES` declaration
 * by matching that line and reads to the array's closing bracket. Moving either half without the
 * other breaks the gate loudly, which is the intended failure.
 *
 * ⚠ **And prose here must not quote that declaration verbatim.** This comment did, while the split
 * was being made, and the parser matched the COMMENT: it then read to the next `];`, which is the
 * end of `SURFACE_GROUPS` (then above; `surfaceGroups.ts` since 2026-11-19), and reported nine surfaces where there are fifty-seven. The gate
 * caught it immediately — *"parser or literal shape changed"* — but a paraphrase costs nothing and
 * the next person to document this file should know why it reads the way it does.
 */

/**
 * Array order IS item order within a group. Every `path` is a real route — `lint:surfaces` checks
 * each one against the committed route snapshot, which is generated from the live router.
 */
export const SURFACES: readonly Surface[] = [
  // ── top (ungrouped) ───────────────────────────────────────────────────────────────────────────
  { key: "dashboard", label: "Dashboard", path: "/", group: "top", gate: ALWAYS },
  /**
   * Ask AI: admin-only by default, turned on per role or per person by an admin (Q-SET15, 2026-09-30),
   * and a STAFF screen since F21 R5 (owner's Q-AI2 ruling 2026-11-10: "AI will be related to their
   * features"). WHAT a person may ask is decided per tool by the section matrix (`assistantContract.ts`,
   * D-AI1), not by this gate; someone it is on for with no tool their access allows is refused by
   * `POST /api/ai/ask` (`ai_no_tools`) and not shown the Ask AI pill. The endpoint asks
   * `requireSurface("ask-ai")` too, so a denial reaches it, not just the link. Its door is the top
   * bar's pill, not a sidebar entry (`door`, F21 D-AI10, owner 2026-11-30).
   */
  { key: "ask-ai", label: "Ask 360", path: "/ask", group: "top", gate: STAFF, startsOnFor: [], door: "topbar" },
  // Office chat is everyone's, not a section's data, so STAFF (OFFICE-CHAT-PLAN D-CHAT9; D-CHAT1 for the module).
  { key: "chat", label: "Chat", path: "/chat", group: "top", gate: STAFF, module: "messages", badge: "chatUnread" },
  // Unit notes are office-wide like chat, so STAFF (UNIT-NOTES-PLAN D-UN4).
  { key: "notes", label: "Notes", path: "/notes", group: "top", gate: STAFF },
  // The Operations page (ORC-R2, D-ORC28; "Automation", as the Dashboard has an Operations tab) and its briefings (ORC-R1,
  // each reader's OWN emails, whose alerts this screen routes): STAFF + startsOnFor, as Q-ORC7 names three roles no section
  // holds — admin always, fleet and safety managers from the start, any other role when the carrier turns it on.
  { key: "ops.overview", label: "Automation", path: "/operations", group: "top", gate: STAFF, startsOnFor: ["fleet_manager", "safety_manager"] },
  { key: "ops.briefings", label: "Briefings", path: "/operations/briefings", group: "top", gate: STAFF, startsOnFor: ["fleet_manager", "safety_manager"] },
  { key: "ops.review", label: "Review decisions", path: "/operations/review", group: "top", gate: manageAny(FOLLOW_UP_DESK_SECTIONS) }, // D-ORC31; per check: API

  // ── fuel ──────────────────────────────────────────────────────────────────────────────────────
  /**
   * FUEL-C2: `fuel.transactions` (`/transactions`) and `fuel.rejections` (`/rejections`) were here
   * until 2026-09-02 and are now TABS of the Fuel Log, so they are no longer separately grantable —
   * a screen an org cannot navigate to is not a permission an admin should be offered.
   *
   * Rows an org already wrote against the two retired keys stay in `org_role_surface_access` and
   * are inert — 0296's own note: a key the catalogue does not have matches no screen, and grants
   * and denies nothing.
   *
   * ⚠ `section("fuel")`, since 2026-09-03 (owner ruling, D-SURF10): a page that sits in a section's
   * group follows that section. This was `always` — the one fuel page every office role could open
   * whatever the matrix said — which is why an org that took `fuel` away from a role still saw
   * "Fuel Log" in that role's sidebar, and why the page had to gate its own absorbed tabs on
   * `canView("fuel")`. It still does, and that check is now redundant rather than load-bearing. This
   * is a NARROWING for `recruiter` and `technician`, whose shipped `fuel` is `none`; both snapshots
   * record it.
   */
  { key: "fuel.log", label: "Fuel log", path: "/fuel-log", group: "fuel", gate: section("fuel") },
  // EFS card inventory + control. Read-only until the write entitlement is confirmed; the page
  // itself explains that, so the catalogue entry does not need to know.
  { key: "fuel.cards", label: "Fuel cards", path: "/fuel-cards", group: "fuel", gate: section("fuel") },
  // `fuel.import` (`/import`) was here until FUEL-C4 (2026-09-03). Its three capabilities are drawers
  // now — the EFS backfill on Fuel Log, prices and locations on Truck Stops, Repair on Settings →
  // Data & sync — so there is no screen left to grant, and each drawer carries the `manage` check
  // this entry used to carry at the route. Rows written against the retired key are inert (0296).
  // D-FX8 named it Fuel Spend; FS2 (§5, D-FSV7) renamed it Fuel Costs, one report with no tabs. The key
  // and the path stay, so every grant and every link written against them still resolves.
  // VIEW since Q-AI12 (owner 2026-11-11; F21 PLAN.md §5): `manage` was inherited from tabs that held
  // writes, while the report routes have been `view` since PR #446. Narrow a role in the matrix, never here.
  { key: "fuel.spend", label: "Fuel costs", path: "/fuel-spend", group: "fuel", gate: section("fuel") },
  // FS3, D-FSV8: the saved invoice checks, out of the spend page. A READ surface, like Findings and
  // IFTA — a controller confirming last month's bill was checked needs no permission to upload one; the
  // "Check an invoice" button carries the `manage` check, as the API's POST routes do.
  { key: "fuel.invoices", label: "Pilot invoices", path: "/fuel-invoices", group: "fuel", gate: section("fuel") },
  // The ledger is a READ surface for anyone who can see fuel — a controller checking what was
  // recovered does not need the permission to upload a statement. Moving a finding is gated at the
  // route, not here.
  /**
   * The Findings inbox (C7b). ⚠ THE KEY STAYS `fuel.exceptions` AND THAT IS NOT AN OVERSIGHT.
   *
   * A surface key is an IDENTITY and it is persisted: `user_surface_access` and
   * `org_role_surface_access` store it, and production holds a real per-user grant on this one.
   * Renaming it to `fuel.findings` would not migrate that grant, it would orphan it — somebody's
   * explicit access would silently stop applying, which is the quietest possible permissions bug.
   * The label and the path are what a reader sees; the key is what the database remembers.
   *
   * The gate stays `section("fuel")` because Q-FUI1 ruled the inbox LIVES in Fuel. The safety half is
   * added per ROW by the API rather than by widening this gate: every role that holds `safety` also
   * holds `fuel: "view"`, so nobody is hidden from a queue they can work, and a caller without
   * `safety` simply has no theft cases in their list rather than being refused the page.
   */
  // F02-F04 chunk 8c4 (Q-F12 (b), 2026-10-08): "Fuel problems" at `/fuel-problems`. The queue holds card
  // fraud and short fills as well as money findings, and "Findings" named only the last. Fuel alerts keeps
  // `/anomalies` for safety work; `/findings` redirects here. The key stays, for the reason above.
  { key: "fuel.exceptions", label: "Fuel problems", path: "/fuel-problems", group: "fuel", gate: section("fuel") },
  // D-SB5: these two read fuel (card fills that look wrong; fuel burnt standing still), so they sit in
  // Fuel. Keys and gates are unchanged — where an item SITS is navigation, where it is GATED is not.
  { key: "safety.alerts", label: "Fuel alerts", path: "/anomalies", group: "fuel", gate: section("safety") },
  { key: "safety.idling", label: "Idling", path: "/idling", group: "fuel", gate: section("safety") },
  { key: "fuel.ifta", label: "IFTA", path: "/ifta", group: "fuel", gate: section("fuel") },

  // ── dispatch ──────────────────────────────────────────────────────────────────────────────────
  /**
   * ⚠ THE LIVE MAP IS NOT IN THIS CATALOGUE ANY MORE (D-DR24, 2026-09-16). It was the first entry in
   * this group — `/live-map`, the screen a dispatcher started their shift on. The owner ruled the two
   * live maps into one and kept the Dashboard's Dispatch tab, so the page, the route and this
   * sidebar entry went together: a nav link to a deleted route is the exact defect `lint:surfaces`
   * exists to catch, and leaving the entry pointed at `/?tab=dispatch` would have put a tab of the
   * dashboard in the sidebar as if it were a page of its own.
   *
   * The widget catalogue still carries `dispatch.live-map` — same key, different catalogue, and that
   * is not a leftover: the key names the SURFACE ENTITLEMENT, which is what the dashboard widget
   * gates on. Its gate and module live in `dashboardWidgets.ts` and say exactly what this entry said.
   */
  { key: "dispatch.loads", label: "Loads", path: "/loads", group: "dispatch", gate: section("dispatch"), module: "dispatch" },
  // Phase 7 (D-PM4): the dispatch inbox — participation-scoped, module-gated, badge = unread.
  // Q-PR2 (2026-10-06): Tier C, hidden until it has a named first user; an admin grant turns it back on.
  { key: "dispatch.messages", label: "Driver messages", path: "/messages", group: "dispatch", gate: section("dispatch"), module: "messages", badge: "messagesUnread", startsOnFor: [] },
  { key: "dispatch.assignments", label: "Dispatch board", path: "/assignments", group: "dispatch", gate: section("dispatch"), module: "dispatch" },
  { key: "dispatch.fuel-planning", label: "Fuel planning", path: "/fuel-planning", group: "dispatch", gate: manage("dispatch") },
  { key: "dispatch.truck-stops", label: "Truck stops", path: "/truck-stops", group: "dispatch", gate: section("dispatch") },
  // D-LRC11: STAFF + startsOnFor, since dispatch and billing share it and no section holds both; `lumperSurface.test.ts` ties the roles to the matrix.
  { key: "dispatch.lumper-cases", label: "Lumper fees", path: "/lumper-fees", group: "dispatch", gate: STAFF, module: "dispatch", startsOnFor: ["fleet_manager", "dispatcher", "accountant"] },
  { key: "dispatch.broker-mail", label: "Broker mail", path: "/broker-mail", group: "dispatch", gate: section("dispatch"), module: "dispatch", startsOnFor: [] }, // off until the measure week is ruled on (BROKER-MAIL-READER-PLAN P2)
  // D-WD13: the desk's page fixed to Route — one record, whoever handles it first closes it for both.
  { key: "dispatch.route-follow-ups", label: "Route follow-ups", path: "/loads/follow-ups", group: "dispatch", gate: section("dispatch"), module: "dispatch" },

  // ── safety ────────────────────────────────────────────────────────────────────────────────────
  // D-ORC41 (ORC-C4): the follow-up desk's safety screen — safety and compliance cases, and for the on-call roles the urgent cases of every desk (followUpDesks.ts).
  { key: "safety.follow-ups", label: "Safety follow-ups", path: "/safety/follow-ups", group: "safety", gate: section("safety") },
  { key: "safety.driver-performance", label: "Driver performance", path: "/driver-performance", group: "safety", gate: section("safety") },
  // The DOT drug & alcohol program as Med-Stop holds it (MEDSTOP-PLAN §6 F-1/F-2, 2026-10-13): who is
  // outside the random pool, how far the year's rate has to go. `safety` reads it; who is selected
  // and untested is held inside the page to the roles that read testing records.
  { key: "safety.drug-alcohol", label: "Drug & alcohol", path: "/drug-alcohol", group: "safety", gate: section("safety") },
  // Our FMCSA roadside inspections, newest first (INSPECTION-CHALLENGE-PLAN §6, the Inspections inbox's
  // first slice; FLEET-MANAGER-HOME-PLAN Q-FM7 (a), 2026-10-13) — and the list the Operations tab's
  // Roadside card opens. `safety` per D-IC12; cases and filings join this page in IC4.
  { key: "safety.roadside-inspections", label: "Roadside inspections", path: "/roadside-inspections", group: "safety", gate: section("safety") },
  // Drivers' safety films + quizzes (SAFETY-VIDEOS §8, D-TR3): `safety`, behind the off-by-default `training` module.
  { key: "safety.training", label: "Training", path: "/training", group: "safety", gate: section("safety"), module: "training" },
  // `safety.driver-qualification` (/compliance) folded into Drivers on 2026-11-06 (DQ-INTO-DRIVERS-PLAN
  // DD4); its path is a redirect now, and a stored override naming the key grants and denies nothing (0296).
  { key: "safety.carrier-records", label: "Carrier records", path: "/settings/carrier-records", group: "admin", gate: section("roster"), reachedFrom: "admin.settings", startsOnFor: ["fleet_manager", "safety_manager"] }, // D-DQ20: why roster, why a card, why not Q-SET2 — CarrierRecordsSettingsPage.vue
  /**
   * TWO hazmat entries (D-H15, owner decision 2026-08-30) — the hub they used to share is gone.
   * H-C4 cut five items to one because four duplicated Loads, Trailers and Compliance; that retires
   * the DUPLICATES, not the surfaces. These two duplicate nothing: the calculator is a tool with no
   * other home, and the review queue is a §172 work queue for a tighter role set than dispatch (D6).
   *
   * `section("hazmat")` AND the module, since 2026-09-03 — Q-SURF2 answered (a), under the same
   * ruling as Fuel Log (D-SURF10). Until then these were `staff`: the `hazmat` section gated RLS and
   * gated the review COUNT in `AppShell.vue`, but not the entries themselves — so a role with
   * `hazmat: "none"` saw "Hazmat review" permanently badge-less and could open the queue, and the
   * HazmatGuard column on the permissions page moved nothing a person could see. This is a NARROWING
   * for `recruiter`, `accountant` and `technician`, whose shipped `hazmat` is `none`; the review
   * queue's own write stays with HAZMAT_REVIEW_ROLES (D6), which a section grant never widens.
   */
  // Q-PR2 (2026-10-06): Tier C, hidden until it has a named first user; an admin grant turns it back on.
  { key: "safety.placard-calculator", label: "Placard calculator", path: "/hazmat/calculator", group: "safety", gate: section("hazmat"), module: "hazmatguard", startsOnFor: [] },
  { key: "safety.hazmat-review", label: "Hazmat review", path: "/hazmat/review", group: "safety", gate: section("hazmat"), module: "hazmatguard", badge: "hazmatReview", startsOnFor: [] },

  // ── recruitment ───────────────────────────────────────────────────────────────────────────────
  // The hiring half of §391, and its OWN section — not a corner of Fleet. Gating it on `fleet` (how
  // it first shipped) let a dispatcher read every driver's former employers; §391.53(a)(1) puts that
  // file with the people making the hiring decision.
  // ⚠ ONE recruitment entry since B4 (D-HUI8), where there were three: screening readiness and the
  // inquiry queue are children of this one now, in the NON-NAV block below. Keys unchanged.
  { key: "recruitment.applicants", label: "Applicants", path: "/recruitment", group: "recruitment", gate: section("recruitment") },

  // ── ads ───────────────────────────────────────────────────────────────────────────────────────
  // ONE entry, as Recruitment is one (D-HUI8 holds here too; Q-APX18 (a)). Campaigns, Creative studio and Automation
  // are its tabs, in the NON-NAV block below. The gate is the section every ads door answers to (`BRIEF_SECTION`,
  // routes/guard.ts): what is admin-only (spend, launch, ad accounts) the API refuses and the page hides.
  { key: "ads.overview", label: "Overview", path: "/ads", group: "ads", gate: section("recruitment") },

  // ── fleet ─────────────────────────────────────────────────────────────────────────────────────
  // ⚠ ONE group, TWO sections since the D-ROS12 split, deliberately. "Fleet" is where an operator
  // looks for both the people and the trucks, so the grouping stays; each item asks the question it
  // actually means. A recruiter has `equipment: none` and sees this group containing Drivers alone.
  { key: "fleet.vehicles", label: "Vehicles", path: "/vehicles", group: "fleet", gate: section("equipment") },
  { key: "fleet.trailers", label: "Trailers", path: "/trailers", group: "fleet", gate: section("equipment") },
  { key: "fleet.drivers", label: "Drivers", path: "/drivers", group: "fleet", gate: section("roster") },
  // A reading taken off a truck, corrected against a truck's history — equipment, not roster. THAT was
  // the question this item asked until 2026-10-03, and it was the wrong one to GATE on: the page does not
  // read the truck, it reads the FUEL LEDGER — every fill whose driver-entered odometer disagrees with
  // Samsara, with the driver's name beside it (`useOdometerMismatches` pages `fuel_transactions`). The
  // gate answered "may you see trucks" for a screen whose rows are fuel fills, so a technician (equipment
  // view, fuel none) could open a fuel-fraud audit of drivers. It asks the fuel section now, the one the
  // rows belong to. Database audit 2026-10-03 finding 1; owner's ruling the same day, taken because the
  // database now refuses fuel rows to a role without the section (0416) and this page would otherwise
  // have turned from "readable by the wrong role" into "empty, which reads as no mismatches".
  // The group stays `fleet`: where an item SITS is a navigation question, where it is GATED is a
  // permission one, and only the second moved. Stored answers are untouched — production holds two
  // `false` ones (an org's dispatcher, one person) and a `false` narrows under any gate.
  { key: "fleet.odometer", label: "Odometer mismatches", path: "/odometer", group: "fleet", gate: section("fuel") },

  // ── finance ───────────────────────────────────────────────────────────────────────────────────
  // The money sections (P5, D-SEP7): visible only to the roles the matrix names — the accountant,
  // the admin, the auditor. Ops roles see nothing here, by ruling.
  // G7 removed Money in & out, the per-unit cost schedule (D-FLEET8) and the Books check page (the
  // close still runs). Tolls gates on accounting, not on equipment like the tags (TL4a, D-TL11).
  { key: "finance.fleet-report", label: "Fleet report", path: "/fleet-report", group: "finance", gate: section("accounting") },
  // "Revenue & margin" until R7 of the fleet report's UI plan (2026-09-04): its dispatcher table
  // moved onto the fleet report and its per-truck margin was retired (D-FLEET1). What is left is
  // the invoice lookup, so the page is named for the one thing it does.
  { key: "finance.billing", label: "Customer invoices", path: "/billing", group: "finance", gate: section("billing") },
  { key: "finance.tolls", label: "Tolls", path: "/tolls", group: "finance", gate: section("accounting") },

  // ── maintenance ───────────────────────────────────────────────────────────────────────────────
  /**
   * ⚠ THE KEY SAYS `repair-spend` AND THE SCREEN IS NOW THE SHOP'S HOME (INVENTORY-PLAN.md I4).
   *
   * `/shop` was the repair-spend ledger and is the section home from I4 on; the ledger moved down to
   * `/shop/repair-spend`. The obvious tidy — renaming the key to `maintenance.shop` — is exactly what
   * must not happen, and not on style grounds: **the key IS the primary key an override is stored
   * against** (S3/S4), so renaming it silently resets every org's and every user's answer about this
   * screen to the shipped default. Measured in production 2026-09-09, before the relabel: one live
   * `user_surface_access` row denies `maintenance.repair-spend` to one member. A rename would have
   * granted them the screen back with nothing in the product recording that it had happened.
   *
   * The consequence of KEEPING it is real too and is smaller: that member is now denied the shop
   * home rather than one report. The ledger below carries `parent: "maintenance.repair-spend"`, so
   * the half of their denial that already existed keeps meaning what it meant.
   */
  /**
   * ── FIVE ROWS NAMED FOR JOBS SINCE 2026-10-28 (D-MX1, Q-MX7), SIX NAMED FOR TABLES BEFORE ──────
   * I4 fixed Shop, Parts, Assets, Units, Annual inspections, Inspectors; the owner's 2026-10-27 review
   * found "a bunch of pages without any purpose" (MAINTENANCE-SECTION-REDESIGN-PROPOSAL.md §1), and the
   * 2026-10-28 one asked for a page of what each truck carries (§7a.4). Now: Shop (today's work),
   * Trucks & trailers, Equipment (on trucks, inventory), Annual inspections, Shop parts (FleetPal's,
   * F12) — last, because it is a different inventory (§7a.5). The inspector register is a Settings card
   * (`reachedFrom`, SP1) in `group: "admin"` because `permissions/rows.ts` groups a directory's cards by
   * group, with `startsOnFor: []` (Q-SET2); `/shop/inspectors` redirects. Every KEY is unchanged.
   */
  { key: "maintenance.repair-spend", label: "Shop", path: "/shop", group: "maintenance", gate: section("maintenance") },
  { key: "maintenance.units", label: "Trucks & trailers", path: "/shop/units", group: "maintenance", gate: section("maintenance") },
  { key: "maintenance.assets", label: "Equipment", path: "/shop/assets", group: "maintenance", gate: section("maintenance") },
  { key: "maintenance.inspections", label: "Annual inspections", path: "/shop/inspections", group: "maintenance", gate: section("maintenance") },
  // The warning desk (WARNING-DESK-PLAN D-WD1); who works it is this screen on Permissions (Q-WD1), no new role.
  // Above Shop parts, which stays last as FleetPal's different inventory (Q-MX7).
  { key: "maintenance.follow-ups", label: "Follow-ups", path: "/shop/follow-ups", group: "maintenance", gate: section("maintenance") },
  { key: "maintenance.parts", label: "Shop parts", path: "/shop/inventory", group: "maintenance", gate: section("maintenance") },
  { key: "maintenance.inspectors", label: "Who can inspect", path: "/settings/inspectors", group: "admin", gate: section("maintenance"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "maintenance.devices", label: "Printers & scanners", path: "/settings/devices", group: "admin", gate: section("maintenance"), reachedFrom: "admin.settings", startsOnFor: [] },

  // ── admin ─────────────────────────────────────────────────────────────────────────────────────
  // Settings = org config (its route asks `view` since Q-SURF5, so the auditor's audit-log card is
  // reachable); Users = admin only. Department roles get neither.
  { key: "admin.settings", label: "Settings", path: "/settings", group: "admin", gate: directory() },
  { key: "admin.users", label: "Users", path: "/settings/users", group: "admin", gate: ADMIN },

  // ── NON-NAV surfaces: never in the sidebar, never separately grantable (D-SURF8) ──────────────
  // A `parent` means "this screen is reached from another one and shares its grant". They exist so
  // the router guard can resolve `/loads/:id` to a permission, which is what makes "deny Loads" also
  // deny the load a bookmark points at. They carry their OWN gate, because a child is not always the
  // parent's level, and inheriting the gate rather than stating it would quietly widen it. (The
  // Settings screens were children too, until SP1 made each its own grant — see `reachedFrom` below.)
  { key: "dispatch.loads.detail", label: "Load", path: "/loads/:id", group: "dispatch", gate: section("dispatch"), module: "dispatch", parent: "dispatch.loads" },
  { key: "fleet.drivers.detail", label: "Driver", path: "/drivers/:id", group: "fleet", gate: section("roster"), parent: "fleet.drivers" },
  { key: "fleet.drivers.paper-intake", label: "Upload scanned files", path: "/drivers/paper-intake", group: "fleet", gate: manage("roster"), parent: "fleet.drivers" }, // DRIVER-PAPER-INTAKE-PLAN PI4
  { key: "fleet.vehicles.detail", label: "Vehicle", path: "/vehicles/:id", group: "fleet", gate: section("equipment"), parent: "fleet.vehicles" },
  { key: "fleet.trailers.detail", label: "Trailer", path: "/trailers/:id", group: "fleet", gate: section("equipment"), parent: "fleet.trailers" },
  { key: "fuel.cards.detail", label: "Fuel Card", path: "/fuel-cards/:id", group: "fuel", gate: section("fuel"), parent: "fuel.cards" },
  { key: "fuel.invoices.detail", label: "Invoice check", path: "/fuel-invoices/:id", group: "fuel", gate: section("fuel"), parent: "fuel.invoices" },
  { key: "fuel.ifta.jurisdiction", label: "IFTA jurisdiction", path: "/ifta/:jurisdiction", group: "fuel", gate: section("fuel"), parent: "fuel.ifta" },
  // FS2, Q-FSV12: the spend page's Buy discipline tab, its own screen now that the report has no tabs.
  // Reached from Fuel Costs and sharing its gate (Q-AI12: it holds no write, only four read RPCs).
  { key: "fuel.spend.buy-discipline", label: "Buy discipline", path: "/fuel-buy-discipline", group: "fuel", gate: section("fuel"), parent: "fuel.spend" },
  { key: "recruitment.applicants.detail", label: "Applicant", path: "/recruitment/:id", group: "recruitment", gate: section("recruitment"), parent: "recruitment.applicants" },
  /**
   * The board's two other tabs (D-HUI8, B4). Non-nav, parented on the board, keys unchanged.
   *
   * U1/D-UI1 gave both a nav entry in 2026-08-20's P0b incident (reachable only from two buttons). This
   * does NOT reintroduce it: the tab strip is on all three pages and every URL still resolves.
   * ⚠ A `parent` makes them answer to the board's key (D-SURF8), so a separate denial of either
   * would become a denial of the board. Measured on production first, 2026-09-18: both override
   * tables hold ZERO rows for any `recruitment.*` key, so nothing stored is reinterpreted.
   */
  { key: "recruitment.screening", label: "Screening readiness", path: "/recruitment/screening", group: "recruitment", gate: section("recruitment"), parent: "recruitment.applicants" },
  { key: "recruitment.inquiries", label: "Safety-history inquiries", path: "/recruitment/inquiries", group: "recruitment", gate: section("recruitment"), parent: "recruitment.applicants" },
  { key: "recruitment.templates", label: "Templates", path: "/recruitment/templates", group: "recruitment", gate: section("recruitment"), parent: "recruitment.applicants" },
  { key: "recruitment.leads", label: "Leads", path: "/recruitment/leads", group: "recruitment", gate: section("recruitment"), parent: "recruitment.applicants" },
  { key: "recruitment.openings", label: "Openings", path: "/recruitment/openings", group: "recruitment", gate: section("recruitment"), parent: "recruitment.applicants" },
  // The Ads workspace's tabs (Q-APX18 (a)). `ads.campaigns` replaces `recruitment.campaigns`, a child and so never
  // answerable (D-SURF8): production held no override on it, measured 2026-11-18. The old address redirects.
  { key: "ads.campaigns", label: "Campaigns", path: "/ads/campaigns", group: "ads", gate: section("recruitment"), parent: "ads.overview" },
  { key: "ads.studio", label: "Creative studio", path: "/ads/studio", group: "ads", gate: section("recruitment"), parent: "ads.overview" },
  { key: "ads.automation", label: "Automation", path: "/ads/automation", group: "ads", gate: section("recruitment"), parent: "ads.overview" },
  // One roadside inspection, the row the list opens (INSPECTION-CHALLENGE-PLAN §6's Inspection page).
  { key: "safety.roadside-inspections.detail", label: "Roadside inspection", path: "/roadside-inspections/:id", group: "safety", gate: section("safety"), parent: "safety.roadside-inspections" },
  { key: "maintenance.inspections.detail", label: "Annual inspection", path: "/shop/inspections/:id", group: "maintenance", gate: section("maintenance"), parent: "maintenance.inspections" },
  { key: "maintenance.inspections.annual-dates", label: "Dates FleetPal disagrees on", path: "/shop/annual-dates", group: "maintenance", gate: section("maintenance"), parent: "maintenance.inspections" },
  { key: "maintenance.parts.detail", label: "Part", path: "/shop/inventory/:id", group: "maintenance", gate: section("maintenance"), parent: "maintenance.parts" },
  { key: "maintenance.assets.detail", label: "Equipment", path: "/shop/assets/:id", group: "maintenance", gate: section("maintenance"), parent: "maintenance.assets" },
  { key: "maintenance.units.detail", label: "Truck or trailer", path: "/shop/units/:kind/:id", group: "maintenance", gate: section("maintenance"), parent: "maintenance.units" },
  /**
   * The shelf count (I5 PR 2b). `parent: "maintenance.parts"` rather than a key of its own, and the
   * choice is a permission argument: a count is a walk of the STOCK, so an org that has taken Parts
   * away from a role has taken the thing a count is about — and D-INV19 makes the same session shape
   * serve I9's unit check, which will point at Units for the same reason.
   */
  { key: "maintenance.parts.count", label: "Count", path: "/shop/count/:sessionId", group: "maintenance", gate: section("maintenance"), parent: "maintenance.parts" },
  /**
   * The scan surface (I6). Non-nav, and its parent is the SHOP HOME rather than Parts.
   *
   * The count above parents to Parts because a count is a walk of the stock, and an org that has
   * taken Parts away from a role has taken away the thing a count is about. A scan is not that: one
   * pull of a trigger resolves a stock line, an asset or a supplier barcode without the person
   * holding the scanner knowing or needing to know which (D-INV7), so parenting it to either half
   * would deny it for the wrong reason — a role allowed Assets but not Parts would lose the ability
   * to scan an ASSET tag. The shop home is the honest parent: it is the door this screen is behind,
   * and a role denied the shop entirely is denied its scanner too.
   *
   * ⚠ That parent is `maintenance.repair-spend`, whose key is a historical spelling of the shop home
   * and which carries a live production denial (see the note on the nav row above). Inheriting it is
   * deliberate: the member who cannot open the shop cannot open its scanner, which is the same
   * answer they already have about every other screen in the section.
   */
  { key: "maintenance.scan", label: "Scan", path: "/shop/scan", group: "maintenance", gate: section("maintenance"), parent: "maintenance.repair-spend" },
  /**
   * The label screen (I10). Non-nav, and it parents to the shop home for the SAME argument the scan
   * above makes: one sheet can carry shelf labels and asset labels together, so parenting it to
   * either half would deny it for the wrong reason — a role allowed Assets but not Parts would lose
   * the ability to print an asset's tag. The maintenance group is fixed at six rows by I4's ruling
   * and this is not one of them; it is reached from Parts and from Assets.
   */
  { key: "maintenance.labels", label: "Labels", path: "/shop/labels", group: "maintenance", gate: section("maintenance"), parent: "maintenance.repair-spend" },
  /**
   * The repair-spend ledger, which used to BE `/shop` (I4).
   *
   * It is a child rather than a nav entry of its own for two reasons that point the same way. The
   * maintenance group is fixed at six entries by I4's ruling and this is not one of them — it is one
   * `StatCard` on the home and the page behind that card. And it must answer to
   * `maintenance.repair-spend`, because that key already carries a production denial about THIS
   * page: given a key of its own the denial would stop reaching the ledger the day the home took
   * the key over. D-SURF8's inheritance is what keeps that answer where it was pointed.
   */
  /**
   * FleetPal's work orders/defects (Q-FM6 (a)), roadside repairs due (IC11 B2b) and repair cost (F9d; never Finance, D-FP3):
   * children of the shop home — I4 fixes six rows; a member denied the shop is denied what it lists. */
  { key: "maintenance.work-orders", label: "Open work orders", path: "/shop/work-orders", group: "maintenance", gate: section("maintenance"), parent: "maintenance.repair-spend" },
  { key: "maintenance.defects", label: "Open defects", path: "/shop/defects", group: "maintenance", gate: section("maintenance"), parent: "maintenance.repair-spend" },
  { key: "maintenance.roadside-repairs", label: "Roadside repairs due", path: "/shop/roadside-repairs", group: "maintenance", gate: section("maintenance"), parent: "maintenance.repair-spend" },
  { key: "maintenance.repair-spend.ledger", label: "Repair bills", path: "/shop/repair-spend", group: "maintenance", gate: section("maintenance"), parent: "maintenance.repair-spend" },
  { key: "maintenance.repair-spend.cost", label: "Repair cost", path: "/shop/repair-cost", group: "maintenance", gate: section("maintenance"), parent: "maintenance.repair-spend" },

  // ── non-nav screens that already state a section, transcribed (no behaviour change) ───────────
  // `dispatch.loads.new` (`/loads/new`) left in LR6 (LOADS-MIRROR-PLAN.md, Q-LMR7): loads come from
  // McLeod only, so there is no create screen to grant. No stored access row named it (checked in
  // production 2026-09-24), and an unknown stored key grants and denies nothing anyway (0296).

  /**
   * ── THE SETTINGS DIRECTORY'S SCREENS (SETTINGS-PERMISSIONS-PLAN.md SP1) ────────────────────────
   * Each is `reachedFrom: "admin.settings"` — out of the sidebar, a card on `/settings`, and its OWN
   * grant. Until SP1 they were `parent: "admin.settings"` (D-SURF8), so "Settings" was one switch, and
   * ten of them were not in this file at all: they were decided by `requiresAdmin` on the route, a
   * `session.admin` on the card, and waived by `lint:surfaces` as "a role test, no section to read".
   * The owner ruled on 2026-09-30 that every one of them becomes a permission (Q-SET1..3 (a)):
   *
   *  · Q-SET1 — Users, Permissions, Card control and EFS integration stay `ADMIN` and are never
   *    offered: the first two are how access is given (D-PERM7's escalation), the last two write to
   *    real fuel cards and hold the EFS certificate. `ADMIN_ONLY_SURFACES` below is derived from the
   *    gate, so the list the ruling names and the list the product enforces are one list.
   *  · Q-SET2, REVISED by the owner the same day: *"make all admin only by default, hide Settings
   *    too"*. Every grantable screen here carries `startsOnFor: []`, so the section gate alone (which
   *    gives `settings: manage` to a fleet manager, `recruitment` to a recruiter) hands it to nobody
   *    until the admin turns it on. SP1 had first kept what each role could open before it (the
   *    ruling as written: "nobody gains or loses"); the revision took Recruiting, Driver App, Data &
   *    sync, the four reports and the auditor's Audit log away from the roles that had them. The
   *    Settings entry itself is a `directory()` gate, shown when any of these is.
   *  · Q-SET3 — the Audit log is `settings: view` plus its own screen, no longer a role test.
   *
   * Planned fueling asks `dispatch` manage rather than `settings`, because that is what the table's
   * own RLS already says (`route_fuel_settings_write`) — the route said admin and the database said
   * dispatch, and SP2 moves its write behind an endpoint on the same section.
   *
   * ⚠ The five keys that existed before SP1 keep their spelling. None could hold a stored answer —
   * a child was never answerable (`answerableSurfaceKey`) — but a key is an identity, and nothing is
   * gained by renaming one.
   */
  { key: "admin.settings.org", label: "Organization", path: "/settings/org", group: "admin", gate: manage("settings"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.settings.notifications", label: "Notifications", path: "/settings/notifications", group: "admin", gate: manage("settings"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.settings.permissions", label: "Permissions", path: "/settings/permissions", group: "admin", gate: ADMIN, reachedFrom: "admin.settings" },
  // `roster` and not `settings`: this console decides what DRIVERS see, and its api gates on the
  // `roster` section. The card, the route and the endpoint ask one question — before R0 all three
  // asked the same global boolean and agreed by accident rather than by design.
  { key: "admin.settings.driver-app", label: "Driver App", path: "/settings/driver-app", group: "admin", gate: manage("roster"), reachedFrom: "admin.settings", startsOnFor: [] },
  /**
   * The carrier's Representatives and road-test examiners (Q-AW42, R1). A card on the Settings page and
   * NOT a sidebar entry, by the owner's ruling of 2026-09-28 (R1 first shipped it in the Admin group).
   * Its gate stays `recruitment` — the section its api asks — so a recruiter who has the URL can use it.
   * A recruiter and a safety manager hold `settings: none`, so they have no link to it — intended: the
   * owner ruled the admin keeps this register (APPLICATION-FLOW-V2-PLAN.md §12, 2026-09-28).
   */
  { key: "admin.recruiting", label: "Recruiting", path: "/settings/recruiting", group: "admin", gate: section("recruitment"), reachedFrom: "admin.settings", startsOnFor: [] },
  /**
   * The Ads workspace's Settings tab (Q-APX18 (a)) — and STILL this key, its own grant and its card on Settings. Only
   * the address moved (`/settings/recruiting/ads` redirects). Measured on production 2026-11-18: the real fleet turned
   * this screen ON for recruiters on 2026-11-05 (`org_role_surface_access`), so a new key or a `parent` would have
   * silently taken it from them. The tab strip shows the tab only to someone this surface allows.
   */
  { key: "admin.recruiting.ads", label: "Ads control", path: "/ads/settings", group: "admin", gate: section("recruitment"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.settings.data", label: "Data & sync", path: "/settings/data", group: "admin", gate: manage("settings"), reachedFrom: "admin.settings", startsOnFor: [] },
  // Whose McLeod fleet is whose (DISPATCH-BOARD-PLAN DB2, 2026-10-10). `settings: view` to read and
  // the API's `settings: manage` to edit — Q-DB3's "admin + fleet manager" IS that section, so the gate
  // is read from the matrix rather than written as a role list.
  { key: "admin.settings.mcleod-fleets", label: "McLeod fleets", path: "/settings/mcleod-fleets", group: "admin", gate: section("settings"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.settings.efs", label: "EFS integration", path: "/settings/efs-soap", group: "admin", gate: ADMIN, reachedFrom: "admin.settings" },
  // The FleetPal connection (2026-10-04). Admin-only for `fleetpal.connection`'s reason in
  // namedGrants.ts: the key it stores speaks for the carrier to the shop system.
  { key: "admin.settings.fleetpal", label: "FleetPal integration", path: "/settings/fleetpal", group: "admin", gate: ADMIN, reachedFrom: "admin.settings" },
  // The Med-Stop connection (MEDSTOP-PLAN MS1, 2026-10-13). Admin-only for `medstop.connection`'s
  // reason in namedGrants.ts: the key reaches every driver's testing record at the C/TPA.
  { key: "admin.settings.medstop", label: "Med-Stop integration", path: "/settings/medstop", group: "admin", gate: ADMIN, reachedFrom: "admin.settings" },
  { key: "admin.settings.card-control", label: "Card control", path: "/settings/card-control", group: "admin", gate: ADMIN, reachedFrom: "admin.settings" },
  { key: "admin.settings.operations", label: "Automatic checks", path: "/settings/operations", group: "admin", gate: ADMIN, reachedFrom: "admin.settings" }, // Q-ORC7; API: ops.playbooks
  // API access (INTEGRATION-API-PLAN D-API23): STAFF so a role the admin turns it on for can ASK for a token
  // (D-API19); starts admin-only (Q-SET2). Issuing is the API's `requireAdminOnly("api.tokens")`.
  { key: "admin.settings.api", label: "API access", path: "/settings/api", group: "admin", gate: STAFF, module: "api_access", reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.settings.broker-mail", label: "Broker mail", path: "/settings/broker-mail", group: "admin", gate: ADMIN, reachedFrom: "admin.settings" },
  // D-WD10, owner ruling 2026-11-26: "only Admin set rules" — ADMIN, never offered to another role.
  { key: "maintenance.follow-ups.rules", label: "Follow-up rules", path: "/settings/follow-up-rules", group: "admin", gate: ADMIN, reachedFrom: "admin.settings" },
  { key: "admin.settings.thresholds", label: "Anomaly thresholds", path: "/settings/thresholds", group: "admin", gate: manage("settings"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.settings.driver-performance", label: "Driver performance", path: "/settings/driver-performance", group: "admin", gate: manage("settings"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.settings.fuel-planning", label: "Planned fueling", path: "/settings/fuel-planning", group: "admin", gate: manage("dispatch"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.settings.audit", label: "Audit log", path: "/settings/audit", group: "admin", gate: section("settings"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "chat.compliance", label: "Chat compliance", path: "/settings/chat-compliance", group: "admin", gate: section("settings"), module: "messages", reachedFrom: "admin.settings", startsOnFor: [] },
  // Who makes office chat teams and manages any of them (D-CHAT17, D-CHAT21): `STAFF`, since any office
  // role may be given it; `startsOnFor: []` makes it a Permissions-page row, the admins' until given.
  // The API asks it on making a team and passes the answer to every team act as `p_manager`.
  { key: "chat.teams", label: "Chat teams", path: "/settings/chat-teams", group: "admin", gate: STAFF, module: "messages", reachedFrom: "admin.settings", startsOnFor: [] },

  /**
   * ── the reporting and detection-health screens, which had NO route gate at all ────────────────
   * Reached from the "Reports & detection health" cards on the settings page, which showed on
   * `session.can("settings") || session.readOnly`. That expression resolves to exactly
   * [admin, fleet_manager, auditor] — which IS `rolesThatCanView("settings")`, because the auditor is
   * the only `readOnly` role and the only one holding `settings: "view"` without `manage`. So this is
   * a transcription of the card's own gate, not a new opinion about who may read a report.
   *
   * ⚠ It IS a narrowing at the URL: today any staff role can type `/reports` and get the page. That
   * is the 28-route defect wearing different clothes — the card is hidden and the address still
   * works — and closing it is what this step is for. Directory screens since SP1, like the block above.
   */
  { key: "admin.reports", label: "Reports", path: "/reports", group: "admin", gate: section("settings"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.coverage", label: "Detection coverage", path: "/coverage", group: "admin", gate: section("settings"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.reefer-coverage", label: "Reefer coverage", path: "/reefer-coverage", group: "admin", gate: section("settings"), reachedFrom: "admin.settings", startsOnFor: [] },
  { key: "admin.recall-audit", label: "Recall audit", path: "/recall-audit", group: "admin", gate: section("settings"), reachedFrom: "admin.settings", startsOnFor: [] },

  /**
   * The hazmat evidence workspace — reached from the dispatch load and from the review queue, never
   * from a board of its own. Ungated at the route today; it takes the same gate as the review queue
   * it is opened from, which under Q-SURF2 is still `staff` + the module rather than the `hazmat`
   * section. ⚠ Adding the module IS a narrowing for an org that never bought HazmatGuard — the API
   * already refuses those calls via `requireModule`, so this stops a page mounting only to 403.
   */
  { key: "safety.hazmat-load.detail", label: "Hazmat Load", path: "/hazmat/loads/:id", group: "safety", gate: section("hazmat"), module: "hazmatguard", parent: "safety.hazmat-review" },
];

// Directory screens and children's start state are DERIVED from the entries above, here, at load (`linkSurfaces`).
linkSurfaces(SURFACES);
// The sidebar list and the grantable set are derived from this one in `surfaceLookups.ts` (BROKER-MAIL-READER-PLAN P2 moved them).
