import { expect, test, type Page } from "@playwright/test";
import { ALERT_CATALOGUE, ALERT_RELATION_LABELS, HOME_TIME_DEFAULTS, type AlertRoutingView, type MyAlertContact } from "@silvicom/shared";
import { ORIGIN } from "./stubApi";

/**
 * Settings › Notifications, the urgent follow-up card (OPERATIONS-ORCHESTRATOR-PLAN Q-ORC21, ruled 2026-12-03):
 * the on-call people the urgent text cannot reach are named on the card, and "Send confirmation code" starts
 * one person's own confirmation in one click — never for somebody who replied STOP. Built, in Chromium, against
 * a stubbed API (raw JSON, typed against the shared contracts); an admin's session, which the app only decodes.
 */
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
const ACCESS = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: "u-admin", email: "admin@e2e.test", org_id: "org-e2e", user_role: "admin", exp })}.e2e`;
const SESSION = {
  access_token: ACCESS, refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
  user: { id: "u-admin", email: "admin@e2e.test", aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
};
const SAM = "00000000-0000-4000-8000-0000000009b1";
const SUE = "00000000-0000-4000-8000-0000000009b2";

const view = (codeSent: boolean): AlertRoutingView => ({
  alerts: ALERT_CATALOGUE.map((a) => ({
    key: a.key,
    label: a.label,
    description: a.description,
    relations: a.relations.map((key) => ({ key, label: ALERT_RELATION_LABELS[key] })),
    roles: [{ key: "admin", label: "Admin" }, { key: "safety_manager", label: "Safety manager" }],
    routes: [...a.defaults],
    usesDefaults: true,
    memberIds: [SAM, SUE],
    onCallWithoutNumber: (a.relations as readonly string[]).includes("on_call")
      ? [
          // The code starts Sam's own row, unconfirmed until Sam types it back: the server then says so.
          { userId: SAM, name: "Sam Safety", role: "safety_manager", reason: codeSent ? ("not_confirmed" as const) : ("no_number" as const), codeTo: "0133" },
          { userId: SUE, name: "Sue Safety", role: "safety_manager", reason: "stopped" as const, codeTo: null },
        ]
      : [],
  })),
  members: [
    { userId: SAM, name: "Sam Safety", role: "safety_manager", textReady: false },
    { userId: SUE, name: "Sue Safety", role: "safety_manager", textReady: false },
  ],
  texts: { available: true, quiet: { startMin: 1260, endMin: 420 } },
});

async function stub(page: Page) {
  const sent: string[] = [];
  const unstubbed: string[] = [];
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(SESSION));
  await page.route("**/*", (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    const code = /^\/api\/alert-routing\/on-call\/([^/]+)\/code$/.exec(url.pathname);
    if (code && req.method() === "POST") {
      sent.push(code[1]!);
      return route.fulfill({ json: { available: true, state: "pending", last4: "0133" } satisfies MyAlertContact });
    }
    if (url.pathname === "/api/alert-routing") return route.fulfill({ json: view(sent.length > 0) });
    if (url.pathname === "/api/roster/home-time/settings") return route.fulfill({ json: HOME_TIME_DEFAULTS });
    if (url.pathname === "/api/lumper-reminders/settings") return route.fulfill({ json: { remindersOn: false, updatedAt: null, updatedByName: null, lastRun: null } });
    // The routing section is drawn for a carrier with Dispatch (NotificationsPage).
    if (url.pathname === "/rest/v1/org_modules") return route.fulfill({ json: ["maintenance", "dispatch"].map((module_key) => ({ module_key, enabled: true, config: {} })) });
    if (url.pathname === "/api/me") return route.fulfill({ json: { fullName: "E2E Admin", surfaces: {}, permissions: null } });
    if (url.origin === ORIGIN || url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
    unstubbed.push(url.href);
    return route.abort();
  });
  return { sent, unstubbed };
}

test("an admin sends an on-call safety manager a confirmation code from the urgent follow-up card", async ({ page }) => {
  const s = await stub(page);
  await page.goto("/settings/notifications");
  const gaps = page.locator("[data-testid='alert-routes-follow_up_urgent'] [data-testid='on-call-text-gaps']");
  await expect(gaps).toContainText("Sam Safety");
  await expect(gaps).toContainText("Stopped texts. Only they can turn them on again");
  // Never a code for a STOP.
  await expect(gaps.locator(`[data-testid='on-call-gap-${SUE}'] button`)).toHaveCount(0);
  await gaps.locator(`[data-testid='on-call-gap-${SAM}']`).getByRole("button", { name: /confirmation code/ }).click();
  await expect.poll(() => s.sent).toEqual([SAM]);
  // The list is read again: Sam is still named, now waiting on the code, until Sam types it back under My alerts.
  await expect(gaps.locator(`[data-testid='on-call-gap-${SAM}']`)).toContainText("the code was never typed back");
  expect(s.unstubbed).toEqual([]);
});

test("the urgent follow-up card names the truck's own dispatcher, told first by dashboard, and says when the role hears (D-ORC117)", async ({ page }) => {
  const s = await stub(page);
  await page.goto("/settings/notifications");
  const card = page.locator("[data-testid='alert-routes-follow_up_urgent']");
  await expect(card).toContainText("The truck's dispatcher");
  await expect(card).toContainText("Told first, alone: the dispatcher on the truck's McLeod load (else its fleet's)");
  // Told first, so listed first.
  await expect(card.getByRole("switch").first()).toHaveAccessibleName("The truck's dispatcher: dashboard");
  await expect(card.getByRole("switch", { name: "The truck's dispatcher: dashboard" })).toBeChecked();
  expect(s.unstubbed).toEqual([]);
});
