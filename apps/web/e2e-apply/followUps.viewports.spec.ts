import { expect, test } from "@playwright/test";
import { LINE_IDS, stubFollowUpsDesk } from "./fixtures/followUpsDesk";
import { measureTargets } from "./measureTargets";

/**
 * The Follow-ups page at D-WD38's nine viewports (WARNING-DESK-V2-PLAN C1), built, in Chromium, against a
 * stubbed API. At each size, with a line open:
 *  · the page never scrolls sideways;
 *  · touched (a phone, or a tablet at any width), every target on the page and in its drawer is 48 px
 *    (contract §9 rule 1) — the shell's own are D3's crawl;
 *  · the line's primary act — Save, opened on its next step (D-WD33) — is on screen without scrolling;
 *  · from a 1280 px window the line is the column docked at the right edge, below it the drawer (D-WD31,
 *    amended 2026-11-30: Ask AI's column, `SideColumn`);
 *  · the way out restores the list: Back closes the drawer (D-WD32), Esc closes the column.
 *
 * What it does not see: a real Samsara line, an installed window's title bar (D2's), and a person's thumb —
 * the Samsung tablet and an iPhone are the hand check (D-WD38's four devices).
 */
const VIEWPORTS = [
  { width: 360, height: 780, touch: true, phone: true },
  { width: 390, height: 844, touch: true, phone: true },
  { width: 430, height: 932, touch: true, phone: true },
  { width: 768, height: 1024, touch: true, phone: false },
  { width: 834, height: 1194, touch: true, phone: false },
  { width: 1024, height: 768, touch: true, phone: false },
  { width: 1280, height: 800, touch: false, phone: false },
  { width: 1440, height: 900, touch: false, phone: false },
  { width: 1920, height: 1080, touch: false, phone: false },
] as const;

const TOUCH_FLOOR = 48;

for (const vp of VIEWPORTS) {
  test.describe(`${vp.width}×${vp.height}${vp.touch ? " touched" : ""}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.phone });

    test("an open line fits, its Save is on screen, it docks from 1280 px and is a drawer below, and the way out restores the list", async ({ page }) => {
      const stub = await stubFollowUpsDesk(page);
      await page.goto("/shop/follow-ups?view=all");
      const firstRow = page.getByText("MIKE JOHNSON 0").first();
      await expect(firstRow).toBeVisible();

      await firstRow.click();
      await expect(page).toHaveURL(new RegExp(`open=${LINE_IDS[0]}`));
      const save = page.locator("[data-decision-submit]");
      await expect(save).toBeVisible();
      // Measured where things land, not mid-slide.
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));

      const docked = vp.width >= 1280;
      const column = page.locator("[data-side-column='follow-up']");
      if (docked) expect((await column.boundingBox())!.width, "the docked column is open").toBeGreaterThan(0);
      else await expect(column, "below 1280 px there is no column, only the drawer").toHaveCount(0);

      const box = (await save.boundingBox())!;
      expect(box.y, "Save is below the fold").toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, "Save is below the fold").toBeLessThanOrEqual(vp.height);

      // The page and its open drawer; the shell (sidebar, header) is D3's app-wide crawl.
      if (vp.touch) expect(await measureTargets(page, TOUCH_FLOOR, "main, [role='dialog']")).toEqual([]);
      else expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

      if (docked) {
        await page.keyboard.press("j");
        await expect(page).toHaveURL(new RegExp(`open=${LINE_IDS[1]}`));
        await page.keyboard.press("Escape");
      } else {
        await page.goBack();
      }
      await expect(page).not.toHaveURL(/open=/);
      // Hidden, not removed: the closed column keeps its line painted while it slides shut, then `invisible` and `inert`.
      await expect(save).toBeHidden();
      await expect(firstRow).toBeVisible();
      expect(stub.unstubbed).toEqual([]);
    });
  });
}
