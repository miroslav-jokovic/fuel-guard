import { expect, test } from "@playwright/test";
import { RUN_ID, stubOperations } from "./operationsStub";

/**
 * Review decisions (OPERATIONS-ORCHESTRATOR-PLAN ORC-R2b, D-ORC31), built, in Chromium, against a stubbed
 * `/api/ops`, on a phone: a reviewer opens the day's first decision, reads what the check saw, records a
 * verdict, and the page sends lane K's request, counts it done and opens the next one.
 */
test("a reviewer records a verdict", async ({ page }) => {
  const stub = await stubOperations(page);
  await page.goto("/operations/review?playbook=idling");
  const counts = page.locator("[data-test='ops-review-counts']");
  await expect(counts).toContainText("Left");
  await page.getByText("To review").first().click();
  await expect(page.locator("[data-test='ops-review-facts']")).toContainText("Idle minutes");
  await page.locator("[data-test='ops-review-verdict'] [role='radio']", { hasText: "Real" }).first().click();
  await page.locator("[data-test='ops-review-save']").click();
  await expect(page.getByText("Review recorded")).toBeVisible();
  const posted = stub.calls.filter((c) => c.method === "POST");
  expect(posted).toEqual([
    {
      method: "POST",
      path: "/api/ops/reviews",
      body: { playbook: "idling", runId: RUN_ID, runCreatedAt: "2026-12-02T15:00:00.000Z", stepKey: "act_1", attempt: 1, verdict: "real", harmKind: null },
    },
  ]);
  await expect(counts).toContainText(/Done\s*1/);
  // The next decision still to grade opens on its own.
  await expect(page).toHaveURL(/d=.*act_2/);
  expect(stub.unstubbed).toEqual([]);
});
