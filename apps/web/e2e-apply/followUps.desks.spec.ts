import { expect, test } from "@playwright/test";
import { IDLING_ID, stubFollowUpsDesk, URGENT_ID } from "./fixtures/followUpsDesk";

/**
 * One follow-up desk per section (OPERATIONS-ORCHESTRATOR-PLAN D-ORC41, Q-ORC12; ORC-C4), built, in Chromium,
 * against the stubbed API's raw JSON: a safety manager — `maintenance: none` — works Safety › Safety follow-ups
 * and, on call, opens another desk's URGENT case there, read-only; idling cases list on dispatch's desk and the
 * watched idle stops keep their own tab on the shop's (D-ORC92).
 */
test.use({ hasTouch: false, isMobile: false });

test("a safety manager on call opens an urgent case from the shop's desk, and reads it without acting", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page, { role: "safety_manager" });
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto("/safety/follow-ups?view=all");
  const onCall = page.getByRole("tab", { name: /On call · urgent/ });
  await expect(onCall).toContainText("1");
  await onCall.click();
  await expect(page).toHaveURL(/category=on_call/);
  const list = page.locator("[data-follow-up-list]");
  await expect(list.locator("tbody tr")).toHaveCount(1);
  await list.getByText("Stop lamp on").click();
  await expect(page).toHaveURL(new RegExp(`open=${URGENT_ID}`));
  const column = page.locator("[data-side-column='follow-up']");
  await expect(column.locator("[data-test='case-colour']")).toHaveText("Unresolved");
  // Read-only: the API says it cannot act, so there is nothing to record.
  await expect(column.locator("[data-decision-submit]")).toHaveCount(0);
  expect(stub.unstubbed).toEqual([]);
});

test("idling cases list on dispatch's desk under Idling, and open from there (D-ORC92)", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto("/loads/follow-ups?view=all");
  await page.getByRole("tab", { name: /^Idling/ }).click();
  await expect(page).toHaveURL(/category=idling/);
  const cases = page.locator("[data-follow-up-list]");
  await expect(cases.getByText("Automatic check · idling").first()).toBeVisible();
  await expect(page.locator("[data-test='idle-stops']")).toHaveCount(0);
  await cases.getByText("Automatic check · idling").first().click();
  await expect(page).toHaveURL(new RegExp(`open=${IDLING_ID}`));
  expect(stub.unstubbed).toEqual([]);
});

test("the shop's desk keeps the watched idle stops under their own Idle stops tab, and no idling cases (D-ORC92)", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto("/shop/follow-ups?view=all");
  await expect(page.getByRole("tab", { name: /^Idling/ })).toHaveCount(0);
  await page.getByRole("tab", { name: /^Idle stops/ }).click();
  await expect(page).toHaveURL(/category=idle_stops/);
  await expect(page.locator("[data-follow-up-list]")).toHaveCount(0);
  const stops = page.locator("[data-test='idle-stops']");
  await expect(stops).toContainText("Idle stops being watched");
  await expect(stops).toContainText("Truck 1207");
  expect(stub.unstubbed).toEqual([]);
});
