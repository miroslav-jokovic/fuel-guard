import { expect, test, type Page } from "@playwright/test";
import { LINE_IDS, stubFollowUpsDesk } from "./fixtures/followUpsDesk";
import { measureTargets } from "./measureTargets";

/**
 * The Follow-ups page at D-WD38's nine viewports (WARNING-DESK-V2-PLAN C1), built, in Chromium, against a
 * stubbed API. At each size, with a line open:
 *  · the page never scrolls sideways;
 *  · touched (a phone, or a tablet at any width), every target on the page and in its drawer is 48 px
 *    (contract §9 rule 1) — the shell's own are D3's crawl;
 *  · the line's primary act — Save, opened on its next step (D-WD33) — is on screen without scrolling;
 *  · one pane below 840 px of the PAGE's width, two from it (D-WD31) — the page's width, not the window's;
 *  · the way out restores the list: Back closes the drawer (D-WD32), Esc closes the pane.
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

async function paneState(page: Page): Promise<{ panes: string | null; width: number }> {
  const root = page.locator("[data-panes]").first();
  const box = await root.boundingBox();
  return { panes: await root.getAttribute("data-panes"), width: box?.width ?? 0 };
}

for (const vp of VIEWPORTS) {
  test.describe(`${vp.width}×${vp.height}${vp.touch ? " touched" : ""}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.phone });

    test("an open line fits, its Save is on screen, its panes follow the page's width, and the way out restores the list", async ({ page }) => {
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

      const { panes, width } = await paneState(page);
      expect(panes, `layout ${Math.round(width)} px wide`).toBe(width >= 840 ? "two" : "one");

      const box = (await save.boundingBox())!;
      expect(box.y, "Save is below the fold").toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, "Save is below the fold").toBeLessThanOrEqual(vp.height);

      // The page and its open drawer; the shell (sidebar, header) is D3's app-wide crawl.
      if (vp.touch) expect(await measureTargets(page, TOUCH_FLOOR, "main, [role='dialog']")).toEqual([]);
      else expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);

      if (panes === "two") {
        await page.keyboard.press("j");
        await expect(page).toHaveURL(new RegExp(`open=${LINE_IDS[1]}`));
        await page.keyboard.press("Escape");
      } else {
        await page.goBack();
      }
      await expect(page).not.toHaveURL(/open=/);
      await expect(save).toHaveCount(0);
      await expect(firstRow).toBeVisible();
      expect(stub.unstubbed).toEqual([]);
    });
  });
}
