import { siteHostOf } from "@silvicom/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import express, { type Express, type RequestHandler } from "express";
import cors from "cors";
import rateLimit from "express-rate-limit";
import * as Sentry from "@sentry/node";
import type { Env } from "./env.js";
import { assistantLimiter } from "./middleware/apiRateLimit.js";
import { securityMiddleware, mountBodyParsers, mountCompression, mountGeneralRateLimits, mountEfsSoapIntegrationGuard, mountHealthz, mountWebSpa, refuseEfsRoute } from "./appHttp.js";
import { setAppLocals } from "./lib/appLocals.js";
import { requireAuth } from "./middleware/auth.js";
import { requestMetrics } from "./middleware/requestMetrics.js";
import { requestId } from "./middleware/requestId.js";
import { applicationIntakeLimiter, isApplicationLink, packetCeremonyLimiter } from "./middleware/applicationLimits.js";
import { errorResponder } from "./middleware/errorResponder.js";
import { registerAllHandlers } from "./queue/handlers/index.js";
import { drainKindNow } from "./queue/inprocessDrain.js";
import { leadRecipientsFor } from "./queue/handlers/leadSinkFor.js";
import { accessReviewRouter, apiKeysRouter, invitesRouter, memberPasswordResetRouter, publicInvitesRouter, publicPasswordResetRouter, rolePermissionsRouter, sectionAccessRouter, surfaceAccessRouter } from "./modules/org/index.js";
import {
  memberDevicesRouter,
  membersRouter,
  memberSessionsRouter,
  myDevicesRouter,
  mySessionsRouter,
  secondFactorRouter,
} from "./modules/org/index.js";
import { dashboardLayoutRouter, orgSettingsRouter, pageViewsRouter, savedViewsRouter } from "./modules/org/index.js";
import { transactionsRouter } from "./modules/fuel/index.js";
import { tollsRouter } from "./modules/tolls/index.js";
import { publicTrainingRouter, trainingRouter } from "./modules/training/index.js";
import { anomaliesRouter, cardFraudIncidentsRouter } from "./modules/anomalies/index.js";
import { reportsRouter, aiRouter, dashboardRouter, briefingsRouter, briefingSendingRouter } from "./modules/insights/index.js";
import { iftaRouter } from "./modules/ifta/index.js";
import { accountingRouter } from "./modules/accounting/index.js";
import { billingRouter } from "./modules/billing/index.js";
import { maintenanceRouter, printStationRouter } from "./modules/maintenance/index.js";
import { tagsRouter } from "./tags/routes.js";
import { registerTagResolvers } from "./tags/resolvers.js";
import { auditRouter } from "./modules/org/index.js";
import { integrationsRouter } from "./routes/integrations.js";
import { dispatchLinksRouter, lumperCasesRouter, lumperReminderSettingsRouter, tmsIngestRouter, tmsRosterMasterRouter } from "./modules/mcleod/index.js";
import { brokerMailRouter } from "./modules/broker-mail/index.js";
import { followUpsRouter } from "./modules/followups/index.js";
import { breakdownsRouter, repairShopsRouter } from "./modules/roadrepair/index.js";
import { opsPlaybooks, opsSettingsRouter } from "./orchestration/opsRegistry.js";
import { driverLineZones } from "./orchestration/driverLineZones.js";
import { fuelingRouter } from "./routes/fueling.js";
import { fuelCardCapabilityRouter } from "./modules/efs/router.js";
import { fuelCardEchoScanRouter } from "./modules/efs/routes/echoScan.js";
import { fuelCardConfigScanRouter } from "./modules/efs/routes/scan.js";
import { fuelCardProveRouter } from "./modules/efs/routes/prove.js";
import { fuelCardPromoteRouter } from "./modules/efs/routes/promote.js";
import { fuelCardRestoreRouter } from "./modules/efs/routes/restore.js";
import { fuelCardExperimentsRouter } from "./modules/efs/routes/experiments.js";
import { fuelCardProbeRouter } from "./modules/efs/routes/probe.js";
import { fuelCardInventoryRouter } from "./modules/efs/routes/inventory.js";
import { fuelCardUnitMileageRouter } from "./modules/efs/routes/unitMileage.js";
import { fuelCardSettingsRouter } from "./modules/efs/routes/settings.js";
import { fuelCardWriteProbeRouter } from "./modules/efs/routes/writeProbe.js";
import { fuelCardsRouter } from "./modules/efs/routes/read.js";
import { fuelCardVendorRateLimitKey, skipFuelCardVendorRateLimit } from "./modules/efs/routes/vendorRateLimit.js";
import { webhooksRouter } from "./routes/webhooks.js";
import { samsaraWebhookBootWarning } from "./modules/samsara/index.js";
import { getCarrierIdentity, jobsRouter } from "./modules/org/index.js";
import { documentsRouter } from "./modules/document-reading/index.js";
import { dispatchRouter } from "./modules/loads/index.js";
import { liveMapRouter } from "./modules/livemap/index.js";
import { idleRouter } from "./modules/idle/index.js";
import { drugAlcoholRouter } from "./modules/medstop/index.js";
import { adsRouter, META_WEBHOOK_PATH, metaWebhookBootWarning, metaWebhookRouter } from "./modules/ads/index.js";
import { roadsideInspectionsRouter } from "./modules/inspections/index.js";
import { hazmatRouter, meHazmatRouter, publicHazmatRouter } from "./modules/hazmat/index.js";
import { applicantTrainingTexter, publicApplicationRouter, publicCareersRouter, turnstileBootWarning, recordOrderedDrugTest, recruitingBriefSource, recruitingLeadSources, recruitmentRouter, releaseOrderedDrugTest, TENSTREET_WEBHOOK_PATH, tenstreetBootWarning, tenstreetWebhookRouter } from "./modules/recruiting/index.js";
import { complianceRouter } from "./modules/evidence/index.js";
import { driverAppSettingsRouter, meRouter } from "./modules/driver-app/index.js";
import { alertRoutingRouter, chatRouters, driverConsentRouter, driverLineTexter, trainingDriverLine, myAlertsRouter, notificationsRouter, messagesRouter, publicDriverConsentRouter } from "./modules/messaging/index.js";
import { readMemberRosterPhones, rosterArchiveRouter, rosterCredentialsRouter, rosterDriversRouter, rosterHomeTimeRouter, rosterSevenDayRouter } from "./modules/roster/index.js";
import { unitNotesRouter } from "./modules/roster/notes/routes.js";
import { authRouter } from "./routes/auth.js";
import { authStepUpRouter } from "./routes/authStepUp.js";
import { versionRouter } from "./routes/version.js";
import { v1Router } from "./routes/v1.js";
import { mePrincipalHandler } from "./routes/mePrincipal.js";
import { stepUpBootWarning } from "./envAuth.js";

/**
 * Everything that guards `/api/fuel-cards`, before the routers on that prefix run.
 *
 * ── Step 5.10: the web host stops pretending it can reach EFS ───────────────────────────────────
 * Two Railway services run this same image. Only `fleetguardapi` is whitelisted by WEX; the web
 * service serves the SPA plus a full, identical copy of the API whose egress WEX's firewall refuses.
 * Every fuel-card route therefore EXISTS on the web host and every one fails there — as a vendor
 * `NotAllowed`, which reads like an entitlement problem with the account rather than a request that
 * arrived at the wrong building.
 *
 * With `EFS_ROUTES_ENABLED=false` the whole prefix answers a routing refusal and the routers below
 * are never reached (this handler terminates; it never calls `next()`). Their mount line is left
 * exactly as it is on purpose — `apps/api/src/routeAuth.test.ts` discovers mounts by scanning this
 * file's source, and making that line conditional would hide ten routers from the fitness function
 * that exists to prove they are authenticated, case by case, in
 * "rejects unauthenticated %s with 401".
 *
 * 503 and not 404: the route is real and the caller is not wrong about it existing, the deployment
 * is wrong about where they sent it. The message names the host that can serve it.
 *
 * ── Step 5.6: `requireAuth` before the limiter ──────────────────────────────────────────────────
 * The vendor budget is keyed on the org whose EFS account it protects, so the key needs `req.auth`.
 * See `fuelCardVendorRateLimitKey`.
 */
/**
 * The carrier's name for a consent's words (ORC-CN0/CN1): the script and the form name the carrier, and the words stored
 * are the words shown. Handed into messaging, which may not import org.
 */
const carrierName = async (admin: SupabaseClient, orgId: string) => { const c = await getCarrierIdentity(admin, orgId); return "name" in c ? c.name : ""; };

function mountFuelCardPrefix(app: Express, env: Env, vendorLimiter: RequestHandler): void {
  if (!env.EFS_ROUTES_ENABLED) {
    app.use("/api/fuel-cards", refuseEfsRoute);
    return;
  }
  app.use("/api/fuel-cards", requireAuth, vendorLimiter);
}


/**
 * The two unauthenticated surfaces, mounted together so the risk they share is stated once.
 *
 * Both answer requests from nobody. The hazmat calculator persists nothing and reasons about
 * chemicals; the application intake accepts a date of birth, a licence number and possibly a Social
 * Security number, so it takes a tighter bucket of its own. A 256-bit token is not guessable at 20
 * tries a minute or at 20 million — the limit is what stops a leaked link being replayed at volume
 * while it is still live, and what keeps an anonymous caller from mapping the surface.
 *
 * ⚠ **That paragraph is about an ATTACKER's request rate, and for a while it was the only rate
 * anybody had counted.** An honest applicant signing the carrier's packet makes twenty-two POSTs in
 * about as many seconds, which is over a bucket of twenty on its own — measured on 2026-09-17, when
 * it stopped the first ceremony this product ever ran. The intake keeps the tight number it was
 * sized for and the ceremony has its own; both live in `middleware/applicationLimits.ts`, which
 * carries the argument.
 */
function mountPublic(app: Express): void {
  app.use("/api/public/hazmat", publicHazmatRouter());
  // The invitation link's redemption (2026-09-04): the token in the body is the credential, and a
  // person redeeming one has no account yet. Same bucket as the application intake, for the same
  // reason — it bounds replay of a leaked link, not guessing. ⚠ Limiter on its own line and the
  // mount on ONE line: routeAuth.test.ts / routeGates.test.ts discover mounts from this source and
  // cannot see a call broken across lines; both pin this prefix as public by design.
  app.use("/api/public/invites", rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: "draft-7", legacyHeaders: false }));
  app.use("/api/public/invites", publicInvitesRouter());
  // "Forgot password?" (0363, PASSWORD-RESET-PLAN.md). Thirty per fifteen minutes per address: a
  // person needs three calls (request, lookup, redeem) plus retries, an office shares one address,
  // and the per-PERSON budget that stops a mailbomb is counted in the table, not here. Same one-line
  // rule as above for the discovery tests.
  app.use("/api/public/password-reset", rateLimit({ windowMs: 15 * 60_000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false }));
  app.use("/api/public/password-reset", publicPasswordResetRouter());
  /**
   * TWO buckets on the applicant's link, and the argument for the split is in `applicationLimits.ts`.
   *
   * ⚠ One bucket stopped the first signing ceremony this product ever ran (A0, 2026-09-17): the
   * packet is twenty-two POSTs by design and the prefix allowed twenty a minute. The intake keeps
   * its number — it is sized for a form that takes a date of birth and a licence number — and the
   * ceremony gets its own, keyed by the LINK rather than the address, because D-HM9 puts the signing
   * in the office where several applicants share one address.
   *
   * Each skips the other's routes, so exactly one of them counts any given request.
   */
  app.use("/api/public/application", applicationIntakeLimiter());
  app.use("/api/public/application", packetCeremonyLimiter());
  app.use("/api/public/application", publicApplicationRouter());
  // The public careers page and its apply form (APPLY-PAGE-PLAN AP2): `/api/public`'s 60-a-minute bucket is its only
  // limiter, because a check that fails FLAGS a lead and never refuses one (D-AP5). Who hears a new lead crosses in here,
  // as for Meta's and Tenstreet's leads (recruiting may not import ads).
  app.use("/api/public/careers", publicCareersRouter({ recipientsFor: leadRecipientsFor }));
  // A driver's safety-training link (D-TR2): the token is the credential. A film page reports progress every ten seconds
  // and a quiz posts one answer at a time, so 120 a minute per address covers several drivers sharing a truck stop's
  // Wi-Fi and still bounds a guessing run, which 144 random bits make pointless anyway. Same one-line rule as above.
  app.use("/api/public/training", rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: "draft-7", legacyHeaders: false }));
  app.use("/api/public/training", publicTrainingRouter());
  // The driver's signed consent form (ORC-CN1, D-ORC80): one page load and one signature per driver, so 30 a minute per
  // address is generous and still bounds a guessing run, which 144 random bits make pointless anyway. Same one-line rule.
  app.use("/api/public/driver-consent", rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: "draft-7", legacyHeaders: false }));
  app.use("/api/public/driver-consent", publicDriverConsentRouter({ carrierName }));
}

/** The P5 finance sections — split out of createApp at the 200-line function budget. The
 *  routeAuth/routeGates detectors read app.ts SOURCE for `app.use("/api/…", …Router())` lines,
 *  so the mounts keep that exact shape here. */
function mountFinanceRouters(app: express.Express): void {
  app.use("/api/accounting", accountingRouter());
  app.use("/api/billing", billingRouter());
  app.use("/api/maintenance", maintenanceRouter());
  /**
   * D-INV7's one resolve endpoint. It sits OUTSIDE the maintenance module because §2.10 makes it
   * product-wide — a future `document` or `invite` kind belongs to other sections — and it is
   * mounted here beside the module whose two kinds are the only ones registered today.
   */
  app.use("/api/tags", tagsRouter());
}

/**
 * Every `/api/*` router, mounted in one place.
 *
 * Split out of `createApp` at R3c-2, because adding the saved-views router took that function to
 * 201 lines against the 200-line budget (`lint:funcsize`), and the gate's own instruction is to
 * split into an orchestrator plus stage helpers. Squeezing back under by deleting a comment would
 * have left the NEXT router to hit the same wall with no headroom at all.
 *
 * ⚠ The mounts must stay in THIS FILE's source. `routeAuth.test.ts` discovers every mounted router
 * by reading app.ts and matching `app.use("/api/…", …Router())`, and that fitness function is the
 * only thing standing between a new router and a route with no authentication. Moving these lines
 * to another module would make it silently stop covering them.
 */
function mountApiRouters(app: Express, env: Env): void {
  // Deploy truth (ship-pipeline D0.3). Public by design — see routes/version.ts.
  app.use("/api/version", versionRouter());
  // The Stable tier for approved partners (INTEGRATION-API-PLAN D-API12, API-4a): versioned, paged, documented
  // in docs/api/openapi.v1.json. Same requireAuth and section gates as /api; routes/v1.ts says what it adds.
  app.use("/v1", v1Router());
  app.use("/api/invites", invitesRouter());
  // Phase 6: the notification centre. Written for this prefix all along ("Mounted under
  // /api/me/notifications" in its header) but never wired — the whole API was dead code until
  // this line. Mounted in the plain `path, xRouter()` shape every other router uses: the auth
  // fitness test discovers mounts from this file's source, and a mount with middleware spliced in
  // between was invisible to it (the router now applies requireAuth itself). Before /api/me so the
  // longer prefix wins.
  app.use("/api/me/notifications", notificationsRouter());
  app.use("/api/me/alerts", myAlertsRouter()); // what the caller receives of the routed alerts (HOME-TIME D-HT17)
  app.use("/api/alert-routing", alertRoutingRouter({ rosterPhones: readMemberRosterPhones })); // Settings › Notifications: who is told, by which channel (HOME-TIME D-HT15); Q-ORC21's code to a roster phone
  app.use("/api/me/hazmat", meHazmatRouter()); // driver capture surface (M6) — before /api/me so this prefix wins
  app.use("/api/me/second-factor", secondFactorRouter()); // two-step sign-in by emailed code (IA-S1 rev 2): status, send, enter — the one router a token owing its code may call
  app.use("/api/me/sessions", mySessionsRouter()); // signed-in devices, the caller's own (IA-S3) — before /api/me so this prefix wins
  app.use("/api/me/devices", myDevicesRouter()); // devices remembered past sign-out, the caller's own (IA-S6) — before /api/me so this prefix wins
  app.use("/api/me", meRouter({ recipientsFor: leadRecipientsFor })); // driver self-view: profile, loads, score, shift/duty (sub-paths of /api/me)
  app.use("/api/messages", messagesRouter()); // driver ↔ dispatch messaging
  app.use("/api/chat", chatRouters()); // office chat (OFFICE-CHAT-PLAN CH1b) and, at /compliance, its console (CHA2)
  app.use("/api/members", membersRouter());
  // An admin emails a member a reset link (D-PWR8) — step-up gated, never returns the link.
  app.use("/api/members", memberPasswordResetRouter());
  // Signed-in devices of anybody in the company (IA-S3): admin-only inside the router, ending one is step-up gated.
  app.use("/api/members", memberSessionsRouter());
  // Devices remembered for a member, with every address (IA-S6, Q-IA17): admin-only inside the router, read only.
  app.use("/api/members", memberDevicesRouter());
  // The per-org permission overrides (D-PERM1). Admin-only inside the router; every write audits.
  app.use("/api/section-access", sectionAccessRouter());
  app.use("/api/api-keys", apiKeysRouter()); // Settings › API access (INTEGRATION-API-PLAN API-2b)
  app.use("/api/surface-access", surfaceAccessRouter());
  app.use("/api/role-permissions", rolePermissionsRouter());
  // SP10 (Q-SET10): who has access, per screen and section, and the audited access-review CSV.
  app.use("/api/access-review", accessReviewRouter());
  // A bookmark belonging to the caller — no role gate; see the router's header.
  app.use("/api/saved-views", savedViewsRouter());
  // SP2 (SETTINGS-PERMISSIONS-PLAN.md): Organization and Notifications save here, each on its own screen.
  app.use("/api/org-settings", orgSettingsRouter());
  // The caller's own Dashboard arrangement (LM10, D-DW3). A preference, not a permission, so it sits
  // beside saved views rather than beside the two access routers above: no role gate, no audit row.
  app.use("/api/dashboard-layout", dashboardLayoutRouter());
  // Screens opened per role and day, no person attached (X1, 0435); same no-gate shape as the layout.
  app.use("/api/page-views", pageViewsRouter());
  // The fleet Dashboard's own figures (queue item 5 step 3), beside the arrangement above: ten
  // browser reads become one call. Mounted AFTER the longer prefix, the /api/me precedent.
  app.use("/api/dashboard", dashboardRouter());
  app.use("/api/briefings", briefingsRouter()); // OPERATIONS-ORCHESTRATOR-PLAN ORC-R1: the caller's own briefings
  app.use("/api/briefing-settings", briefingSendingRouter()); // whether each briefing is sent, on Settings › Notifications (0727)
  app.use("/api/auth", authRouter()); // PUBLIC driver-login exchange (its own throttles + uniform errors)
  // Step-up password re-verification (audit P0-4). Behind requireAuth internally; shares the
  // /api/auth strictLimiter above, which is the right budget for a password oracle.
  app.use("/api/auth", authStepUpRouter());
  app.use("/api/roster/drivers", rosterDriversRouter()); // admin-owned driver master data + app enrollment
  app.use("/api/recruitment", recruitmentRouter()); // applicants, releases, PSP records, and the hire
  // ⚠ ORDER IS LOAD-BEARING between these two. `rosterCredentialsRouter` carries a ROUTER-LEVEL
  // `requireRole("admin", "fleet_manager")` (credentials.ts:48), and an Express sub-router's `use`
  // middleware runs for EVERY request that reaches its mount path — including ones matching none of
  // its routes. Mounted first, it 403s a recruiter's archive request before the archive router is
  // ever consulted. Archiving must therefore be mounted ABOVE it. Caught by
  // `archive.test.ts`'s "passes the door for recruiter", which failed for exactly this reason.
  app.use("/api/roster/drivers", rosterArchiveRouter()); // archive/un-archive a roster row (0235)
  // Mounted above credentials for the same reason archive is — see the note there.
  app.use("/api/roster/drivers", rosterSevenDayRouter()); // §395.8(j)(2) statements (0236)
  app.use("/api/roster/drivers", rosterCredentialsRouter()); // company-issued app logins (DC4)
  app.use("/api/notes", unitNotesRouter()); // notes on drivers, trucks, trailers — office-wide (UNIT-NOTES D-UN4)
  app.use("/api/roster/home-time", rosterHomeTimeRouter()); // a driver's home time and return, marked by dispatch (HOME-TIME D-HT7)
  app.use("/api/tolls", tollsRouter()); // toll tags on trucks, gated on equipment (TOLLS-PER-TRUCK-PLAN TL2)
  // Safety → Training (SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS): gated safety + the training module. Applicants are texted by
  // recruiting's texter on their own number (D-TR11); everybody else on messaging's driver-operations line (D-TR19).
  // ORC-CN0 (Q-ORC45 (a)): a driver's consent to texts and automated calls, recorded from the driver's page. The
  // script names the carrier, so its name is handed in (messaging may not import org).
  // Training's "they agreed to texts" also writes the driver's texts grant (audit 2026-12-04 SHOULD-FIX): the line
  // it hands training records the consent with the words the verbal button stores, then agrees the number.
  const scriptOf = async (admin: SupabaseClient, orgId: string) => ({ carrier: await carrierName(admin, orgId), siteHost: siteHostOf(env.WEB_APP_URL) });
  app.use("/api/training", trainingRouter({ texter: { applicants: applicantTrainingTexter, drivers: trainingDriverLine(driverLineTexter(driverLineZones), scriptOf) } }));
  app.use("/api/driver-consent", driverConsentRouter({ texter: driverLineTexter(driverLineZones), carrierName }));
  app.use("/api/lumper-cases", lumperCasesRouter()); // every load where we paid a lumper, and whether the revised RC is on file (LUMPER-REVISED-RC LRC3)
  app.use("/api/lumper-reminders/settings", lumperReminderSettingsRouter()); // the daily reminder's switch, on Settings › Notifications (LRC4, D-LRC9)
  app.use("/api/broker-mail", brokerMailRouter()); // the Broker mail page and Settings › Broker mail (BROKER-MAIL-READER-PLAN P2)
  app.use("/api/ops", opsSettingsRouter(env)); // the orchestrator's settings, promotion and confirmations (OPERATIONS-ORCHESTRATOR-PLAN ORC-K4b)
  app.use("/api/follow-ups", followUpsRouter({ playbooks: () => opsPlaybooks(env).map((p) => p.contract) })); // the follow-up desks (WARNING-DESK-PLAN WD4, D-ORC41: maintenance, safety, route) and Settings › Follow-up rules; the playbooks' hold words for the drawer (ORC-C4)
  app.use("/api/breakdowns", breakdownsRouter()); // the breakdown case (REPAIR-SEARCH-PLAN RS5b, D-IRS2); module roadrepair, off by default
  app.use("/api/repair-shops", repairShopsRouter()); // what a call learned about a shop (REPAIR-SEARCH-PLAN §7.4, audit Q3); module roadrepair, off by default
  app.use("/api/transactions", transactionsRouter());
  app.use("/api/anomalies", anomaliesRouter());
  app.use("/api/card-fraud-incidents", cardFraudIncidentsRouter());
  app.use("/api/reports", reportsRouter());
  app.use("/api/ifta", iftaRouter());
  mountFinanceRouters(app);
  app.use("/api/audit", auditRouter());
  mountEfsSoapIntegrationGuard(app, env);
  app.use("/api/integrations", integrationsRouter());
  // Same base, its own file: routes/integrations.ts is pinned at 831 lines by lint:filesize.
  app.use("/api/integrations", tmsRosterMasterRouter());
  app.use("/api/fueling", fuelingRouter());
  // Reads, then writes, then the two admin-only diagnostics. Four routers on one prefix (the
  // rosterDriversRouter precedent), each starting with its own `router.use(requireAuth)` so
  // routeAuth.test.ts discovers "the mounted /api routers" from this line and fails CI if any one forgets it.
  // The write router is mounted after the read one so its `cardWriteLimit()` only ever sees the paths
  // it is meant to meter — a GET never touches the durable counter.
  // ⚠ ONE LINE, deliberately: routeAuth.test.ts discovers mounts with `app\.use\("(\/api\/…)"…Router\(\)\)`
  // and cannot see a call broken across lines. A mount it cannot see is a router whose `requireAuth`
  // nothing checks — the single failure that fitness function exists to make impossible.
  // ⚠ SETTINGS FIRST. fuelCardsRouter declares `GET /:id`, which matches the literal path "settings"
  // and would answer 404 for a card id that was never a card id. Order is the fix; a test asserts it.
  // fuelCardCapabilityRouter is the generated one and serves EVERY card write, one route per
  // capability in the registry (Step 3.7 deleted the hand-written control router; its history read
  // moved into fuelCardsRouter, where a GET belongs).
  // ⚠ fuelCardUnitMileageRouter joins settings AHEAD of fuelCardsRouter, for the same reason:
  // `GET /:id` matches the literal path "unit-mileage" and would answer 404 for a card id that
  // never was one. Its POST is safe anywhere, but the pair belongs together.
  app.use("/api/fuel-cards", fuelCardSettingsRouter(), fuelCardUnitMileageRouter(), fuelCardsRouter(), fuelCardCapabilityRouter(env), fuelCardProbeRouter(), fuelCardWriteProbeRouter(), fuelCardExperimentsRouter(), fuelCardEchoScanRouter(), fuelCardConfigScanRouter(), fuelCardProveRouter(), fuelCardRestoreRouter(), fuelCardPromoteRouter(), fuelCardInventoryRouter());
  app.use("/api/ai", aiRouter());
  app.use("/api/jobs", jobsRouter());
  app.use("/api/dispatch", dispatchRouter()); // was defined but unmounted on main — wired here
  app.use("/api/livemap", liveMapRouter()); // the dispatcher's board (LM6) — gated dispatch:view
  app.use("/api/idle", idleRouter()); // the idle cost basis (Q9) — gated safety:view
  // ads module guard: settings, kill switch, spend approvals (ADS A5); campaigns made from recruiting's briefs (S1b, D-AD17).
  app.use("/api/ads", adsRouter({ briefSourcesFor: (admin) => [recruitingBriefSource(admin)], leadSourcesFor: recruitingLeadSources }));
  // Med-Stop program view (MEDSTOP MS1) — gated safety:view. A pre-employment order fills the hiring step's
  // appointment through recruiting's writer, and a closed one retires it (MSO1/MSO2) — handed in here because
  // medstop may not import recruiting.
  app.use("/api/drug-alcohol", drugAlcoholRouter({ fillOrderedAppointment: recordOrderedDrugTest, releaseOrderedAppointment: releaseOrderedDrugTest }));
  app.use("/api/roadside-inspections", roadsideInspectionsRouter()); // the inspections list + Roadside card (Q-FM7) — gated safety:view
  mountPublic(app); // M7 hazmat calculator + H5 application intake — both unauthenticated
  app.use("/api/hazmat", hazmatRouter());
  app.use("/api/documents", documentsRouter()); // the document reader (DOCUMENT-READER-PLAN Step 1.6b)
  app.use("/api/compliance", complianceRouter()); // temporal compliance master data — certifications feed the §5 gate (M1)
  app.use("/api/driver-app", driverAppSettingsRouter()); // dashboard control plane for the driver app (Phase 5, D-PM6)
  // A receiver that fails closed is indistinguishable from one nobody is calling — both are silence.
  // Say it at boot instead of leaving it to be measured six months later (SAMSARA-COLLECTION-PLAN S1).
  const samsaraWebhookWarning = samsaraWebhookBootWarning(env);
  if (samsaraWebhookWarning) console.warn(samsaraWebhookWarning);
  const metaWebhookWarning = metaWebhookBootWarning(env);
  if (metaWebhookWarning) console.warn(metaWebhookWarning);
  const stepUpWarning = stepUpBootWarning(env); // Q-AD41 (b): a deploy that cannot do "Confirm it's you" says so here
  if (stepUpWarning) console.warn(stepUpWarning);
  // Tenstreet's application posts (TS3): the URL secret + Company ID; its own text/xml parser, before the JSON one.
  const tenstreetWarning = tenstreetBootWarning(env);
  if (tenstreetWarning) console.warn(tenstreetWarning);
  const turnstileWarning = turnstileBootWarning(env); // the careers page's robot check (APPLY-PAGE-PLAN D-AP6)
  if (turnstileWarning) console.warn(turnstileWarning);
  app.use(TENSTREET_WEBHOOK_PATH, tenstreetWebhookRouter({ kick: (e, admin, n) => drainKindNow(e, admin, "tenstreet_post_process", n) }));
  app.use(META_WEBHOOK_PATH, metaWebhookRouter({ kick: (e, admin, n) => drainKindNow(e, admin, "ads_lead_fetch", n) })); // Meta leadgen (ads B4b): X-Hub-Signature-256; no user auth
  app.use("/api/webhooks", webhooksRouter()); // provider-signed; no user auth
}

/**
 * Build the Express app. Factory with no side effects so tests can construct it freely and inject
 * app.locals.verifyToken to bypass real JWKS verification.
 */
export function createApp(env: Env): Express {
  const app = express();
  setAppLocals(app, { env });
  registerAllHandlers(); // queue handlers available for dispatchJob (both execution modes)
  registerTagResolvers(); // D-INV7's kind → resolver map, on the queue registry's model
  app.set("trust proxy", 1); // Railway runs behind a proxy

  /**
   * ⚠ FIRST, ABOVE EVERY LIMITER AND EVERY ROUTER. A limiter that refuses a request answers it and
   * returns, so a metrics middleware mounted below one counts none of the refusals — and counting
   * 429s is most of why C7 exists, since C1 shipped only because nobody could see them.
   *
   * Pinned by "counts a refusal, which is the thing nobody could see", which fails along with three
   * others when this line is moved below `mountApiRouters`. That test's own comment records the one
   * ordering it does not separately hold, and why.
   */
  app.use(requestMetrics());
  app.use(requestId()); // AIN-0: before every limiter too, so a refused request also carries one
  app.use(securityMiddleware(env));
  app.use(cors({ origin: env.ALLOWED_ORIGINS, credentials: true }));
  mountCompression(app);

  // TMS agent ingest — token-authenticated (NOT a browser/user), so it's mounted BEFORE the global 1 MB JSON
  // parser: it brings its own larger body parser (≤1000-row batches) and must not inherit the browser API's
  // rules. Its own rate limiter guards against abuse / token-guessing. It still 401s unauthenticated requests,
  // so the route-auth fitness test covers it like any other router.
  const ingestLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 300,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  });
  app.use("/api/tms", ingestLimiter);
  app.use("/api/tms", tmsIngestRouter());
  app.use("/api/print-station", printStationRouter()); // own limiter + parser, ahead of the per-address budget (printStation.ts)
  mountGeneralRateLimits(app);

  mountBodyParsers(app);

  const strictLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 30,
    standardHeaders: "draft-7",
    legacyHeaders: false,
  });
  const fuelCardVendorLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: 30,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: skipFuelCardVendorRateLimit,
    // Step 5.6: the bucket is the ORG whose EFS account the budget protects, never the caller's IP.
    keyGenerator: fuelCardVendorRateLimitKey,
  });
  // M7: the public calculator is unauthenticated → its own tighter limiter on the abuse surface.
  // ⚠ A0b: it no longer covers the applicant's link. This was argued and sized when the hazmat
  // calculator was the only thing under `/api/public`; the application was mounted beside it later
  // and inherited 60-per-address, which three applicants signing in one office (D-HM9 step 13)
  // exceed on the packet alone. That prefix carries its own two buckets now — see
  // `middleware/applicationLimits.ts`, which owns the argument — and `apiAddressCeiling` still sits
  // over all of it.
  const calcLimiter = rateLimit({
    windowMs: 60_000,
    limit: 60,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    skip: isApplicationLink,
  });
  app.use("/api/invites", strictLimiter);
  app.use("/api/auth", strictLimiter); // public login exchange — worst-case abuse target
  app.use("/api/reports", strictLimiter);
  // Ahead of the strict budget: office links, not a vendor or credential (mcleod/routes/dispatchLinks.ts).
  app.use("/api/integrations", dispatchLinksRouter());
  app.use("/api/integrations", strictLimiter);
  mountFuelCardPrefix(app, env, fuelCardVendorLimiter);
  app.use("/api/ai", assistantLimiter()); // per person, not per office (apiRateLimit.ts)
  app.use("/api/public", calcLimiter); // M7 public calculator — unauthenticated, tighter limit

  mountHealthz(app, env);
  // The principal the web bootstraps from, with its screen entitlements: routes/mePrincipal.ts.
  app.get("/api/me", requireAuth, mePrincipalHandler(env));

  mountApiRouters(app, env);

  mountWebSpa(app, env);

  // Sentry captures unhandled route errors here (no-op unless SENTRY_DSN is set), before our own
  // handler formats the client response. Must be after all routes, before the error responder.
  Sentry.setupExpressErrorHandler(app);

  // Structured error handler — never echo upstream errors verbatim (audit L8).
  app.use(errorResponder);

  return app;
}
