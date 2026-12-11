import { expect, test, type Page } from "@playwright/test";
import type { BrokerMailAdmin } from "@silvicom/shared";
import { ORIGIN } from "./stubApi";

/**
 * Settings › Mail reading (REPAIR-WORKER-PLAN RW-M2; audit M#6b, M#7, M#11, 2026-12-09), built, in Chromium, against
 * a stubbed API (raw JSON typed against the shared contract); an admin's session, which the app only decodes.
 * Pinned: the day ALL reading stops (0741's secret sign-in end) is on the page, and a mailbox off the owner's
 * approved list reads "Not approved" in BOTH lists — a dispatcher's and one an admin added. Addresses are invented.
 * `MAIL_READING_SHOTS=<dir>` also saves desk + phone screenshots, for a screen PR's design check.
 */
const b64url = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const exp = Math.floor(Date.now() / 1000) + 365 * 86400;
const ACCESS = `${b64url({ alg: "HS256", typ: "JWT" })}.${b64url({ sub: "u-admin", email: "admin@e2e.test", org_id: "org-e2e", user_role: "admin", exp })}.e2e`;
const SESSION = {
  access_token: ACCESS, refresh_token: "e2e-refresh", token_type: "bearer", expires_in: 365 * 86400, expires_at: exp,
  user: { id: "u-admin", email: "admin@e2e.test", aud: "authenticated", app_metadata: { provider: "email" }, user_metadata: {}, created_at: "2026-01-01T00:00:00Z" },
};
const ANA = "00000000-0000-4000-8000-0000000007a1";
const BEN = "00000000-0000-4000-8000-0000000007a2";

const ADMIN: BrokerMailAdmin = {
  settings: { answerWithinMinutes: 20, textsOn: false, backupAfterMinutes: 10 },
  gateway: {
    state: "ok", configured: true, enabled: true, bodyReading: true, mailDomains: ["carrier-e2e.test"],
    lastCycleAt: "2026-12-10T15:58:00Z", canaryResult: "refused", canaryCheckedAt: "2026-12-10T12:00:00Z", disabledReason: null,
    // Noon Central, as `db-login.sh secret-until 2027-01-15` writes it.
    readingStopsAt: "2027-01-15T18:00:00Z",
  },
  mailboxes: [
    { userId: ANA, name: "Ana Dispatch", email: "ana@carrier-e2e.test", mcleodLogins: ["ANA"], reason: null, textState: "none", backups: [], state: "connected", lastReadAt: "2026-12-10T15:58:00Z" },
    { userId: BEN, name: "Ben Dispatch", email: "ben@carrier-e2e.test", mcleodLogins: ["BEN"], reason: "not_approved", textState: "none", backups: [], state: null, lastReadAt: null },
  ],
  added: [
    { mailbox: "bills@carrier-e2e.test", purposes: ["repair_bills"], readFor: ["repair_bills"], notApproved: false, ownerUserId: null, ownerName: null, state: "connected", lastReadAt: "2026-12-10T15:58:00Z" },
    { mailbox: "shop@carrier-e2e.test", purposes: ["repair_bills"], readFor: ["repair_bills"], notApproved: true, ownerUserId: null, ownerName: null, state: null, lastReadAt: null },
  ],
  members: [{ userId: ANA, name: "Ana Dispatch" }, { userId: BEN, name: "Ben Dispatch" }],
  stillConnected: [],
  // Lane M step (4): one bill given up by the mover, one skipped by the gateway.
  bills: {
    waiting: 2,
    notRead: [
      { mailbox: "bills@carrier-e2e.test", receivedAt: "2026-12-09T15:00:00Z", fileName: "big-invoice.pdf", reason: "store_timed_out" },
      { mailbox: "bills@carrier-e2e.test", receivedAt: "2026-12-08T15:00:00Z", fileName: "inv-1042.pdf", reason: "worker_refused" },
    ],
  },
};

async function stub(page: Page) {
  const unstubbed: string[] = [];
  await page.addInitScript((s) => localStorage.setItem("sb-example-auth-token", s), JSON.stringify(SESSION));
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === ORIGIN && !url.pathname.startsWith("/api/")) return route.continue();
    if (url.pathname === "/api/broker-mail/admin") return route.fulfill({ json: ADMIN });
    // The measure week's report is not this spec's: it answers as unavailable, and that card shows its own error.
    if (url.pathname === "/api/broker-mail/week") return route.fulfill({ status: 503, json: { error: "not in this spec" } });
    if (url.pathname === "/api/me") return route.fulfill({ json: { fullName: "E2E Admin", surfaces: {}, permissions: null } });
    if (url.pathname === "/rest/v1/org_modules") return route.fulfill({ json: ["dispatch", "maintenance"].map((module_key) => ({ module_key, enabled: true, config: {} })) });
    if (url.origin === ORIGIN || url.pathname.startsWith("/rest/v1/")) return route.fulfill({ json: [] });
    unstubbed.push(url.href);
    return route.abort();
  });
  return { unstubbed };
}

test("Mail reading says the day all reading stops, and words 'not approved' the same in both lists", async ({ page }) => {
  const s = await stub(page);
  await page.goto("/settings/broker-mail");
  await expect(page.getByText("Mail reading stops on")).toBeVisible();
  // The moment is on the reader's clock (CI's is UTC), so only the day and the words are pinned.
  await expect(page.getByText(/^01\/15\/2027 \d{1,2}:\d{2} [AP]M — unless the owner renews it$/)).toBeVisible();
  const added = page.locator("section[aria-labelledby='mr-added']");
  await expect(added).toContainText("shop@carrier-e2e.test");
  await expect(added).toContainText("Not approved");
  await expect(added).not.toContainText("Not read");
  // The dispatcher off the list, above, in the same words.
  await expect(page.getByText("Not approved", { exact: true })).toHaveCount(2);
  // Lane M step (4): the waiting count and the bills a person must open by hand, with their reason in words.
  const bills = page.locator("[data-test='mr-bills']");
  await expect(bills).toContainText("2 bills are waiting to be read.");
  await expect(bills).toContainText("2 bills could not be read");
  await expect(bills).toContainText("big-invoice.pdf");
  await expect(bills).toContainText("Too large to store in time");
  // RW-M7 design check (2026-12-10): an empty Backups cell printed the raw `[]`, and the Outlook sentence on one line
  // pushed the dispatchers' table past its card at desk width.
  await expect(page.locator("main")).not.toContainText("[]");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  await expect(page.getByText("Mail reading stops on")).toBeVisible();
  // Widths in the message, so a red CI run says by how much (CI's Linux Chromium draws a 15 px page scrollbar the
  // Mac's overlay scrollbar does not, and failed this by a margin the Mac never showed — PR 3301, 2026-12-11).
  const fit = await page.locator("table").first().evaluate((t) => {
    const box = t.parentElement!;
    return { scroll: box.scrollWidth, client: box.clientWidth };
  });
  expect(fit.scroll, `table ${fit.scroll}px in a ${fit.client}px card`).toBeLessThanOrEqual(fit.client + 1);
  expect(s.unstubbed).toEqual([]);

  const dir = process.env.MAIL_READING_SHOTS;
  if (dir) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    await expect(page.getByText("Mail reading stops on")).toBeVisible();
    await page.screenshot({ path: `${dir}/mail-reading-desk.png`, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByText("Mail reading stops on")).toBeVisible();
    await page.screenshot({ path: `${dir}/mail-reading-phone.png`, fullPage: true });
  }
});
