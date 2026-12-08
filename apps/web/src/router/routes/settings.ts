import type { RouteRecordRaw } from "vue-router";

/**
 * Settings, and the org-level configuration that lives under it.
 *
 * Every route here is a surface in `surfaceCatalogue.ts` since SP1 (SETTINGS-PERMISSIONS-PLAN.md),
 * and the guard in `../index.ts` reads its gate from there. `requiresAdmin` stays only on the four
 * screens Q-SET1 keeps admin-only — Users, Permissions, Card control, EFS integration — where the
 * catalogue's `ADMIN` gate says the same; the rest are permissions an admin can give per role or
 * per person, and start off for everyone who could not open them before (Q-SET2).
 */
export const settingsRoutes: RouteRecordRaw[] = [
  {
    // Whose McLeod fleet is whose (DISPATCH-BOARD-PLAN DB2). No section meta: `admin.settings.mcleod-fleets`
    // in the surface catalogue says `settings: view`, and the guard reads it from there.
    path: "/settings/mcleod-fleets",
    name: "mcleod-fleets-settings",
    component: () => import("@/pages/McleodFleetsSettingsPage.vue"),
    meta: { requiresAuth: true, title: "McLeod fleets", parent: "/settings" },
  },
  {
    path: "/settings/card-control",
    name: "card-control-settings",
    component: () => import("@/pages/CardControlSettingsPage.vue"),
    // Admin only: this page decides whether this company may change fuel cards at all, and running
    // the check sends a real setCardV2 to a real card.
    meta: { requiresAuth: true, requiresAdmin: true, title: "Card control", parent: "/settings" },
  },
  {
    // Which Samsara warnings open a follow-up, at the Nth time (WARNING-DESK-PLAN D-WD10). The catalogue's ADMIN
    // gate decides it (owner ruling 2026-11-26: only an admin sets the rules); the guard reads it from there.
    path: "/settings/follow-up-rules",
    name: "follow-up-rules-settings",
    component: () => import("@/pages/FollowUpRulesSettingsPage.vue"),
    meta: { requiresAuth: true, title: "Follow-up rules", parent: "/settings" },
  },
  {
    // Automations: the Automations card (Q-ORC36, ORC-R5b), and one worker's switch, trucks and limits
    // (OPERATIONS-ORCHESTRATOR-PLAN D-ORC50, ORC-R2b). The catalogue's ADMIN gate decides it (Q-ORC7); the API's is `ops.playbooks`.
    path: "/settings/operations",
    name: "operations-settings",
    component: () => import("@/pages/OperationsSettingsPage.vue"),
    meta: { requiresAuth: true, title: "Automations", parent: "/settings" },
  },
  {
    // Tokens for approved systems and companies (INTEGRATION-API-PLAN D-API17–D-API20). No section meta:
    // `admin.settings.api` in the surface catalogue says STAFF + the `api_access` module.
    path: "/settings/api",
    name: "api-access-settings",
    component: () => import("@/pages/ApiAccessSettingsPage.vue"),
    meta: { requiresAuth: true, title: "API access", parent: "/settings" },
  },

  {
    // Mail reading (Broker mail until RW-M2): whose Outlook is read and why not, who is left out, the other
    // mailboxes an admin added (repair bills, 0738), the answer-by time (BROKER-MAIL-READER-PLAN P2). The catalogue's ADMIN gate decides it (Q-BM9); the guard reads it from there.
    path: "/settings/broker-mail",
    name: "broker-mail-settings",
    component: () => import("@/pages/BrokerMailSettingsPage.vue"),
    meta: { requiresAuth: true, title: "Mail reading", parent: "/settings" },
  },
  {
    /**
     * No section meta, and that is not an omission (S2). `admin.settings` in the surface catalogue
     * says `settings: view`, and the guard reads it — one home for the fact instead of two.
     *
     * The two-homes version of this route is the reason S2 exists. It asked `manage` while the
     * sidebar offered it on `view`, and `auditor` is the only role holding `settings: "view"`
     * without `manage`, so an auditor saw a Settings entry that bounced them to the dashboard — a
     * menu item that never worked for the one role it was added for (Q-SURF5, fixed 2026-09-02).
     * `auth.ts` says the page was meant to be reachable by them: "the audit log card is on this
     * page and a read-only reviewer is its reader".
     */
    path: "/settings",
    name: "settings",
    component: () => import("@/pages/SettingsPage.vue"),
    meta: { requiresAuth: true, title: "Settings" },
  },
  {
    path: "/settings/users",
    name: "users",
    component: () => import("@/pages/SettingsUsersPage.vue"),
    meta: { requiresAuth: true, requiresAdmin: true, title: "Users", parent: "/settings" },
  },
  {
    // EDITABLE-PERMISSIONS-PLAN.md P0. The matrix existed only as a collapsed panel at the foot of
    // /settings/users — no route, no nav entry, no title — which is why the owner reported the
    // product as having no permissions page at all. `requiresAdmin` matches Users: who may see
    // whom, and with what access, is org administration.
    path: "/settings/permissions",
    name: "permissions",
    component: () => import("@/pages/SettingsPermissionsPage.vue"),
    meta: { requiresAuth: true, requiresAdmin: true, title: "Permissions", parent: "/settings" },
  },
  {
    // R1 (APPLICATION-FLOW-V2-PLAN.md, Q-AW42): the carrier's Representatives and road-test examiners.
    // No section meta: `admin.recruiting` in the surface catalogue says `recruitment: view`, and the
    // guard reads it — so a recruiter, who holds `settings: none`, still reaches it by URL. It lives
    // under Settings (a card there, no sidebar entry — owner's ruling 2026-09-28), so its crumb is
    // Settings like its neighbours'.
    path: "/settings/recruiting",
    name: "recruiting-settings",
    component: () => import("@/pages/SettingsRecruitingPage.vue"),
    meta: { requiresAuth: true, title: "Recruiting", parent: "/settings" },
  },
  // Settings › Ads control moved to the Ads workspace's Settings tab (Q-APX18 (a)); route and redirect in `ads.ts`.

  {
    path: "/settings/thresholds",
    name: "thresholds",
    component: () => import("@/pages/ThresholdsPage.vue"),
    meta: {
      requiresAuth: true,
      title: "Anomaly Thresholds",
      parent: "/settings",
    },
  },
  {
    path: "/settings/driver-performance",
    name: "driver-performance-settings",
    component: () => import("@/pages/DriverPerformanceSettingsPage.vue"),
    meta: {
      requiresAuth: true,
      title: "Driver performance",
      parent: "/settings",
    },
  },
  {
    // Driver-app control plane (hardening plan Phase 5, D-PM6). `roster` and not `settings`: this
    // console decides what DRIVERS see. The catalogue gates the screen on `roster: manage`, and its
    // API half (driverAppSettings.ts) asks the same question with `requireSection("roster")` for the
    // org settings and the closure queue — the ORG's matrix, not the shipped one. The per-driver
    // exceptions tab writes through `requireSection("dispatch")` instead, a separate section (SP5
    // corrected this comment, which named `rolesThatManage("roster")` and "admin + fleet_manager").
    path: "/settings/driver-app",
    name: "driver-app-settings",
    component: () => import("@/pages/DriverAppSettingsPage.vue"),
    meta: { requiresAuth: true, title: "Driver App", parent: "/settings" },
  },
  {
    path: "/settings/fuel-planning",
    name: "fuel-planning-settings",
    component: () => import("@/pages/FuelPlanningSettingsPage.vue"),
    meta: {
      requiresAuth: true,
      title: "Planned Fueling",
      parent: "/settings",
    },
  },
  {
    path: "/settings/data",
    name: "data-sync",
    component: () => import("@/pages/DataSyncPage.vue"),
    meta: { requiresAuth: true, title: "Data & Sync", parent: "/settings" },
  },
  {
    path: "/settings/efs-soap",
    name: "efs-soap",
    component: () => import("@/pages/EfsSoapPage.vue"),
    meta: {
      requiresAuth: true,
      requiresAdmin: true,
      title: "EFS Integration",
      parent: "/settings",
    },
  },
  {
    path: "/settings/medstop",
    name: "medstop-settings",
    component: () => import("@/pages/MedstopSettingsPage.vue"),
    meta: {
      requiresAuth: true,
      requiresAdmin: true,
      title: "Med-Stop Integration",
      parent: "/settings",
    },
  },
  {
    path: "/settings/fleetpal",
    name: "fleetpal-settings",
    component: () => import("@/pages/FleetpalSettingsPage.vue"),
    meta: {
      requiresAuth: true,
      requiresAdmin: true,
      title: "FleetPal Integration",
      parent: "/settings",
    },
  },
  {
    // DQ-INTO-DRIVERS-PLAN DD3. No section meta: `safety.carrier-records` in the surface catalogue
    // carries the gate, and the guard reads it from there.
    path: "/settings/carrier-records",
    name: "carrier-records",
    component: () => import("@/pages/CarrierRecordsSettingsPage.vue"),
    meta: { requiresAuth: true, title: "Carrier records", parent: "/settings" },
  },
  {
    path: "/settings/org",
    name: "org-settings",
    component: () => import("@/pages/OrgSettingsPage.vue"),
    meta: { requiresAuth: true, title: "Organization", parent: "/settings" },
  },
  {
    path: "/settings/notifications",
    name: "notifications",
    component: () => import("@/pages/NotificationsPage.vue"),
    meta: { requiresAuth: true, title: "Notifications", parent: "/settings" },
  },
  {
    path: "/settings/audit",
    name: "audit",
    component: () => import("@/pages/AuditPage.vue"),
    meta: {
      requiresAuth: true,
      title: "Audit Log",
      parent: "/settings",
    },
  },
  {
    // Office chat's compliance console (OFFICE-CHAT-PLAN CHA2): the one place another person's
    // messages can be read, behind the `chat.compliance` grant, step-up and a recorded reason.
    path: "/settings/chat-compliance",
    name: "chat-compliance",
    component: () => import("@/pages/ChatCompliancePage.vue"),
    meta: { requiresAuth: true, title: "Chat compliance", parent: "/settings" },
  },
  {
    // Office chat teams (OFFICE-CHAT-PLAN CH5b, D-CHAT21): every team of the organisation, behind the
    // `chat.teams` grant — which, unlike the other Settings screens, any office role can be given.
    path: "/settings/chat-teams",
    name: "chat-teams",
    component: () => import("@/pages/ChatTeamsPage.vue"),
    meta: { requiresAuth: true, title: "Chat teams", parent: "/settings" },
  },
];
