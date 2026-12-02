import type { RouteRecordRaw } from "vue-router";

/**
 * The developer portal (INTEGRATION-API-PLAN API-5, D-API15) — a fourth meaning of "public", so its
 * own area file for `legal.ts`'s reason: not the front door (`auth.ts`), not a store-required document
 * (`legal.ts`), not a carrier's openings (`careers.ts`). It is the page a partner's developer reads
 * before they hold anything, so it needs no session and is DELIBERATELY indexable — a partner finds an
 * API by searching for it. It reads nothing from the server: the reference is built from the shared
 * contracts in the browser.
 */
export const developerRoutes: RouteRecordRaw[] = [
  {
    path: "/developers",
    name: "developers",
    component: () => import("@/pages/DevelopersPage.vue"),
    meta: { public: true, layout: "public", title: "Developers" },
  },
];
