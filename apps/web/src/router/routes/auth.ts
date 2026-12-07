import type { RouteRecordRaw } from "vue-router";

/**
 * Signing in, and the three surfaces reachable without an account.
 *
 * Everything here is `public: true` or `allowNoOrg: true`, which is the whole reason the area is
 * its own file: these are the records the guard in `../index.ts` reads before a session exists, and
 * a mistake in one of them is reachable by anyone on the internet.
 */
export const authRoutes: RouteRecordRaw[] = [
  // Auth (public / no-org) pages — rendered in the centered AuthLayout.
  {
    path: "/login",
    name: "login",
    component: () => import("@/pages/auth/LoginPage.vue"),
    meta: { public: true, layout: "auth" },
  },
  /**
   * M7 — free public placard calculator (unauthenticated, indexable; its own layout).
   *
   * `brand` names the mark the public header carries. It is set HERE and nowhere else: P3 put three
   * legal documents into the same layout, and those are published by the company rather than by the
   * hazmat module, so the layout defaults to the platform's name and this page opts into the
   * module's. Before P3 the name was a literal in `PublicLayout.vue`, which was correct only while
   * this was the sole page in it.
   */
  {
    path: "/placard-calculator",
    name: "public-placard-calculator",
    component: () => import("@/pages/PublicPlacardCalculatorPage.vue"),
    meta: { public: true, layout: "public", title: "Free DOT Placard Calculator", brand: "HazmatGuard" },
  },
  /**
   * H5b — the applicant's own form. Unauthenticated by necessity: they fill it in before they are
   * anyone, from an emailed link whose token IS the access control. `public: true` so the guard lets
   * them through without a session, and `noindex` because an application link is not a page for
   * crawlers even though a crawler could never hold a valid token.
   */
  {
    path: "/apply/:token",
    name: "driver-application",
    // The door: the application's own page, or the documents-only link's (`ApplyDoorPage`, Q-AM19).
    component: () => import("@/pages/ApplyDoorPage.vue"),
    meta: { public: true, outsideLink: true, layout: "apply", title: "Driver application", noindex: true },
  },
  /**
   * HW8a (0539): the orientation videos the office sent, on the application link's own token — the
   * token is the access control here exactly as on the form above, so the same meta.
   */
  {
    path: "/apply/:token/videos",
    name: "driver-application-videos",
    component: () => import("@/pages/ApplyVideosPage.vue"),
    meta: { public: true, outsideLink: true, layout: "apply", title: "Orientation videos", noindex: true },
  },
  /**
   * ORC-CN1 (D-ORC80): a driver's signed consent form to texts and automated calls, from a link the office hands
   * them. The token is the access control, exactly as on the application link above, so the same meta.
   */
  {
    path: "/consent/:token",
    name: "driver-consent-form",
    component: () => import("@/pages/DriverConsentFormPage.vue"),
    meta: { public: true, outsideLink: true, layout: "apply", title: "Texts and calls", noindex: true },
  },
  /**
   * The invited user's landing page. `public: true` since 2026-09-02, and that is the fix rather
   * than a side effect of one: it was `requiresAuth: true`, so the guard above converted EVERY way
   * an invite link can fail — spent by a mail scanner, expired, or simply carrying a `token_hash`
   * the client had not redeemed yet — into a silent redirect to /login. The page's own "link
   * expired" branch could never render, because the guard ran first.
   *
   * Nothing is exposed by making it public. Since 2026-09-04 the page holds no GoTrue credential at
   * all: the link carries the invitation's own token, the page READS it through
   * `POST /api/public/invites/lookup` and spends it only with a password through
   * `POST /api/public/invites/redeem`, and the API creates the login and the membership before the
   * page signs in. The session that sign-in produces already carries the org and role.
   *
   * `allowNoOrg` stays for the moment between sign-in and navigation, when the store may still hold
   * a session whose claims it has not yet read.
   */
  /**
   * Two-step sign-in (IA-S1 rev 2): the emailed code. NOT public — it needs the session
   * whose second step it is — and in the auth layout, not the shell: a session that owes its code is refused
   * by every API route the shell calls. The guard in `index.ts` holds such a session on this page.
   */
  {
    path: "/two-step",
    name: "two-step",
    component: () => import("@/pages/auth/TwoStepPage.vue"),
    meta: { layout: "auth", title: "Two-step sign-in" },
  },
  /**
   * A fourth device (IA-S6, Q-IA14 (b)): the person's devices, to sign one out and continue here. NOT public — it
   * needs the session that was stopped — and in the auth layout, because that session is refused by every API
   * route the shell calls. `lib/api.ts` brings any page here on the API's 403 `device_limit`.
   */
  {
    path: "/too-many-devices",
    name: "too-many-devices",
    component: () => import("@/pages/auth/TooManyDevicesPage.vue"),
    meta: { layout: "auth", title: "Too many devices" },
  },
  {
    path: "/accept-invite",
    name: "accept-invite",
    component: () => import("@/pages/auth/AcceptInvitePage.vue"),
    meta: { public: true, allowNoOrg: true, layout: "auth" },
  },
  /**
   * "Forgot password?" and the page its emailed link lands on (0363, PASSWORD-RESET-PLAN.md).
   * `public: true` because the person cannot sign in — that is why they are here. Neither page holds
   * a credential of its own: the first asks the API to email a link and says the same thing whatever
   * the address, the second READS the link on load and spends it only with a new password, exactly
   * as `/accept-invite` does. `allowNoOrg` on the second for the moment between its sign-in and the
   * navigation, the invite page's reason.
   */
  {
    path: "/forgot-password",
    name: "forgot-password",
    component: () => import("@/pages/auth/ForgotPasswordPage.vue"),
    meta: { public: true, layout: "auth", noindex: true },
  },
  {
    path: "/reset-password",
    name: "reset-password",
    component: () => import("@/pages/auth/ResetPasswordPage.vue"),
    meta: { public: true, allowNoOrg: true, layout: "auth", noindex: true },
  },
  {
    path: "/pending",
    name: "pending",
    component: () => import("@/pages/auth/PendingPage.vue"),
    meta: { requiresAuth: true, allowNoOrg: true, layout: "auth" },
  },
  {
    // Drivers are redirected here — they use the Driver app, not the web dashboard.
    path: "/use-the-app",
    name: "driver-app",
    component: () => import("@/pages/auth/DriverAppRedirectPage.vue"),
    meta: { requiresAuth: true, layout: "auth" },
  },
];
