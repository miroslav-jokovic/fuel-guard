import { expect, test } from "@playwright/test";
import { HELD_ACTION, HELD_ID, stubFollowUpsDesk } from "./fixtures/followUpsDesk";

/**
 * Who confirms a held automatic action (OPERATIONS-ORCHESTRATOR-PLAN Q-ORC23), built, in Chromium, against the
 * stubbed API's raw JSON: the people who manage the desk that lists the case. A safety manager confirms a
 * safety case's held text on Safety › Safety follow-ups, whatever section the text's capability belongs to
 * (messaging's is dispatch, which a safety manager does not hold).
 */
test.use({ hasTouch: false, isMobile: false });

test("a safety manager confirms the text a safety case's automatic check is holding", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page, { role: "safety_manager" });
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto(`/safety/follow-ups?view=all&open=${HELD_ID}`);
  const held = page.locator("[data-side-column='follow-up'] [data-test='run-confirm']");
  await expect(held).toContainText("It is waiting for a person before it goes ahead");
  await held.locator("[data-test='run-confirm-yes']").click();
  await expect.poll(() => stub.decisions).toEqual([`${HELD_ACTION}/confirm`]);
  expect(stub.unstubbed).toEqual([]);
});
