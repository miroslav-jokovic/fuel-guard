import { expect, test, type Page } from "@playwright/test";
import { stubFollowUpsDesk } from "./fixtures/followUpsDesk";

/**
 * Beside an open line the list is a table on a wide desk, and cards only where four columns would not fit
 * (WARNING-DESK-V2-PLAN D-WD31 amended 2026-11-30; the owner's screenshot of a 2,480 px monitor showed two
 * columns of cards beside a 1,270 px pane). The detail stops at 672 px and the list takes the rest; the
 * table never scrolls sideways, and the cards never split into two columns.
 */
test.use({ hasTouch: false, isMobile: false });

async function measure(page: Page) {
  return page.evaluate(() => {
    const list = document.querySelector("[data-pane='list']")!;
    const detail = document.querySelector("[data-pane='detail']")!;
    const table = list.querySelector("table");
    const ul = list.querySelector("li")?.closest("ul");
    return {
      detail: detail.getBoundingClientRect().width,
      table: table ? { scroll: table.scrollWidth, box: (table.parentElement as HTMLElement).clientWidth } : null,
      cardColumns: ul ? getComputedStyle(ul).gridTemplateColumns.split(" ").length : 0,
    };
  });
}

test("a wide desk lists follow-ups in a table beside a pane held to 672 px; a laptop gets one column of cards", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto("/shop/follow-ups?view=all");
  await expect(page.locator("[data-pane='list'] table")).toBeVisible();
  const wide = await measure(page);
  expect(wide.detail).toBeLessThanOrEqual(672);
  expect(wide.table!.scroll, "the table fits its pane").toBeLessThanOrEqual(wide.table!.box);
  await expect(page.locator("[data-pane='list'] tr[aria-current='true']")).toHaveCount(1);

  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator("[data-pane='list'] table")).toHaveCount(0);
  expect((await measure(page)).cardColumns, "cards beside the pane stay one column").toBe(1);
  expect(stub.unstubbed).toEqual([]);
});
