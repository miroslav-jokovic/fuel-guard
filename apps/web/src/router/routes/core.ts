import type { RouteRecordRaw } from "vue-router";
import { tabIsWorkspace } from "@silvicom/shared";

/**
 * The dashboard and the three cross-cutting surfaces that belong to no single area — Ask AI,
 * Reports and Messages each read from several of them.
 */
export const coreRoutes: RouteRecordRaw[] = [

  // App pages (require auth + org membership).
  {
    path: "/",
    name: "dashboard",
    component: () => import("@/pages/DashboardPage.vue"),
    /**
     * D-DR24: this route is a DOCUMENT on most tabs and a WORKSPACE on the one holding the live map,
     * so its outlet is a question about the tab rather than about the route. The answer is the widget
     * catalogue's — `tabIsWorkspace` — and not a list of tab keys written here, which would be the
     * second home for a fact `dashboardWidgets.ts` already states.
     *
     * ⚠ The empty tab is the default tab, and the default tab is per ROLE, so it cannot be answered
     * here. `DashboardPage` writes the resolved tab into `?tab=` as soon as it knows it, which is the
     * same trip that gives a reload its tab back.
     */
    meta: {
      requiresAuth: true,
      title: "Dashboard",
      fullBleed: (route) => tabIsWorkspace(String(route.query?.tab ?? "")),
      // The page backdrop (D-DT18). ⚠ `fullBleed` above and this are not in conflict: `heroPlate`
      // refuses a plate whenever the outlet is edge to edge, so the map tab drops it and the
      // document tabs keep it — one route, both answers, neither restated here.
      hero: "/hero/highway-dawn.webp",
      heroDark: "/hero/highway-night.webp",
    },
  },
  {
    path: "/ask",
    name: "ask",
    component: () => import("@/pages/AskAiPage.vue"),
    meta: { requiresAuth: true, title: "Ask 360" },
  },
  {
    path: "/reports",
    name: "reports",
    component: () => import("@/pages/ReportsPage.vue"),
    meta: { requiresAuth: true, title: "Reports", parent: "/settings" },
  },
  {
    // Dispatch inbox (Phase 7, D-PM4). View access mirrors the nav gate: dispatch section, any
    // view role — participation + the module gate are the real boundary server-side.
    path: "/messages",
    name: "messages",
    component: () => import("@/pages/MessagesPage.vue"),
    meta: { requiresAuth: true, title: "Driver messages" },
  },
  {
    // Office chat (OFFICE-CHAT-PLAN CH2): every office role, the `messages` module; who reads which
    // conversation is participation, answered by /api/chat. `?c=<id>` is the open conversation.
    path: "/chat",
    name: "chat",
    component: () => import("@/pages/ChatPage.vue"),
    // Full bleed since CHAT-REDESIGN-PLAN D-CHATUI1: the rail, the stage and the thread panel fill the
    // outlet under the top bar, as the live map does. Until then the page was a document page whose
    // height was a hand-kept `22rem/18rem` formula, re-measured after every addition, and the log was
    // 302 px of a 900 px window (audit 2026-10-26).
    meta: { requiresAuth: true, title: "Chat", fullBleed: true },
  },
  {
    // Unit notes' wall (UNIT-NOTES-PLAN D-UN13): every note of the carrier, for every office role — the
    // `notes` surface is on for all of them since UN9 (D-UN4, D-UN14).
    path: "/notes",
    name: "notes",
    component: () => import("@/pages/NotesPage.vue"),
    meta: { requiresAuth: true, title: "Notes" },
  },
  {
    // The Operations page (OPERATIONS-ORCHESTRATOR-PLAN D-ORC28, ORC-R2): every automatic check's mode and day, the
    // open cases by colour, the feeds the checks read. Titled "Automation" — the Dashboard already has an Operations tab.
    path: "/operations",
    name: "operations",
    component: () => import("@/pages/OperationsPage.vue"),
    meta: { requiresAuth: true, title: "Automation" },
  },
  {
    // Operations briefings (OPERATIONS-ORCHESTRATOR-PLAN ORC-R1, D-ORC25): the reader's own past briefing
    // emails, as sent. Under /operations because the Operations page (ORC-R2) is its parent when it lands.
    path: "/operations/briefings",
    name: "ops-briefings",
    component: () => import("@/pages/OperationsBriefingsPage.vue"),
    meta: { requiresAuth: true, title: "Briefings", parent: "/operations" },
  },
  {
    // Review (OPERATIONS-ORCHESTRATOR-PLAN D-ORC31, ORC-R2b): a day's sample of an automatic check's decisions,
    // graded by the managers of the section that owns its cases. The API decides who per check (Q-ORC13).
    path: "/operations/review",
    name: "ops-review",
    component: () => import("@/pages/OperationsReviewPage.vue"),
    meta: { requiresAuth: true, title: "Review decisions", parent: "/operations" },
  },
];
