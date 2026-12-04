import { expect, test } from "@playwright/test";
import { stubOperations } from "./operationsStub";

/**
 * The Operations page (OPERATIONS-ORCHESTRATOR-PLAN ORC-R2, D-ORC28), built, in Chromium, against a stubbed
 * `/api/operations/overview`: an admin sees the check's mode and day with its waiting confirmations linked to the
 * desk, the open cases by colour, and a late feed that has paused the check. Read-only: nothing is sent.
 */
test("an admin reads the automation overview, each figure linked to where it is worked", async ({ page }) => {
  const stub = await stubOperations(page);
  await page.goto("/operations");

  const checks = page.locator("[data-test='ops-checks']");
  await expect(checks).toContainText("Idling");
  await expect(checks).toContainText("Confirm");
  await expect(checks).toContainText("Pilot: 3 trucks, holdout: 3 trucks");
  await expect(checks.locator("[data-test='ops-check-today']").first()).toContainText("18 started · 0 would act · 6 acted · 2 held");
  await expect(checks.locator("[data-test='ops-check-confirm']").first()).toHaveAttribute("href", "/loads/follow-ups?category=idling");

  await expect(page.locator("[data-test='ops-case-totals']")).toContainText(/Unresolved\s*1/);
  await expect(page.locator("[data-test='ops-case-totals']")).toContainText(/Waiting\s*7/);

  const feeds = page.locator("[data-test='ops-feeds']");
  await expect(feeds).toContainText("Live truck positions");
  await expect(feeds).toContainText("Paused: data too old");

  expect(stub.calls).toEqual([]); // read-only: nothing was sent to /api/ops
  expect(stub.unstubbed).toEqual([]);
});
