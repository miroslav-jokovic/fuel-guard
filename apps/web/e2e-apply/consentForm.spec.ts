import { expect, test, type Page } from "@playwright/test";
import { ORIGIN } from "./stubApi";

/**
 * The driver's signed consent form (`/consent/<token>`, ORC-CN1, D-ORC80/81), built, in a real browser on a phone's
 * width, against a stubbed `/api/public/driver-consent/:token`. Raw JSON, as the surface answers.
 *
 * What only a browser shows:
 *   · The page opens with no session — the token is the access control.
 *   · Both boxes start unticked, and Sign stays shut until a box and a name are given.
 *   · Only the ticked box is sent; the page then shows what was agreed, and how to stop, in place of the form.
 *   · Nothing on the page is wider than the phone (the screenshot CN2's filing will carry).
 */
const TOKEN = "e2eConsentLink_0123-abcd"; // 24 characters of the base64url alphabet
const FORM = {
  carrier: "Silvicom Inc",
  firstName: "Dana",
  phoneLast4: "0100",
  words: {
    texts: "Text me at the number ending 0100 about my work for Silvicom Inc: safety training, reminders about my truck such as idling, and safety notices such as low tire pressure. Message frequency varies. Message and data rates may apply. Reply STOP to end, HELP for help.",
    calls: "Call me at the number ending 0100 with an automated assistant (a computer voice) about the same things for Silvicom Inc. I can say \"stop calling\" on any call.",
    terms: "Saying yes is not a condition of my job. I can say yes to one, both or neither, and change my mind at any time.",
  },
  version: "driver-consent-form-2026-12-04",
  signedAt: null as string | null,
  agreed: null as { texts: boolean; calls: boolean } | null,
};

async function stub(page: Page): Promise<{ signed: unknown[] }> {
  const state = { signed: [] as unknown[] };
  let current = { ...FORM };
  await page.route(`${ORIGIN}/api/public/driver-consent/**`, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.replace("/api/public/driver-consent", "");
    if (req.method() === "GET" && path === `/${TOKEN}`) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(current) });
    }
    if (req.method() === "POST" && path === `/${TOKEN}/sign`) {
      const body = req.postDataJSON() as { texts: boolean; calls: boolean; signedName: string };
      state.signed.push(body);
      current = { ...current, signedAt: "2026-12-04T18:00:00Z", agreed: { texts: body.texts, calls: body.calls } };
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(current) });
    }
    return route.fulfill({ status: 404, contentType: "application/json", body: JSON.stringify({ error: { code: "link_not_found", message: "This link does not work." } }) });
  });
  return state;
}

test.use({ viewport: { width: 390, height: 844 } });

test("a driver opens the form with no session, ticks calls only, signs, and sees what they agreed to", async ({ page }) => {
  const state = await stub(page);
  await page.goto(`/consent/${TOKEN}`);

  await expect(page.getByRole("heading", { name: "May Silvicom Inc text and call you?" })).toBeVisible();
  const texts = page.getByRole("checkbox", { name: "Yes, text me" });
  const calls = page.getByRole("checkbox", { name: "Yes, call me with an automated assistant" });
  await expect(texts).not.toBeChecked();
  await expect(calls).not.toBeChecked();
  const sign = page.getByRole("button", { name: "Sign" });
  await expect(sign).toBeDisabled();

  await calls.check();
  await expect(sign).toBeDisabled();
  await page.getByLabel("Type your full name to sign").fill("Dana Q Driver");
  await expect(sign).toBeEnabled();

  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(390);

  await sign.click();
  await expect(page.getByText("You agreed to automated calls. You did not agree to texts.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign" })).toHaveCount(0);
  expect(state.signed).toEqual([{ texts: false, calls: true, signedName: "Dana Q Driver" }]);
});
