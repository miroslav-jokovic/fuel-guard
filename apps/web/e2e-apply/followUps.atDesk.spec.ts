import { expect, test, type Page } from "@playwright/test";
import { stubFollowUpsDesk, LINE_IDS } from "./fixtures/followUpsDesk";

/**
 * The desk at a desk (WARNING-DESK-V2-PLAN D-WD31, amended 2026-11-30): a window with a mouse. The list
 * is a table across the page until a line is clicked; the line then opens in a column docked at the
 * window's right edge, full height, that pushes the page — Ask AI's column (`SideColumn`; the owner:
 * "the same way Samsara solves this column"). `j` walks the list, `Esc` closes the column and the list
 * takes the page back. Where the list beside the column is too narrow for the table, it is ONE column of
 * cards, never the two-column zigzag of the owner's 2,480 px screenshot.
 */
test.use({ hasTouch: false, isMobile: false });

async function layout(page: Page) {
  return page.evaluate(() => {
    const list = document.querySelector("[data-follow-up-list]")!.getBoundingClientRect();
    const column = document.querySelector("[data-side-column='follow-up']")!.getBoundingClientRect();
    const table = document.querySelector("[data-follow-up-list] table");
    const ul = document.querySelector("[data-follow-up-list] li")?.closest("ul");
    return {
      list: { right: list.right, width: list.width },
      column: { left: column.left, right: column.right, top: column.top, bottom: column.bottom, width: column.width },
      table: table ? { scroll: table.scrollWidth, box: (table.parentElement as HTMLElement).clientWidth } : null,
      cardColumns: ul ? getComputedStyle(ul).gridTemplateColumns.split(" ").length : 0,
      window: { width: innerWidth, height: innerHeight },
    };
  });
}
const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));

test("at a desk the list is a table until a line opens in a column docked at the right edge; j walks, Esc gives the page back", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto("/shop/follow-ups?view=all");
  const list = page.locator("[data-follow-up-list]");
  await expect(list.locator("table")).toBeVisible();
  await expect(page, "nothing opens by itself").not.toHaveURL(/open=/);
  const before = (await layout(page)).list.width;

  const tel = list.locator("a[href^='tel:']").first();
  expect((await tel.boundingBox())!.height, "a phone link at a desk keeps its text height").toBeLessThan(48);

  await page.getByText("MIKE JOHNSON 0").first().click();
  await expect(page).toHaveURL(new RegExp(`open=${LINE_IDS[0]}`));
  await expect(page.locator("[data-side-column='follow-up'] [data-decision-submit]")).toBeVisible();
  await settled(page);
  const open = await layout(page);
  expect(open.column.right, "docked at the window's right edge").toBe(open.window.width);
  expect(open.column.top).toBe(0);
  expect(open.column.bottom, "full height").toBe(open.window.height);
  expect(open.column.width).toBe(480);
  expect(open.list.right, "the page is pushed, not covered").toBeLessThanOrEqual(open.column.left);
  expect(open.list.width).toBeLessThan(before);
  expect(open.table!.scroll, "the table fits beside the column").toBeLessThanOrEqual(open.table!.box);
  await expect(list.locator("tr[aria-current='true']")).toHaveCount(1);

  await page.keyboard.press("j");
  await expect(page).toHaveURL(new RegExp(`open=${LINE_IDS[1]}`));
  await page.keyboard.press("Escape");
  await expect(page).not.toHaveURL(/open=/);
  await settled(page);
  const closed = await layout(page);
  expect(closed.column.width, "closed, the column takes no room").toBe(0);
  expect(closed.list.width).toBe(before);

  // ✕ does the same: the column goes, the table takes the full width back, and no "choose a line" pane is left.
  await page.getByText("MIKE JOHNSON 0").first().click();
  await expect(page.locator("[data-side-column='follow-up'] [data-decision-submit]")).toBeVisible();
  await page.getByRole("button", { name: "Close follow-up" }).click();
  await expect(page).not.toHaveURL(/open=/);
  await settled(page);
  expect((await layout(page)).list.width, "✕ gives the table its full width back").toBe(before);
  await expect(page.getByText("Choose a follow-up")).toHaveCount(0);
  expect(stub.unstubbed).toEqual([]);
});

test("at 1280 px the list beside the column is one column of cards, not a zigzag", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`/shop/follow-ups?view=all&open=${LINE_IDS[0]}`);
  await expect(page.locator("[data-side-column='follow-up'] [data-decision-submit]")).toBeVisible();
  await settled(page);
  const l = await layout(page);
  expect(l.table, "too narrow for the table").toBeNull();
  expect(l.cardColumns).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  expect(stub.unstubbed).toEqual([]);
});
