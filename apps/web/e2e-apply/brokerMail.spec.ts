import { expect, test, type Page } from "@playwright/test";
import type { BrokerMailDetail, BrokerMailList } from "@silvicom/shared";
import { ORIGIN } from "./stubApi";

/**
 * The Broker mail page's email panel shows what the broker wrote (BROKER-MAIL-WORKER-PLAN BMW-20), built, in
 * Chromium, against a stubbed API, at desk and phone width: the text with its line breaks, as plain text (markup
 * and links a sender wrote are words, never elements), a long one cut until asked for, and the reason when 360
 * holds none. Invented data. Screenshots go to `E2E_SHOTS` when it is set (the PR's design check).
 */
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
const ACCESS = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: "u-admin", email: "admin@e2e.test", org_id: "org-e2e", user_role: "admin", exp })}.e2e`;
const SESSION = {
  access_token: ACCESS, refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
  user: { id: "u-admin", email: "admin@e2e.test", aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
};
const ID = "00000000-0000-4000-8000-0000000000d1";
const LOAD = { id: "00000000-0000-4000-8000-0000000000c1", ref: "0100001" };
const RECEIVED = new Date(Date.now() - 35 * 60_000).toISOString();
const TEXT = "Hi Dana,\n\nCan you send me an ETA to the receiver on this one? They close at 4 PM.\n\n<b>Thanks</b>,\nSam Example\nhttps://track.example.com/900000101";

const LIST: BrokerMailList = {
  tab: "waiting",
  rows: [{
    id: ID, receivedAt: RECEIVED, fromAddress: "sam@broker.example.com", fromDomain: "broker.example.com", subject: "Load# 900000101 - ETA?",
    matchState: "one", load: LOAD, matchedRefs: ["900000101"], threadState: "waiting", answeredAt: null, addressedDirectly: true,
    ownerUserId: "u-admin", ownerName: "Dana Reyes",
  }],
  counts: { waiting: 1, needs_load: 0, handled: 0 },
  answerWithinMinutes: 20, seesAll: true, dispatchers: [], myMailbox: { read: true, reason: null },
  texts: { on: false, me: "none", myBackups: [] },
};
const DETAIL: BrokerMailDetail = {
  id: ID, receivedAt: RECEIVED, fromAddress: "sam@broker.example.com", subject: "Load# 900000101 - ETA?", threadState: "waiting",
  askKinds: ["eta"], text: TEXT, textMissing: null, load: LOAD,
  facts: {
    loadRef: LOAD.ref, customerName: "Example Logistics", status: "In transit", inMcleod: true, accepted: true, truckUnit: "412", trailerUnit: "5310",
    location: { place: "Joliet, IL", ageMinutes: 4 },
    nextStop: { kind: "delivery", city: "Dallas", state: "TX", appointment: "12/11/2026 4:00 PM", arrived: false },
    eta: { at: "12/11/2026 2:30 PM", computedAt: RECEIVED }, milesToNextStop: 86, onTime: "on_time",
  },
  draft: null, isOwner: true, draftsAvailable: true,
};

async function stub(page: Page, detail: BrokerMailDetail): Promise<string[]> {
  const unstubbed: string[] = [];
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(SESSION));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === `/api/broker-mail/messages/${ID}`) return route.fulfill({ json: detail });
    if (url.pathname === "/api/broker-mail/messages") return route.fulfill({ json: LIST });
    if (url.pathname === "/api/me") return route.fulfill({ json: { fullName: "E2E Admin", surfaces: {}, permissions: null } });
    if (url.pathname === "/rest/v1/org_modules") return route.fulfill({ json: ["maintenance", "dispatch"].map((module_key) => ({ module_key, enabled: true, config: {} })) });
    if (url.origin === ORIGIN || url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
    unstubbed.push(url.href);
    return route.abort();
  });
  return unstubbed;
}
const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));

for (const [name, viewport] of [["desk", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test("the panel shows the broker's words as plain text, and nothing scrolls sideways", async ({ page }) => {
      const unstubbed = await stub(page, DETAIL);
      await page.goto("/broker-mail");
      await page.getByText("sam@broker.example.com").first().click();
      const text = page.getByRole("dialog").locator("[data-test=email-text]");
      await expect(text).toContainText("They close at 4 PM.");
      await expect(text).toContainText("<b>Thanks</b>");
      await expect(text.locator("a, b, img")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await settled(page);
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/bmw20-${name}-text.png` });
      expect(unstubbed).toEqual([]);
    });

    test("a long email is cut until asked for", async ({ page }) => {
      await stub(page, { ...DETAIL, text: `${"Please confirm the appointment at the receiver. ".repeat(60)}LAST WORDS` });
      await page.goto(`/broker-mail?email=${ID}`);
      const dialog = page.getByRole("dialog");
      await expect(dialog).not.toContainText("LAST WORDS");
      await dialog.getByRole("button", { name: "Show the whole email" }).click();
      await expect(dialog).toContainText("LAST WORDS");
    });

    test("with no text, the panel says why", async ({ page }) => {
      await stub(page, { ...DETAIL, text: null, textMissing: "gone" });
      await page.goto(`/broker-mail?email=${ID}`);
      await expect(page.locator("[data-test=email-text-missing]")).toContainText("seven days");
      await settled(page);
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/bmw20-${name}-missing.png` });
    });
  });
}
