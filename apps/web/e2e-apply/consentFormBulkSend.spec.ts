import { expect, test, type Page } from "@playwright/test";
import type { ComplianceOverviewResponse, DriverConsentBulkPlan, DriverConsentBulkResult, DriverSentPapersResponse, RosterFreshness, RosterHeld, UnitNoteSummary } from "@silvicom/shared";
import { ORIGIN } from "./stubApi";

/**
 * "Send consent forms" on the driver list (ORC-CN1b; D-ORC80, the owner: "send the link to ALL drivers to sign, like
 * the applicant signing"). An admin opens it from the list's header, sees the count and the drivers it will skip
 * before anything is sent, sends, and sees what went. Built, in Chromium, against a stubbed API (raw JSON, typed
 * against the shared contracts); an admin's session, which the app only decodes.
 */
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
const ACCESS = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: "u-admin", email: "admin@e2e.test", org_id: "org-e2e", user_role: "admin", exp })}.e2e`;
const SESSION = {
  access_token: ACCESS, refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
  user: { id: "u-admin", email: "admin@e2e.test", aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
};

const PLAN: DriverConsentBulkPlan = {
  toSend: [{ driverId: "d-amy", name: "Amy Able" }, { driverId: "d-fay", name: "Fay Fox" }],
  withoutEmail: [{ driverId: "d-bob", name: "Bob Baker" }],
  withoutPhone: [{ driverId: "d-cal", name: "Cal Cole" }],
  waiting: 1,
  signed: 1,
};
const RESULT: DriverConsentBulkResult = { sent: 2, failed: [], withoutEmail: PLAN.withoutEmail, withoutPhone: PLAN.withoutPhone };

async function stub(page: Page) {
  const sends: string[] = [];
  const unstubbed: string[] = [];
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(SESSION));
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/driver-consent/forms/plan") return route.fulfill({ json: PLAN });
    if (url.pathname === "/api/driver-consent/forms/send-all" && req.method() === "POST") {
      sends.push(url.pathname);
      return route.fulfill({ json: RESULT });
    }
    // The driver list's own reads, empty, in their real shapes (an array where an object is read fails the page).
    const empty: Record<string, unknown> = {
      "/api/compliance/overview": { drivers: [], includesHazmat: false, truncated: false } satisfies ComplianceOverviewResponse,
      "/api/compliance/paper-intake/from-drivers": { items: [] } satisfies DriverSentPapersResponse,
      "/api/integrations/mcleod/roster-freshness": { configured: false, readAt: null, counts: null } satisfies RosterFreshness,
      "/api/integrations/mcleod/roster-held": { at: null, drivers: [] } satisfies RosterHeld,
      "/api/notes/summary": { kinds: {} } satisfies UnitNoteSummary,
      "/api/version": { commit: "e2e", schema: { state: "current" } },
      "/api/me/second-factor": { required: false, satisfied: true, email_hint: null, trusted_until: null },
    };
    // A carrier with Dispatch on: the consent panel and its send are Dispatch's.
    if (url.pathname === "/rest/v1/org_modules") return route.fulfill({ json: ["dispatch"].map((module_key) => ({ module_key, enabled: true, config: {} })) });
    if (url.pathname in empty) return route.fulfill({ json: empty[url.pathname] });
    if (url.pathname === "/api/me") return route.fulfill({ json: { fullName: "E2E Admin", surfaces: {}, permissions: null } });
    if (url.origin === ORIGIN || url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
    unstubbed.push(url.href);
    return route.abort();
  });
  return { sends, unstubbed };
}

test("an admin emails the consent form to every driver who has not signed, after seeing the count and who is skipped", async ({ page }) => {
  const s = await stub(page);
  await page.goto("/drivers");
  // A list action, in the header's secondary verbs: folded behind More on a narrow screen (Q-SM4), inline at a desk.
  const open = page.locator("[data-test='consent-bulk-open']");
  await expect(page.getByRole("heading", { name: "Drivers" })).toBeVisible();
  if (!(await open.isVisible())) await page.locator("[data-test='header-more']").click();
  await open.click();

  const dialog = page.locator("[data-test='consent-bulk']");
  await expect(dialog).toContainText("2 active drivers will get an email");
  await expect(page.locator("[data-test='consent-bulk-no-email']")).toContainText("Bob Baker");
  await expect(page.locator("[data-test='consent-bulk-no-phone']")).toContainText("Cal Cole");
  // Nothing goes until the press.
  expect(s.sends).toEqual([]);

  await page.getByRole("button", { name: "Email 2 drivers" }).click();
  await expect(page.locator("[data-test='consent-bulk-result']")).toContainText("Emailed 2 drivers");
  expect(s.sends).toHaveLength(1);
  expect(s.unstubbed).toEqual([]);
});
