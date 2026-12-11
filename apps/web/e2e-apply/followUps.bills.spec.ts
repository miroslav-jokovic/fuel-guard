import { expect, test } from "@playwright/test";
import { BILL_IDS, BILLS_ID, stubFollowUpsDesk } from "./fixtures/followUpsDesk";

/**
 * A shop's bills on their Follow-ups case (lane B audit B#3, MAIN ruling 2026-12-10 Q1, migration 0770): the bills
 * worker's case lists every bill handed to it, one card each — why it is a person's, what was read off it, and the
 * file to open — so a second bill on the same truck never hides the first. Built, in Chromium, against the stubbed
 * API's raw JSON. `SHOTS_DIR` (optional) keeps the desk and phone screenshots for the PR's design check.
 */
const shots = process.env.SHOTS_DIR;

test.describe("desk", () => {
  test.use({ hasTouch: false, isMobile: false });

  test("a bills case lists each bill with why, what was read, and its file; a refused file says it was not kept", async ({ page }) => {
    const stub = await stubFollowUpsDesk(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`/shop/follow-ups?view=all&open=${BILLS_ID}`);
    const column = page.locator("[data-side-column='follow-up']");
    const bills = column.locator("[data-test='case-bill']");
    await expect(column.locator("[data-test='case-bills'] h3")).toHaveText("The bills (2)");
    await expect(bills).toHaveCount(2);
    await expect(bills.nth(0)).toContainText("Example Truck Repair · #48213 · $1,284.62");
    await expect(bills.nth(0).locator("[data-test='case-bill-reason']")).toHaveText("No open work order for this truck at this shop");
    await expect(bills.nth(0)).toContainText("INV-48213.pdf · came to bills@example.test");
    await expect(bills.nth(1)).toContainText("Nothing read off this bill");
    await expect(bills.nth(1).locator("[data-test='case-bill-open']")).toHaveCount(0);
    await expect(bills.nth(1).locator("[data-test='case-bill-no-file']")).toBeVisible();

    // The file is fetched with the session and opened as a blob in a new tab — never a bare link that answers 401.
    const fetched = page.waitForRequest((r) => r.url().endsWith(`/api/follow-ups/${BILLS_ID}/bills/${BILL_IDS[0]}/file`));
    const popup = page.waitForEvent("popup");
    await bills.nth(0).locator("[data-test='case-bill-open']").click();
    expect((await fetched).headers()["authorization"]).toMatch(/^Bearer /);
    // A new tab opens (`noopener`, so its blob URL is not readable from here — the fetch above is the proof of auth).
    expect(await popup).toBeTruthy();

    if (shots) await column.screenshot({ path: `${shots}/bills-desk.png` });
    expect(stub.unstubbed).toEqual([]);
  });

  test("any other case shows no bills section", async ({ page }) => {
    const stub = await stubFollowUpsDesk(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`/shop/follow-ups?view=all&open=00000000-0000-4000-8000-000000000011`);
    await expect(page.locator("[data-side-column='follow-up'] [data-test='case']")).toBeVisible();
    await expect(page.locator("[data-test='case-bills']")).toHaveCount(0);
    expect(stub.unstubbed).toEqual([]);
  });
});

test("on a phone the bills fit the drawer, with nothing scrolling sideways", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/shop/follow-ups?view=all&open=${BILLS_ID}`);
  const dialog = page.locator("[role='dialog']");
  const section = dialog.locator("[data-test='case-bills']");
  await expect(section.locator("[data-test='case-bill']")).toHaveCount(2);
  await section.scrollIntoViewIfNeeded();
  expect(await section.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  const open = section.locator("[data-test='case-bill-open']");
  expect((await open.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  if (shots) await section.screenshot({ path: `${shots}/bills-phone.png` });
  expect(stub.unstubbed).toEqual([]);
});
