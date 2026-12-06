import { expect, test, type Page } from "@playwright/test";
import type {
  ComplianceOverviewResponse, Driver, DriverDetail, DriverSentPapersResponse, RosterFreshness, RosterHeld, UnitNoteSummary,
} from "@silvicom/shared";
import { ORIGIN } from "./stubApi";

/**
 * The driver's email, built, in Chromium (ORC-EM2; OPERATIONS-ORCHESTRATOR-PLAN D-ORC114–D-ORC116).
 *
 * McLeod's Spouse Name field holds 28 characters, so some addresses arrive cut off ("…@gmail.co"). The office
 * sees the address and where it came from on the driver's page, is warned by the shared rule, can correct it,
 * and finds every driver to fix through the Drivers list's Email filter. At a phone's width and at a desk's.
 *
 * Synthetic addresses only (public repo). `SHOT_DIR` set = also save screenshots for the PR's design check.
 */
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
const ACCESS = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub: "u-admin", email: "admin@e2e.test", org_id: "org-e2e", user_role: "admin", exp })}.e2e`;
const SESSION = {
  access_token: ACCESS, refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
  user: { id: "u-admin", email: "admin@e2e.test", aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
};

const row = (id: string, full_name: string, email: string | null, email_source: Driver["email_source"]): Driver => ({
  id, org_id: "org-e2e", user_id: null, full_name, employee_id: null, phone: "(708) 555-0101", status: "active",
  samsara_driver_id: null, samsara_username: null, current_hos_status: null, current_hos_vehicle: null, current_hos_at: null,
  current_location: null, app_username: null, app_access_enabled: null, created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z", archived_at: null, email, email_source,
});
const DRIVERS = [
  row("d-amy", "Amy Able", "amy.able.driver1975@gmail.co", "mcleod"),
  row("d-bob", "Bob Baker", null, null),
  row("d-cal", "Cal Cole", "cal@example.com", "mcleod"),
  row("d-dee", "Dee Dunn", "dee.dunn@example.org", "manual"),
];
const detail = (d: Driver): DriverDetail => ({
  ...d, cdl_number: null, cdl_expires_at: null, medical_card_expires_at: null, hire_date: null, identity_source: "mcleod",
  first_name: null, middle_name: null, last_name: null, phone_alt: null, date_of_birth: null, termination_date: null,
  address_line1: null, address_line2: null, city: null, state: null, postal_code: null, emergency_contact_name: null,
  emergency_contact_phone: null, emergency_contact_relation: null, cdl_state: null, cdl_class: null, cdl_issued_at: null,
  cdl_restrictions: null, medical_examiner_name: null, medical_registry_number: null, pay_type: null, pay_rate: null,
  per_diem: null, settlement_company: null, eld_id: null, return_to_duty_required: false, is_shared_login: false,
  driver_type: null,
}) as DriverDetail;

async function stub(page: Page) {
  const patches: unknown[] = [];
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(SESSION));
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/rest/v1/drivers") return route.fulfill({ json: DRIVERS });
    const one = url.pathname.match(/^\/api\/roster\/drivers\/(d-[a-z]+)$/);
    if (one) {
      const d = DRIVERS.find((x) => x.id === one[1])!;
      if (req.method() === "PATCH") {
        const body = req.postDataJSON() as { email: string };
        patches.push(body);
        return route.fulfill({ json: { driver: detail({ ...d, email: body.email, email_source: "manual" }), claimedFromTelematics: false, stampedTerminationDate: false, claimedEmail: true } });
      }
      return route.fulfill({ json: { driver: detail(d) } });
    }
    // The list's and the page's own reads, empty, in their real shapes (an array where an object is read fails the page).
    const empty: Record<string, unknown> = {
      "/api/compliance/overview": { drivers: [], includesHazmat: false, truncated: false } satisfies ComplianceOverviewResponse,
      "/api/compliance/paper-intake/from-drivers": { items: [] } satisfies DriverSentPapersResponse,
      "/api/integrations/mcleod/roster-freshness": { configured: false, readAt: null, counts: null } satisfies RosterFreshness,
      "/api/integrations/mcleod/roster-held": { at: null, drivers: [] } satisfies RosterHeld,
      "/api/notes/summary": { kinds: {} } satisfies UnitNoteSummary,
      "/api/version": { commit: "e2e", schema: { state: "current" } },
      "/api/me/second-factor": { required: false, satisfied: true, email_hint: null, trusted_until: null },
    };
    if (url.pathname in empty) return route.fulfill({ json: empty[url.pathname] });
    if (url.pathname === "/api/me") return route.fulfill({ json: { fullName: "E2E Admin", surfaces: {}, permissions: null } });
    if (url.pathname === "/rest/v1/org_modules") return route.fulfill({ json: [] });
    if (url.origin === ORIGIN || url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
    return route.abort();
  });
  return { patches };
}

const shot = async (page: Page, name: string) => {
  if (process.env.SHOT_DIR) await page.screenshot({ path: `${process.env.SHOT_DIR}/${name}.png`, fullPage: false });
};

for (const [width, label] of [[390, "phone"], [1440, "desk"]] as const) {
  test.describe(`at ${label} width`, () => {
    test.use(width === 1440 ? { viewport: { width: 1440, height: 900 }, isMobile: false, hasTouch: false } : {});

    test("the driver page shows a cut-off McLeod email with the likely fix, and the office corrects it in Edit driver", async ({ page }) => {
      const s = await stub(page);
      await page.goto("/drivers/d-amy");
      const card = page.locator("[data-test='overview-contact']");
      await card.scrollIntoViewIfNeeded();
      await expect(card.locator("[data-test='driver-email-value']")).toHaveText("amy.able.driver1975@gmail.co");
      await expect(card.locator("[data-test='driver-email-source']")).toHaveText("From McLeod");
      await expect(card.locator("[data-test='driver-email-problem']")).toContainText('probably "gmail.com"');
      await shot(page, `driver-email-${label}`);

      // The one Edit driver drawer (D-DP6): the address is corrected there, and the drawer says what that means.
      await card.getByRole("button", { name: "Edit the driver's contact" }).click();
      const input = page.locator("[data-test='driver-form-email']");
      await expect(input).toHaveValue("amy.able.driver1975@gmail.co");
      await input.fill("amy.able.driver1975@gmail.com");
      await expect(page.getByText("Once saved, McLeod no longer changes this email.")).toBeVisible();
      await input.scrollIntoViewIfNeeded();
      await shot(page, `driver-email-edit-${label}`);
      await page.getByRole("button", { name: "Save driver" }).click();
      await expect.poll(() => s.patches).toEqual([{ email: "amy.able.driver1975@gmail.com" }]);
    });

    test("the Drivers list's Email filter leaves the drivers whose email is missing or looks cut off", async ({ page }) => {
      await stub(page);
      await page.goto("/drivers?email=fix");
      await expect(page.getByText("Amy Able").first()).toBeVisible();
      await expect(page.getByText("Bob Baker").first()).toBeVisible();
      await expect(page.getByText("Cal Cole")).toHaveCount(0);
      await expect(page.getByText("Dee Dunn")).toHaveCount(0);
      // Each row says what is wrong, without opening the driver: the address and the shared rule's badge.
      await expect(page.locator("[data-test='roster-email']").filter({ hasText: "Looks cut off" }).first()).toBeVisible();
      await shot(page, `drivers-email-filter-${label}`);
    });
  });
}
