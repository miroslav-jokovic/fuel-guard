import { expect, test } from "@playwright/test";
import { stubOperations } from "./operationsStub";

/**
 * Settings › Automations (OPERATIONS-ORCHESTRATOR-PLAN ORC-R2b, D-ORC50; ORC-R5b, Q-ORC36), built, in Chromium, against a stubbed
 * `/api/ops`, on a phone (the config's 390 × 844 touched): the switch reads Off · Shadow · On with Shadow pressed,
 * there is no evidence ladder on the page, and opening it sends nothing.
 */
test("the switch shows Off, Shadow and On, with Shadow pressed and no evidence ladder", async ({ page }) => {
  const stub = await stubOperations(page);
  await page.goto("/settings/operations?playbook=idling");
  await expect(page.locator("[data-test='ops-switch-shadow']")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-test='ops-switch-on']")).toBeEnabled();
  await expect(page.locator("[data-test='ops-switch-off']")).toBeEnabled();
  await expect(page.locator("[data-test='ops-promotion']")).toHaveCount(0);
  // The trucks the pilot is chosen from are on the page, one answer each.
  await expect(page.locator("[data-test='ops-list-1200']")).toBeVisible();
  expect(stub.calls.filter((c) => c.method !== "GET")).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
  expect(stub.unstubbed).toEqual([]);
});

test("the Automations card lists each automation with its switch, its trucks, its last seven days and its AI budget today, on a phone", async ({ page }) => {
  const stub = await stubOperations(page);
  await page.goto("/settings/operations");
  await expect(page.locator("[data-test='automation-idling']")).toHaveText("Idling");
  await expect(page.locator("[data-test='ops-switch-shadow']")).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("[data-test='automation-trucks-idling']")).toHaveText("No trucks yet");
  await expect(page.locator("[data-test='automation-ai-idling']")).toHaveText("$0.84 of $25.00 today");
  await expect(page.locator("[data-test='automation-week-idling']")).toContainText("12 closed on its own");
  expect(stub.calls.filter((c) => c.method !== "GET")).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
  expect(stub.unstubbed).toEqual([]);
});
