import { expect, test, type Page } from "@playwright/test";
import { stubFollowUpsDesk } from "./fixtures/followUpsDesk";
import { measureTargets } from "./measureTargets";

/**
 * The desk's C2 surfaces on a phone (WARNING-DESK-V2-PLAN D-WD26, D-WD27, D-WD30), built, in Chromium,
 * against a stubbed API, at 390 × 844 touched: Today opens with its groups said; one driver's lines open
 * together, with one number to call and one Save; ticked lines open together the same way. Each drawer
 * fills the screen, its Save is on screen, and every target in it is 48 px (contract §9 rule 1).
 */
test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

const TOUCH_FLOOR = 48;

async function drawerFits(page: Page): Promise<void> {
  const save = page.locator("[role='dialog'] [data-decision-submit]");
  await expect(save).toBeVisible();
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
  const box = (await save.boundingBox())!;
  expect(box.y + box.height, "Save is below the fold").toBeLessThanOrEqual(844);
  expect(await measureTargets(page, TOUCH_FLOOR, "[role='dialog']")).toEqual([]);
}

test("Today opens with its groups said, and the line that needs a call first", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.goto("/shop/follow-ups");
  await expect(page.locator("[data-test='today-summary']")).toContainText("Needs a call 1");
  await expect(page.getByText("Needs a call", { exact: false }).nth(1)).toBeVisible();
  expect(stub.unstubbed).toEqual([]);
});

test("By driver opens one driver's lines together, with the number to call and one Save, and Back closes it", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.goto("/shop/follow-ups?view=driver");
  await page.getByText("3 lines").first().click();
  await expect(page).toHaveURL(/person=samsara%3Adriver-0|person=samsara:driver-0/);
  await expect(page.locator("[data-test='group-lines']").locator("li")).toHaveCount(3);
  await expect(page.locator("[data-test='group-tel']")).toBeVisible();
  await expect(page.locator("[role='dialog'] [data-decision-submit]")).toHaveText("Save for 3");
  await drawerFits(page);
  await page.goBack();
  await expect(page).not.toHaveURL(/person=/);
  expect(stub.unstubbed).toEqual([]);
});

test("Select, tick two lines and record one act for both", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.goto("/shop/follow-ups?view=all");
  await page.locator("[data-test='select-toggle']").click();
  const boxes = page.locator("[data-card] input[type='checkbox']");
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await page.locator("[data-test='bulk-record']").click();
  await expect(page.locator("[role='dialog'] [data-decision-submit]")).toHaveText("Save for 2");
  await drawerFits(page);
  expect(stub.unstubbed).toEqual([]);
});
