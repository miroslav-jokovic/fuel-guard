import { expect, test } from "@playwright/test";
import { stubFollowUpsDesk, LINE_IDS } from "./fixtures/followUpsDesk";

/**
 * The desk at a desk: a 1440 px window with a mouse (WARNING-DESK-V2-PLAN D-WD31; the owner's screenshot,
 * 2026-11-29, showed a narrow list of phone-tall cards beside an empty pane). Two panes open on the first
 * line, written in place so Back still leaves in one step. `Esc` clears the pane and it stays clear.
 * Phone links keep their desk height, because the 48 px floor is only for touched windows.
 */
test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

test("at a desk the first line opens by itself, Esc keeps the pane clear, and a list card is not phone-tall", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.goto("/shop/follow-ups?view=all");
  await expect(page).toHaveURL(new RegExp(`open=${LINE_IDS[0]}`));
  await expect(page.locator("[data-test='pane-empty']")).toHaveCount(0);

  const tel = page.locator("[data-card] a[href^='tel:']").first();
  expect((await tel.boundingBox())!.height, "a phone link at a desk keeps its text height").toBeLessThan(48);

  await page.keyboard.press("Escape");
  await expect(page.locator("[data-test='pane-empty']")).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page).not.toHaveURL(/open=/);
  expect(stub.unstubbed).toEqual([]);
});
