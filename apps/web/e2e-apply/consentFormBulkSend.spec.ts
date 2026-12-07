import { expect, test, type Page } from "@playwright/test";
import type { ComplianceOverviewResponse, Driver, DriverConsentRosterResponse, DriverConsentRosterRow, DriverConsentBulkPlan, DriverConsentBulkResult, DriverConsentBulkScope, DriverSentPapersResponse, RosterFreshness, RosterHeld, UnitNoteSummary } from "@silvicom/shared";
import { ORIGIN } from "./stubApi";

/**
 * "Send consent form" on the driver list (ORC-CN1b; D-ORC80, the owner: "send the link to ALL drivers to sign, like
 * the applicant signing"; ORC-CN1c, the owner's 12-05 gap: "select drivers, then send"). An admin either opens it
 * from the list's header for every driver not signed, or filters the list, ticks every driver it leaves and sends to
 * those; either way they see the count and the drivers it will skip before anything is sent, send, and see what went. Built, in Chromium, against a stubbed API (raw JSON, typed
 * against the shared contracts); an admin's session, which the app only decodes.
 */
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
const access = (role: string) => `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: "u-admin", email: "admin@e2e.test", org_id: "org-e2e", user_role: role, exp })}.e2e`;
const sessionAs = (role: string) => ({
  access_token: access(role), refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
  user: { id: "u-admin", email: "admin@e2e.test", aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
});

const PLAN: DriverConsentBulkPlan = {
  toSend: [{ driverId: "d-amy", name: "Amy Able" }, { driverId: "d-fay", name: "Fay Fox" }],
  notActive: [],
  withoutEmail: [{ driverId: "d-bob", name: "Bob Baker" }],
  // ORC-CN1d: lane Orange's rule, the API's words (`driverEmailCutOff`).
  emailCutOff: [{ driverId: "d-ike", name: "Ike Ives", reason: 'Looks cut off: it ends in "gmail.co", which is probably "gmail.com". Mail to it bounces.' }],
  withoutPhone: [{ driverId: "d-cal", name: "Cal Cole" }],
  waiting: 1,
  signed: 1,
  agreed: 0,
};
const RESULT: DriverConsentBulkResult = { sent: 2, failed: [], notActive: [], emailCutOff: PLAN.emailCutOff, withoutEmail: PLAN.withoutEmail, withoutPhone: PLAN.withoutPhone };

/** The roster: two Ables match the search "Able"; Bob does not. */
const driverRow = (id: string, full_name: string): Driver => ({
  id, org_id: "org-e2e", user_id: null, full_name, employee_id: null, phone: "(708) 555-0101", status: "active",
  samsara_driver_id: null, samsara_username: null, current_hos_status: null, current_hos_vehicle: null, current_hos_at: null,
  current_location: null, app_username: null, app_access_enabled: null, created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z", archived_at: null,
});
const DRIVERS = [driverRow("d-amy", "Amy Able"), driverRow("d-abe", "Abe Able"), driverRow("d-bob", "Bob Baker")];
/** ORC-CN4: each driver's consent, as `GET /api/driver-consent/roster` answers it. */
const consentRow = (driverId: string, over: Partial<DriverConsentRosterRow>): DriverConsentRosterRow => ({
  driverId, progress: "not_sent", texts: "none", calls: "none", agreedBy: null, signedAt: null, sentAt: null, openedAt: null, ...over,
});
const CONSENT: DriverConsentRosterResponse = {
  drivers: [
    consentRow("d-amy", { progress: "agreed", texts: "granted", calls: "granted", agreedBy: "form", signedAt: "2026-12-05T15:00:00Z" }),
    consentRow("d-abe", { progress: "opened", openedAt: "2026-12-04T15:00:00Z", sentAt: "2026-12-03T15:00:00Z" }),
    consentRow("d-bob", { progress: "not_sent" }),
  ],
};
/** What a ticked send plans: only the ticked drivers, whatever the stub's fixed plan says for everybody. */
const planFor = (scope: DriverConsentBulkScope): DriverConsentBulkPlan =>
  scope.scope === "unsigned"
    ? PLAN
    : { toSend: DRIVERS.filter((d) => scope.driverIds.includes(d.id)).map((d) => ({ driverId: d.id, name: d.full_name })), notActive: [], withoutEmail: [], emailCutOff: [], withoutPhone: [], waiting: 0, signed: 0, agreed: 0 };

async function stub(page: Page, role = "admin") {
  const sends: DriverConsentBulkScope[] = [];
  const unstubbed: string[] = [];
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(sessionAs(role)));
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/driver-consent/forms/plan" && req.method() === "POST") {
      return route.fulfill({ json: planFor(req.postDataJSON() as DriverConsentBulkScope) });
    }
    if (url.pathname === "/api/driver-consent/forms/send" && req.method() === "POST") {
      const scope = req.postDataJSON() as DriverConsentBulkScope;
      sends.push(scope);
      return route.fulfill({ json: { ...RESULT, sent: planFor(scope).toSend.length } satisfies DriverConsentBulkResult });
    }
    if (url.pathname === "/api/driver-consent/roster") return route.fulfill({ json: CONSENT });
    if (url.pathname === "/rest/v1/drivers") return route.fulfill({ json: DRIVERS });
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

async function openHeaderAction(page: Page) {
  // A list action, in the header's secondary verbs: folded behind More on a narrow screen (Q-SM4), inline at a desk.
  const open = page.locator("[data-test='consent-bulk-open']");
  await expect(page.getByRole("heading", { name: "Drivers" })).toBeVisible();
  if (!(await open.isVisible())) await page.locator("[data-test='header-more']").click();
  await open.click();
}

test("an admin emails the consent form to every driver who has not signed, after seeing the count and who is skipped", async ({ page }) => {
  const s = await stub(page);
  await page.goto("/drivers");
  await openHeaderAction(page);

  const dialog = page.locator("[data-test='consent-bulk']");
  await expect(dialog).toContainText("2 drivers will get an email");
  await expect(page.locator("[data-test='consent-bulk-no-email']")).toContainText("Bob Baker");
  await expect(page.locator("[data-test='consent-bulk-no-phone']")).toContainText("Cal Cole");
  // A cut-off email is named with why, and the name opens the driver's page where it is fixed (ORC-CN1d).
  const cut = page.locator("[data-test='consent-bulk-cut-off']");
  await expect(cut).toContainText("Email looks cut off — fix it on the driver's page");
  await expect(cut).toContainText('probably "gmail.com"');
  await expect(cut.getByRole("link", { name: "Ike Ives" })).toHaveAttribute("href", "/drivers/d-ike");
  // Nothing goes until the press.
  expect(s.sends).toEqual([]);

  await page.getByRole("button", { name: "Email 2 drivers" }).click();
  await expect(page.locator("[data-test='consent-bulk-result']")).toContainText("Emailed 2 drivers");
  expect(s.sends).toEqual([{ scope: "unsigned" }]);
  expect(s.unstubbed).toEqual([]);
});

/**
 * ORC-CN4 (owner 2026-12-06): Dispatch and Safety follow up on who has not signed. A safety manager — who had no
 * consent at all before, holding `dispatch: none` — opens the list on "Not finished", sorted by Consent, and sees the
 * drivers to call with how far each got; the driver who signed is not on it. `E2E_SHOTS=<dir>` keeps the screenshots
 * the design check compares with the contract's reference list.
 */
for (const [name, size] of [["desk", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  test.describe(`the Consent column and filter (${name})`, () => {
    test.use({ viewport: size, isMobile: name === "phone", hasTouch: name === "phone" });
    test(`a safety manager sees who has not finished the consent form, least done first (${name})`, async ({ page }) => {
      const s = await stub(page, "safety_manager");
      await page.goto("/drivers");
      await expect(page.getByRole("link", { name: "Amy Able" })).toBeVisible();
      if (name === "desk") {
        await expect(page.locator("[data-test='roster-consent']").filter({ hasText: "Agreed" })).toContainText("Texts · Calls · signed");
        await expect(page.locator("thead")).toContainText("Consent");
      }
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/cn4-${name}-all.png`, fullPage: true });

      await page.goto("/drivers?consent=unfinished&sort=consent");
      await expect(page.getByRole("link", { name: "Bob Baker" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Amy Able" })).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Remove filter Consent: Not finished" })).toBeVisible();
      const order = await page.locator("[data-test='roster-driver-link']").allTextContents();
      expect(order).toEqual(["Bob Baker", "Abe Able"]);
      if (name === "desk") await expect(page.locator("[data-test='roster-consent']").filter({ hasText: "Opened, not signed" })).toBeVisible();
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/cn4-${name}-unfinished.png`, fullPage: true });
      // The send is a safety manager's too now.
      const send = page.locator("[data-test='consent-bulk-open']");
      if (!(await send.isVisible())) await page.locator("[data-test='header-more']").click();
      await expect(send).toBeVisible();
      expect(s.unstubbed).toEqual([]);
    });
  });
}

test("a dispatcher filters the list, ticks every driver it leaves, and emails the consent form to those only", async ({ page }) => {
  // A dispatcher, not an admin: the send follows the consent section's gate, Dispatch manage (ORC-CN1d).
  const s = await stub(page, "dispatcher");
  await page.goto("/drivers");
  // Each row's box is labelled with the driver's name, as a table row or as a card on a narrow screen.
  await expect(page.getByRole("checkbox", { name: "Select Bob Baker" })).toBeVisible();
  await page.getByRole("searchbox", { name: /Search name/ }).fill("Able");
  await expect(page.getByRole("checkbox", { name: "Select Bob Baker" })).toHaveCount(0);

  // Tick one, then every driver the search leaves.
  await page.getByRole("checkbox", { name: "Select Amy Able" }).check();
  await page.locator("[data-test='select-all-matching']").click();
  await expect(page.getByRole("region", { name: "Bulk actions" })).toContainText("2 selected");
  // A dispatcher ticks for the consent form; the binder is the roster manager's.
  await expect(page.getByRole("button", { name: /Build audit binder/ })).toHaveCount(0);

  await page.locator("[data-test='consent-selected-open']").click();
  await expect(page.locator("[data-test='consent-bulk-choice']")).toContainText("The 2 drivers you selected");
  await expect(page.locator("[data-test='consent-bulk']")).toContainText("2 drivers will get an email");
  expect(s.sends).toEqual([]);

  await page.getByRole("button", { name: "Email 2 drivers" }).click();
  await expect(page.locator("[data-test='consent-bulk-result']")).toContainText("Emailed 2 drivers");
  expect(s.sends).toHaveLength(1);
  expect(s.sends[0]).toMatchObject({ scope: "selected" });
  expect([...(s.sends[0] as { driverIds: string[] }).driverIds].sort()).toEqual(["d-abe", "d-amy"]);
  expect(s.unstubbed).toEqual([]);
});
