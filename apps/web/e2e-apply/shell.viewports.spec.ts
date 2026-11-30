import { expect, test, type Page } from "@playwright/test";
import { stubFollowUpsDesk } from "./fixtures/followUpsDesk";
import { measureTargets } from "./measureTargets";

/**
 * The signed-in shell — sidebar, top bar, bell — at D-WD38's nine viewports, and in an installed window
 * that draws its own title bar (WARNING-DESK-V2-PLAN D2: D-WD35, D-WD36). Built, in Chromium, against the
 * follow-up desk's stub, which is only the page under the shell here.
 *
 * Chromium cannot be put in `display-mode: window-controls-overlay` from a test, so the overlay is the
 * browser's API, faked before the app starts: `navigator.windowControlsOverlay` answering a Windows band
 * (buttons on the right) or a Mac one (traffic lights on the left), and a `geometrychange` when the person
 * switches back to the classic title bar. What that leaves to the hand check, on Windows Edge and Mac
 * Chrome installed: the drag region itself (`app-region`, CSS-only in that display mode) and the real
 * buttons' positions.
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

const PAGE = "/shop/follow-ups?view=all";
/** An office page, outside the phone-first group: its own controls keep the desk's density (Q-IA21). */
const OFFICE_PAGE = "/dispatch";

async function open(page: Page): Promise<void> {
  const stub = await stubFollowUpsDesk(page);
  await page.goto(PAGE);
  await expect(page.getByText("MIKE JOHNSON 0").first()).toBeVisible();
  expect(stub.unstubbed).toEqual([]);
}

/**
 * The top bar is 4rem, and a rem is whatever the person's text size makes it — 18 px at a desk by
 * default since TEXT-SIZE-PLAN.md D-TS1, 16 px on a phone (D-TS5). Read from the page, never assumed.
 */
const rem = (page: Page) => page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));

const header = (page: Page) => page.locator("header.shell-titlebar");
const bell = (page: Page) => page.locator("header.shell-titlebar .shell-titlebar-control").last();

for (const vp of VIEWPORTS) {
  test.describe(`${vp.width}×${vp.height}${vp.touch ? " touched" : ""}`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.touch, isMobile: vp.phone });

    test("the shell never scrolls sideways, and its top bar is 4rem with the bell inside the window", async ({ page }) => {
      await open(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
      const bar = (await header(page).boundingBox())!;
      expect(bar.y).toBe(0);
      expect(bar.height).toBe(4 * (await rem(page)));
      const b = (await bell(page).boundingBox())!;
      expect(b.x + b.width).toBeLessThanOrEqual(vp.width);
      // No overlay outside an installed window: nothing the title-bar rule writes is set.
      expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--wco-top"))).toBe("");
    });

    if (vp.touch) {
      test("on a phone-first page the shell's own targets — top bar and sidebar — are 48 px under the touch floor", async ({ page }) => {
        await open(page);
        // The sidebar is on screen from `lg`; below it the drawer is closed and the top bar is the shell.
        expect(await measureTargets(page, 48, "header.shell-titlebar, .sidebar-glass")).toEqual([]);
      });

      // INSTALLED-APP-PLAN §3a, batch 2: the shell is the same controls on every page, so it follows the
      // touched window on an office page too. D3's crawl measured the whole office sidebar and the bell
      // under 48 px on a touched 1024 px tablet before this.
      test("on an office page the shell's own targets — top bar and sidebar — are 48 px under the touch floor too", async ({ page }) => {
        const stub = await stubFollowUpsDesk(page);
        await page.goto(OFFICE_PAGE);
        await expect(header(page)).toBeVisible();
        expect(stub.unstubbed).toEqual([]);
        expect(await measureTargets(page, 48, "header.shell-titlebar, .sidebar-glass")).toEqual([]);
      });
    }
  });
}

/** The overlay API, before the app runs. `window.__wco(visible)` fires the geometrychange a switch would. */
async function fakeOverlay(page: Page, band: { left: number; right: number; height: number }): Promise<void> {
  await page.addInitScript((b) => {
    const target = new EventTarget() as EventTarget & { visible: boolean; getTitlebarAreaRect(): DOMRect };
    target.visible = true;
    target.getTitlebarAreaRect = () =>
      target.visible ? new DOMRect(b.left, 0, window.innerWidth - b.left - b.right, b.height) : new DOMRect(0, 0, 0, 0);
    Object.defineProperty(navigator, "windowControlsOverlay", { value: target, configurable: true });
    (window as unknown as { __wco: (v: boolean) => void }).__wco = (v) => {
      target.visible = v;
      target.dispatchEvent(new Event("geometrychange"));
    };
  }, band);
}

test.describe("an installed window that draws its own title bar (D-WD35)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("on Windows the top bar steps down below the band the window's buttons are painted in, and the classic title bar puts it back", async ({ page }) => {
    await fakeOverlay(page, { left: 0, right: 138, height: 33 });
    await open(page);
    // Windows paints its buttons on a solid block the band tall, so nothing of the bar may share the band.
    const bar = 4 * (await rem(page));
    await expect.poll(async () => (await header(page).boundingBox())!.height).toBe(bar + 33);
    const b = (await bell(page).boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(33);
    const firstRow = page.locator(".sidebar-glass-content").last();
    expect(await firstRow.evaluate((el) => getComputedStyle(el).paddingTop)).toBe("33px");
    // The other things fixed to the window's top right start below the band too.
    expect(await page.locator("[aria-live=assertive].z-toast").evaluate((el) => el.getBoundingClientRect().top)).toBe(33);

    // The person switches back to the classic title bar from the window menu.
    await page.evaluate(() => (window as unknown as { __wco: (v: boolean) => void }).__wco(false));
    await expect.poll(async () => (await header(page).boundingBox())!.height).toBe(bar);
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue("--wco-height"))).toBe("");
  });

  test("on a Mac the top bar and the sidebar's top row step down below the traffic lights, together", async ({ page }) => {
    await fakeOverlay(page, { left: 78, right: 0, height: 28 });
    await open(page);
    await expect.poll(async () => (await header(page).boundingBox())!.height).toBe(4 * (await rem(page)) + 28);
    const firstRow = page.locator(".sidebar-glass-content").last();
    expect(await firstRow.evaluate((el) => getComputedStyle(el).paddingTop)).toBe("28px");
    // The same rule ends both: the sidebar's top row and the bar's bottom edge stay one line.
    const b = (await bell(page).boundingBox())!;
    expect(b.y).toBeGreaterThanOrEqual(28);
  });

  test("writes the band where the drawers portalled outside the shell can read it", async ({ page }) => {
    await fakeOverlay(page, { left: 0, right: 138, height: 33 });
    await open(page);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--wco-height"))).toBe("33px");
  });
});

test.describe("reduced transparency (D-WD36)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  for (const reduce of [false, true]) {
    test(`the top bar's material is ${reduce ? "solid with no blur" : "translucent"} when the person ${reduce ? "asked for" : "did not ask for"} less transparency`, async ({ page }) => {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-transparency", value: reduce ? "reduce" : "no-preference" }] });
      await open(page);
      const material = page.locator("header.shell-bar-material");
      await expect(material).toHaveCount(1);
      const style = await material.evaluate((el) => ({ filter: getComputedStyle(el).backdropFilter, bg: getComputedStyle(el).backgroundColor }));
      if (reduce) {
        expect(style.filter).toBe("none");
        // An opaque colour has no alpha channel in its serialisation (or alpha 1).
        expect(style.bg).not.toMatch(/\/\s*0?\.\d+\)|,\s*0?\.\d+\)$/);
      } else {
        expect(style.filter).not.toBe("none");
      }
    });
  }
});
