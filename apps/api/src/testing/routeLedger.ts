/**
 * What is deliberately open, and what deliberately does not derive — one home for both
 * (`docs/plans/permissions/SURFACE-ENTITLEMENTS-PLAN.md` S7, Q-SURF1).
 *
 * ── WHY A LEDGER RATHER THAN A COMMENT ──────────────────────────────────────────────────────────
 * S7's requirement is that every API surface "either derives from the matrix, gains a surface gate,
 * or gets a comment saying why it is open". The first two are checkable and the third is not: a
 * comment beside a route is invisible to a gate, goes stale silently, and — measured on this
 * codebase — is what let 28 sidebar entries disagree with their routes for a year. So the third
 * option is written HERE, where two fitness functions read it: `routeGates.test.ts` for mounts and
 * `routeGateLedger.test.ts` for individual routes and role lists.
 *
 * ⚠ **Every map below is SHRINK-ONLY.** Each fitness function fails on an entry it did not use, so
 * a route that gains a gate must lose its entry in the same PR. A new entry is a deliberate,
 * reviewed decision and its argument goes in the value — "TODO" and "for now" are not arguments.
 */

/**
 * Mounts that are AUTH-ONLY (or public) by design, each with the argument. Read by
 * `routeGates.test.ts`, which asks the coarser question — does this MOUNT carry any gate at all.
 *
 * It lived in that test file until S7 gave the per-route ledger below the same job at a finer grain;
 * one home for "what is deliberately open" beats two that can disagree.
 */
export const AUTH_ONLY_MOUNTS = new Map<string, string>([
  ["/api/auth", "the login exchange — public by definition; carries its own throttles + uniform errors"],
  ["/api/version", "deploy/migration probe — public deliberately; a version endpoint needing a token is one nobody checks"],
  ["/api/public/hazmat", "the public M7 calculator — anonymous by product design; stateless, no tenant data"],
  ["/api/public/invites", "redeeming an emailed invitation — the person has no account yet, so the 256-bit link token in the POST body is the credential; it resolves to exactly one invitation's org and email server-side, refuses every dead link with one answer, and is rate-limited in app.ts (2026-09-04)"],
  ["/api/public/password-reset", "\"forgot password?\" — the person cannot sign in, so the 256-bit link token in the POST body is the credential; `request` answers one sentence before it looks the address up, `lookup` and `redeem` refuse every dead link with one answer, drivers are never targets, a per-person hourly budget lives in the table, and the prefix is rate-limited in app.ts (0363)"],
  // ⚠ Newly VISIBLE here on 2026-09-17 rather than newly open: the mount was broken across four
  // lines in app.ts, and neither fitness function can see a call that spans a newline — so the one
  // unauthenticated surface that takes a date of birth, a licence number and possibly a Social
  // Security number was checked by neither. Found while diagnosing A0 (`HIRING-MODULE-PLAN.md` §10);
  // the mount is one line again, which is what put it in front of this ledger.
  ["/api/public/application", "the applicant's own link — they have no account, so the 256-bit token in the path is the credential; it resolves to exactly one invitation's org server-side, answers every dead link with the same sentence, and is rate-limited in app.ts. There is no role to check because there is no user (2026-09-17)"],
  // APPLY-PAGE-PLAN AP2 (2026-11-20): the careers page replaces the company website's own form (Q-APX34).
  ["/api/public/careers", "the carrier's public careers page and its apply form — a stranger looking for a job has no account by definition; the handle names one carrier's page only while the office has it ON, every read after the handle is scoped to that org, another carrier's opening answers the same 404 as none, and the only write is a lead through the LeadSink. Its robot checks FLAG a lead and never refuse one (D-AP5), so `/api/public`'s 60-a-minute bucket in app.ts is its limiter (2026-11-20)"],
  ["/api/public/training", "a driver's safety-training link (SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS D-TR2): the token in the path is the credential — 144 random bits, stored only as a sha256 — and opens ONE assignment; every read after it is scoped to that assignment's org and id, an unknown, cancelled or expired link answers the same 404/410, and its writes are that driver's own watch progress and quiz answers, graded on the server. Its own 120-a-minute bucket in app.ts (2026-11-25)"],
  ["/api/public/driver-consent", "a driver's signed consent form (ORC-CN1, D-ORC80): the driver has no account, so the token in the path is the credential — 144 random bits, only its sha256 kept, opening one driver's form at one number and nothing more; every read after the link is scoped to the link's carrier. Its own 30-a-minute limiter in app.ts (2026-12-04)"],
  ["/api/operations", "the Operations page (OPERATIONS-ORCHESTRATOR-PLAN ORC-R2, D-ORC28). Gated by `requireSurface(\"ops.overview\")` — the screen, which the catalogue gives admin, fleet_manager and safety_manager (Q-ORC7) and Settings may change; a role gate here would restate that list. Read-only, and every read names the caller's org"],
  ["/api/briefings", "the reader's OWN past operations briefings (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1). Gated by `requireSurface(\"ops.briefings\")` — the screen, which the catalogue gives admin, fleet_manager and safety_manager (Q-ORC7) and Settings may change; a role gate here would restate that list. Every read also filters `user_id` to the caller, so the gate decides only whether the page opens, never whose briefings are seen"],
  ["/api/webhooks", "provider-signed (Samsara HMAC, Telnyx Ed25519) — authenticated, just not by a user role"],
  // F21 R5 (D-AI1, owner's Q-AI2/Q-AI5 rulings 2026-11-10): Ask AI's DATA is gated per TOOL, inside the
  // handler, because one question can need any of several sections and the answer is the person's tool
  // list, not one section. The mount keeps `requireSurface("ask-ai")`; the handler refuses a caller whose
  // access allows no tool (`ai_no_tools`), shows the model only the allowed tools, and refuses any call
  // outside them before it runs. A static requireSection here is what R5 removed: "fuel" handed every
  // future tool to anyone with fuel access.
  ["/api/ai", "gated per TOOL inside the handler from the section matrix (assistantToolsFor, D-AI1): no tool → 403 ai_no_tools; the model sees only allowed tools; a call outside them is refused. Pinned by \"a recruiter or technician the screen is turned on for is refused until their areas have tools — and follows the org's answers\" in namedGrantGates.test.ts and \"shows the model only the caller's tools, refuses a call outside them, and strips never-shown fields (R5)\" in modules/insights/askData.test.ts"],
  ["/api/tms", "the on-prem agent — authenticated by the org ingest token (hash-matched), a machine credential with no role to check"],
  ["/api/print-station", "the print station program (PRINTERS-AND-SCANNERS-PLAN.md PS3) — a machine authenticated by its bearer token, hash-matched to a live print_stations row; `/pair` takes a one-time pairing code issued behind maintenance:manage. No person, so no role to check"],
  // R3c-2. Deliberate, and the argument is that there is no capability here to gate. A saved view is
  // a NAME plus a query string belonging to the caller: it grants nothing, reveals nothing, and
  // names no data the reader could not already reach — applying one is a navigation, and the page it
  // navigates to enforces its own permissions exactly as it does for a pasted link. What isolates
  // the rows is that every query filters on BOTH org_id and user_id (asserted in savedViews.test.ts,
  // "lists only the caller's own views, for the table asked for"), plus the RLS policy 0278 puts on
  // the table for PostgREST. A section gate here would invent a capability nobody needs: a recruiter
  // who may read the roster may certainly name a view of it.
  ["/api/saved-views", "a bookmark belonging to the caller — grants nothing and reveals nothing; isolated by org_id + user_id on every query and by 0278's RLS"],
  // LM10, and the argument is the saved-views argument one step stronger. A dashboard layout is a
  // list of widget KEYS belonging to the caller. It grants nothing by construction, not merely by
  // intention: `resolveDashboardLayout` is never handed the catalogue, only the widgets this
  // caller's gates already admitted, so a stored key naming a widget they may not see renders
  // nothing at all (pinned by "drops a stored key the caller's gates do not admit, and does not let
  // it hide anything" in dashboardLayoutContract.test.ts). It reveals nothing either: a key is a
  // name in a catalogue every browser downloads in the web bundle.
  //
  // What isolates the rows is that every query filters on BOTH org_id and user_id (asserted in
  // dashboardLayout.test.ts, "returns the caller's own row, scoped by both org and user"), plus
  // 0343's own-row RLS policy for PostgREST — which is TIGHTER than 0278's, because an arrangement
  // is nobody else's business. A section gate here would invent a capability nobody needs: whichever
  // widgets a caller may see, they may certainly decide which of them to look at.
  ["/api/dashboard-layout", "the caller's own Dashboard arrangement — a list of widget keys that grants nothing (the resolver never sees the catalogue) and reveals nothing; isolated by org_id + user_id on every query and by 0343's own-row RLS"],
  // X1 (Q-PR4, 0435). Write-only and answers nothing but a status: a member reports which catalogue
  // screens they opened, and that is all any member may do here.
  ["/api/page-views", "the page-view count (X1): a signed-in member reports catalogue keys of screens they opened. Grants nothing and reveals nothing — the route answers 204 with no body. Org and role come from the token, the day from the org's clock; unknown keys are dropped (`acceptedPageViewKeys`). Pinned by \"ignores a role or org in the body — only the token decides them\" in modules/org/routes/pageViews.test.ts"],

  // Queue item 5 step 3. The FIGURES, beside the arrangement above, and open for the same reason the
  // findings strip on this page is: the Dashboard is `gate: ALWAYS` in surfaceCatalogue, so every
  // role that can sign in lands on it, and the money it carries is gated per ELEMENT in the browser
  // (`moneyGate.ts`) because neither candidate section expresses the rule — a dispatcher holds
  // `fuel: view` by design, and `accounting` is right for the dollars and wrong for the page.
  //
  // ⚠ It NARROWS nothing and WIDENS nothing: it answers exactly the rows `ftxn_select` (0004,
  // `org_id = auth_org_id()`, no section check) already gives every member of the org over
  // PostgREST, which is where this screen read them from until it moved server-side. Closing that —
  // making the money a permission rather than a rendering rule — is LM-F2 in LIVE-MAP-PLAN.md, a
  // migration-shaped change with its own owner. Doing it here, under cover of a refactor, would be
  // a narrowing nobody asked for and nobody could find later.
  [
    "/api/dashboard",
    "the fleet Dashboard's figures, for a surface every signed-in role lands on (gate: ALWAYS). The money split is per element in the browser (moneyGate.ts, LM-F) and the underlying rows are readable by every org member under 0004's RLS today, so a section gate here would refuse the page's own tiles without closing anything; LM-F2 is where that boundary moves (queue item 5 step 3, 2026-09-21)",
  ],]);

/**
 * ROUTES with no role, section, module or step-up gate anywhere in their stack, each with the
 * argument for why that is right. Keyed exactly as `METHOD /path` — the shape the walker reports.
 *
 * A route under a mount already pinned above does not need an entry; this map is for the ones inside
 * routers that ARE gated elsewhere, which is where an ungoverned endpoint actually hides. Before S7
 * they were invisible: `routeGates.test.ts` asks whether a mount carries a gate SOMEWHERE, and a
 * router with nine gated verbs and one bare one passes it.
 */
export const OPEN_ROUTES = new Map<string, string>([
  // ── Gated inside the handler, because the section is a PARAMETER. ─────────────────────────────
  // OPERATIONS-ORCHESTRATOR-PLAN ORC-K4b (D-ORC11, D-ORC13): a person confirms or rejects what a playbook in
  // `confirm` prepared. Since Q-ORC23 the section is the one whose desk lists the case, read from the row's run.
  [
    "POST /api/ops/actions/:id/confirm",
    "approving an action a playbook prepared in `confirm` (ORC-K4b, Q-ORC23). Gated per ACTION: the handler reads the action org-scoped, takes its run's playbook from the ROW, and admits only a caller who MANAGES the section of the desk that lists that playbook's cases (`canDecideHeldAction`: FOLLOW_UP_CATEGORY_SECTION × the caller's section claim; admins hold every section), never the action's preparer. One static section at the mount would be wrong for every other playbook. A capability missing from the registry, or a playbook that is not loaded, is refused for everyone. Pinned by \"a safety manager confirms a held action on the safety desk\" and \"a safety manager is refused a held action on the maintenance desk\" in modules/ops/routes.test.ts",
  ],
  [
    "POST /api/ops/actions/:id/reject",
    "rejecting an action a playbook prepared in `confirm` (ORC-K4b) — the same per-ACTION gate as confirming it, for the same reason: refusing a message to a driver is as much that section's decision as sending it. Pinned by \"a technician without manage on the safety section is refused a safety-desk action\" in modules/ops/routes.test.ts",
  ],
  // ORC-K5 (D-ORC31): the review ledger. The section is the PLAYBOOK's — the one owning its case category —
  // a fact of the declaration the handler is given, so no gate at the mount can name it.
  [
    "GET /api/ops/reviews/sample",
    "one carrier day's seeded sample of a playbook's decisions for review (ORC-K5, D-ORC31). Gated per PLAYBOOK: the handler finds the declaration, derives the section that owns its case category (`opsReviewSection`, lane C's `FOLLOW_UP_CATEGORY_SECTION`) and admits only a caller who may MANAGE that section. Every read names the org. Pinned by \"the managers of the section owning the case category review it: maintenance's managers may, a dispatcher and an auditor may not\" in modules/ops/reviewRoutes.test.ts",
  ],
  [
    "POST /api/ops/reviews",
    "one person's verdict on one engine decision (ORC-K5, D-ORC31) — the same per-PLAYBOOK section gate as the sample, for the same reason. 0703 `ops_record_review` then refuses a decision outside the org or the playbook and a reviewer grading an action they approved. Pinned by \"the managers of the section owning the case category review it: maintenance's managers may, a dispatcher and an auditor may not\" in modules/ops/reviewRoutes.test.ts",
  ],
  // ORC-K6 (for ORC-R2b): the list of playbooks the runner loads. Each row carries the caller's own answers.
  [
    "GET /api/ops/playbooks",
    "the playbooks the runner loads, for the screens that list them (ORC-K6, asked for by ORC-R2b so the web never keeps its own list). Open to every member of the org because the list grants nothing: each row says whether THIS caller may configure it (`requireAdminOnly(\"ops.playbooks\")`'s rule) and review it (manages the section owning its case category, `opsReviewSection`), and the settings and review routes keep their own gates. What it shows a member is a playbook's name, version, case category, reviewing section and the org's effective mode — the same facts every desk's engine case already names. The one read names the org. Pinned by \"lists every playbook the runner loads, with what this caller may do with each\" in modules/ops/routes.test.ts",
  ],
  [
    "POST /api/fueling/findings/assign",
    "giving findings an owner (C7b). A WRITE with no static section gate, which needs the stronger argument of the two: the gate is the FINDING's own section, and a route serving both the ledger and the anomaly feed cannot name one of them at the mount without taking the other's queue away from the person who works it (Q-FUI4). `assignFindings` reads every id back org-scoped, takes each kind from the ROW rather than from the request, and refuses the WHOLE batch unless `rolesThatManageFinding` admits the caller for every one — plus it refuses an assignee who could not then close what they are given. Pinned by \"refuses the whole batch when one finding is outside the caller's sections\" in modules/fuel-spend/findingsAssign.test.ts",
  ],
  [
    "GET /api/fueling/findings/summary",
    "the open-findings and recovered-this-quarter figures on the Dashboard's fuel strip (C9). Gated per ROW like the inbox it summarises: `visibleSections` derives the caller's sections from the matrix, the anomaly table is not counted without `safety`, and the money figure — which only the ledger can produce, since D-FUI7 gives an anomaly none — is null without `fuel`. A caller who may see neither is answered `null` rather than 403, because the Dashboard has no section gate of its own and refusing one strip on a page that refuses nothing else would be a gate introduced to suit a tile (the Q-SAM7 ruling, applied again here)",
  ],
  [
    "GET /api/fueling/findings",
    "the Findings inbox over BOTH case tables (C7b). It IS section-gated, per ROW rather than per route: Q-FUI1 ruled that each finding kind carries its own section, so `visibleSections` derives the caller's sections from the matrix and a `safety` row is never read for somebody without `safety` — the anomaly table is not queried at all for them. A static `requireSection` could only name ONE section for a route that serves two, and naming `fuel` would take the theft queue from the safety manager, which is the narrowing Q-FUI4 refused. A caller who may see neither gets an empty page rather than a 403, because \"no findings you may see\" is a true answer to this question",
  ],
  [
    "GET /api/fueling/exceptions/assignees",
    "the assignee picker for one finding section (Q-FUI15). It IS section-gated — `canViewSection(role, section)`, refused 403 — but the section arrives in the query rather than being fixed at mount, so no static `requireSection` exists for this gate to see. The section is validated against `FINDING_ASSIGNABLE_SECTIONS` first, so it cannot be used to enumerate a section the inbox holds no findings for, and the response carries id, name and role only — no email, no invitation state, no `joined_at`",
  ],

  // ── The map plumbing. No tenant data passes through either. ───────────────────────────────────
  [
    "GET /api/fueling/map-config",
    "one boolean — whether a HERE key is configured — so the client knows whether to render tiles or the SVG fallback; org-agnostic and names nothing",
  ],
  [
    "GET /api/fueling/map-tiles/:z/:x/:y",
    "a raster-tile proxy that exists to keep the HERE key server-side; the bytes are public map tiles, and requireAuth is there to stop it becoming an open relay against our quota, not to protect data",
  ],
  [
    "GET /api/fueling/map-tiles/vector/:z/:x/:y",
    "the vector road map's tile proxy (D-DR31), the raster one's sibling: it keeps the HERE key server-side, the bytes are public map data, and requireAuth stops it becoming an open relay against our quota",
  ],
  [
    "GET /api/fueling/map-tiles/truck-places/:z/:x/:y",
    "the vector road map's truck places (D-DR34): the vector tile proxy with HERE's advanced place content, at one zoom only; same reasons as its sibling, the HERE key stays server-side and requireAuth stops an open relay against our quota",
  ],

  // ── The bootstrap identity. ────────────────────────────────────────────────────────────────────
  [
    "GET /api/me",
    "who the caller is: their own user id, email, org, role and resolved screen claim, and nothing about anybody else. Every page load asks it, including the ones that then discover the caller may see almost nothing — a role gate here would be a gate on finding out what your role is",
  ],

  // ── Progress and lifecycle pings, each scoped to the caller by something other than a role. ────
  [
    "GET /api/jobs/latest",
    "the progress ping every sync and import screen polls: the latest run of ONE catalogued job kind in the caller's own org. It grants nothing; the acts that CREATE those jobs are each gated, and gating this at one section would break the other sections' pages. Since 2026-11-06 (Q-AD41 (b)) it serves every kind, and the handler holds the kinds outside the fuel, Samsara and EFS areas to the Settings section, as /failed is — their rows can name a lead, a campaign, a drug-test sync or finance totals",
  ],
  [
    "POST /api/invites/accept",
    "the one act a signed-in user with NO org yet must be able to perform — requireOrg would refuse the person it is for. Authorized by the invite itself: the email must match a pending invite in an allowed domain (audit M2)",
  ],
  [
    "GET /api/me/alerts/phone",
    "the caller's OWN mobile number for alert texts (HOME-TIME-PLAN D-HT17, HT6): where their text alerts stand, with the last four digits only. Any signed-in member of the org, by design — being texted is the person's own consent, not a role's permission — and the row is keyed by the token's user id, never by anything in the request, so no member can read or set another's.",
  ],
  [
    "POST /api/me/alerts/phone",
    "the caller's OWN mobile number for alert texts (HOME-TIME-PLAN D-HT17, HT6): text a confirmation code to a number they typed; refused more than once a minute. Any signed-in member of the org, by design — being texted is the person's own consent, not a role's permission — and the row is keyed by the token's user id, never by anything in the request, so no member can read or set another's.",
  ],
  [
    "POST /api/me/alerts/phone/confirm",
    "the caller's OWN mobile number for alert texts (HOME-TIME-PLAN D-HT17, HT6): the six digits typed back, five tries per code. Any signed-in member of the org, by design — being texted is the person's own consent, not a role's permission — and the row is keyed by the token's user id, never by anything in the request, so no member can read or set another's.",
  ],
  [
    "POST /api/me/alerts/phone/stop",
    "the caller's OWN mobile number for alert texts (HOME-TIME-PLAN D-HT17, HT6): switch their own text alerts off. Any signed-in member of the org, by design — being texted is the person's own consent, not a role's permission — and the row is keyed by the token's user id, never by anything in the request, so no member can read or set another's.",
  ],
  [
    "GET /api/me/alerts/",
    "\"My alerts\" in the account menu (HOME-TIME-PLAN D-HT17, HT5): what the CALLER receives of the routed alerts. A read of their own answer, computed from their own role by the sender's resolver; it names nobody else and returns no row of any table. It IS section-gated per ALERT rather than per route — `readMyAlerts` lists an alert only when the caller's role can view that alert's section — and the alerts span sections, so no one static `requireSection` describes it.",
  ],
  [
    "GET /api/me/second-factor/",
    "what two-step sign-in asks of the CALLER on this device (INSTALLED-APP-PLAN IA-S1 rev 2, Q-IA20): whether codes are asked of them, whether this device gave one in the last week, where the code goes (masked) and until when the device is trusted. Any signed-in member of the org, and deliberately reachable by a token whose device still OWES its code (`requireAuthFirstStep`): without it the person could never get back in. The person, the org, the session and the email address are the token's, never anything in the request, so a code can only ever go to the caller's own inbox; the device is the app's key header, as 0620 reads it. Returns no code and no hash.",
  ],
  [
    "POST /api/me/second-factor/code",
    "emails the CALLER a 6-digit sign-in code (INSTALLED-APP-PLAN IA-S1 rev 2, Q-IA20). Any signed-in member of the org, and deliberately reachable by a token whose device still OWES its code (`requireAuthFirstStep`): without it the person could never get back in. The person, the org, the session and the email address are the token's, never anything in the request, so a code can only ever go to the caller's own inbox; the device is the app's key header, as 0620 reads it. Budgeted in the database (0662): five codes per person per hour, nothing new within a minute of the last, one live code per device.",
  ],
  [
    "POST /api/me/second-factor/verify",
    "the CALLER enters their emailed sign-in code (INSTALLED-APP-PLAN IA-S1 rev 2, Q-IA20); the right one trusts this device for a week. Any signed-in member of the org, and deliberately reachable by a token whose device still OWES its code (`requireAuthFirstStep`): without it the person could never get back in. The person, the org, the session and the email address are the token's, never anything in the request, so a code can only ever go to the caller's own inbox; the device is the app's key header, as 0620 reads it. Five wrong entries kill a code, counted under a per-person lock (0662), so tabs cannot share guesses.",
  ],
  [
    "GET /api/me/devices/",
    "the caller's OWN devices REMEMBERED past sign-out, each with every address it was seen from (INSTALLED-APP-PLAN IA-S6, the owner's rulings Q-IA17/Q-IA18 of 2026-11-16, migration 0620). Any signed-in member of the org, by design, for the reason the sessions route beside it gives: where one's own account was used is the person's own question, a driver's included. Read only. The person is the token's user id and the org the token's org, never anything in the request; 0620's function checks the membership again and returns nothing of a token; an ADMIN's view of somebody else's is `/api/members/:userId/devices`, which is role-gated.",
  ],
  [
    "GET /api/me/sessions/",
    "the caller's OWN signed-in devices (INSTALLED-APP-PLAN IA-S3, Q-IA3 (b)): where they are signed in — browser, last used, address. Any signed-in member of the org, by design — every role signs in on devices, a driver included, and where one is signed in is the person's own question, not a role's permission. The person is the token's user id and the org the token's org, never anything in the request, and 0615's functions return nothing of a token; an ADMIN's view of somebody else's is a different route, `/api/members/:userId/sessions`, which is role- and step-up-gated.",
  ],
  [
    "DELETE /api/me/sessions/:sessionId",
    "the caller ending ONE of their own signed-in devices (INSTALLED-APP-PLAN IA-S3, Q-IA3 (b)) — the lost-phone act, which must not need an admin to be awake. Audited as `session.ended`; refused for the session the request itself is signed in with. No step-up, deliberately: the worst a stolen session can do here is sign the real owner's OTHER devices out, which costs them a sign-in, while a prompt would stand between a person and ending a device they no longer hold. Any signed-in member of the org, by design — every role signs in on devices, a driver included, and where one is signed in is the person's own question, not a role's permission. The person is the token's user id and the org the token's org, never anything in the request, and 0615's functions return nothing of a token; an ADMIN's view of somebody else's is a different route, `/api/members/:userId/sessions`, which is role- and step-up-gated.",
  ],
  [
    "POST /api/me/notifications/token/revoke",
    "a driver's own device retiring its own push token on sign-out, keyed by the caller's user id; refusing it would leave a personal phone receiving load content after the person signed out (D14/D53)",
  ],

  // ── Q-SAM7, answered (a): the gate matches the pages, and the PAYLOAD carries the restraint. ──
  [
    "GET /api/integrations/samsara/feed-pulse",
    "how stale each Samsara tier is, for the one-line strip above the figures built on it (SAM-S5). Deliberately NOT `settings: view` like the card it shares a service with: all six surfaces that mount the strip — /, /coverage, /idling, /odometer, /ifta, /driver-performance — are `requiresAuth` with no section gate, so a gated read would 403 for most of the people the line is written for, and a page cannot be asked for a permission the page itself does not ask for. The restraint is in the payload instead: `samsaraFeedPulse` drops `lastError` — Samsara's own sentence, which routinely carries an account id — along with every job internal, and it drops by omission, so a field added later stays gated until somebody adds it on purpose. What is left is a label, a state, an age and a bound: operational metadata about a collector, which is the reading Q-FUI15 took",
  ],

  // ── Q-FUI12, recorded rather than closed in passing. ───────────────────────────────────────────
  // These four are PRE-EXISTING reads with no role gate, and gating them is a NARROWING — it removes
  // a capability somebody may be using. FUEL-T2 pinned them in `routeGates.test.ts`'s waiver list
  // with the argument that a narrowing belongs to a step that says so out loud, and recorded them as
  // Q-FUI12 in docs/plans/fuel/FUEL-SECTION-CONSOLIDATION-PLAN.md §6. S7 does not overrule that: the
  // question has a recommendation and an owner, and answering it here would be doing so silently.
  ["GET /api/anomalies/:id/risk-context", "no role gate, requireOrg only — Q-FUI12, owner's ruling pending"],
  ["GET /api/anomalies/:id/pattern-report", "no role gate, requireOrg only — Q-FUI12, owner's ruling pending"],
  ["GET /api/anomalies/:id/history", "no role gate, requireOrg only — Q-FUI12, owner's ruling pending"],
  [
    "GET /api/fueling/statements/:id/source",
    "no role gate, requireOrg only, and it re-checks the caller's org before signing a storage URL — Q-FUI12, owner's ruling pending",
  ],
]);

/**
 * Hand-written role lists that are RIGHT as they stand, each with the argument for why the section's
 * derived set is not what this act wants.
 *
 * Keyed `<file> [<roles, sorted>]`, so the key survives the line moving and one entry covers a list
 * written identically several times in one file — which is the shape these come in: a router header
 * makes the argument once and three routes carry the same gate.
 *
 * ⚠ The rule this waives is that a literal multi-role list is a permission an org's matrix cannot
 * reach. That is Q-PERM10's finding one layer up: a list which HAPPENS to equal a section's set is
 * indistinguishable from a derived one until the org edits the matrix, at which point the derived
 * gate moves and the literal does not. So a literal list must either become `requireSection` or say
 * here why it is not a section question at all.
 */
export const ROLE_LIST_WAIVERS = new Map<string, string>([
  // SP11 (Q-SET11): the two roster entries that stood here — credentials.ts and drivers.ts
  // `[admin,fleet_manager]` — left the ledger because the list is no longer a literal. It is
  // `DRIVER_IDENTITY_ROLES` in shared, named once beside its reason (a login cannot be un-handed, a
  // merge cannot be undone) and read by both routers and by the web's buttons.
  // SP11 (Q-SET14 (b), owner 2026-09-30): the Ask AI entry that stood here left the ledger — the
  // route reads `requireSection("fuel", "view")` now, the section its answers are made of, so it is no
  // longer a literal to argue for.
  [
    "modules/driver-app/routes/me.ts [driver]",
    "the driver app's own surface — a role test, not a section question. Every row it returns is scoped to the caller's own driver record",
  ],
  [
    "modules/driver-app/routes/meLoads.ts [driver]",
    "the driver app's load routes, moved out of me.ts at T1 N-9 with the same role test — a driver works only the loads the database says are theirs (driver_visible_tms_load_ids / driver_load_access, 0661), resolved from the caller's own driver record",
  ],
  [
    "modules/hazmat/routes/meHazmat.ts [driver]",
    "the driver's hazmat capture surface — same role test as the rest of the driver app, and module-gated beside it",
  ],
  [
    "modules/driver-app/routes/meBreakdowns.ts [driver]",
    "a driver's breakdown report (S8a), its own file for me.ts's line budget, with the same role test — the unit is the caller's own assigned truck or its load's trailer, resolved server-side, never sent by the phone",
  ],
  [
    "modules/driver-app/routes/meDocuments.ts [driver]",
    "a driver's own med card or CDL photo (S8g), its own file for me.ts's line budget, with the same role test — the review row is scoped to the caller's own driver record, resolved server-side",
  ],
  [
    "modules/driver-app/routes/meReferrals.ts [driver]",
    "a driver's referral (DF-19), moved out of me.ts for its line budget with the same role test — the lead is attributed to the caller's own driver record, and it enters by recruiting's one lead door",
  ],
]);
