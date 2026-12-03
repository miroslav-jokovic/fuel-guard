import { expect, test } from "@playwright/test";
import { stubOperations } from "./operationsStub";

/**
 * Settings › Automatic checks (OPERATIONS-ORCHESTRATOR-PLAN ORC-R2b, D-ORC32, D-ORC34), built, in Chromium, against
 * a stubbed `/api/ops`, on a phone (the config's 390 × 844 touched): a promotion the evidence does not allow is
 * refused, and the page says every reason in plain words, each rate beside its lower bound, with nothing sent.
 */
test("promotion is refused without evidence and says why", async ({ page }) => {
  const stub = await stubOperations(page);
  await page.goto("/settings/operations?playbook=idling");
  const refusals = page.locator("[data-test='ops-refusals']");
  await expect(refusals).toContainText("Fewer than 100 of its decisions have been reviewed.");
  await expect(refusals).toContainText("do not yet span 7 calendar days");
  await expect(refusals).toContainText("could not be checked for harm");
  await expect(refusals).toContainText("The pilot list is empty");
  await expect(refusals).toContainText("The holdout list is empty");
  await expect(page.locator("[data-test='ops-promotion']")).toContainText("95% (40 of 42), at least 84%");
  await expect(page.locator("[data-test='ops-promote']")).toBeDisabled();
  // The trucks the pilot is chosen from are on the page, one answer each.
  await expect(page.locator("[data-test='ops-list-1200']")).toBeVisible();
  expect(stub.calls.filter((c) => c.method !== "GET")).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
  expect(stub.unstubbed).toEqual([]);
});
