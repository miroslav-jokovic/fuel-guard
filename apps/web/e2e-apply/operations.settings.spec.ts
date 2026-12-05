import { expect, test } from "@playwright/test";
import { stubOperations } from "./operationsStub";

/**
 * Settings › Automations (OPERATIONS-ORCHESTRATOR-PLAN ORC-R2b, D-ORC50; ORC-R5b, Q-ORC36; ORC-I2; owner 12-05: the
 * Settings standard), built, in Chromium, against a stubbed `/api/ops`, on a phone (the config's 390 × 844 touched):
 * the switch is the standard segmented control at Shadow with the Shadow days beside it, there is no evidence ladder,
 * the list is cards of short values, nothing scrolls sideways, and opening either view sends nothing.
 */
test("the worker's page opens on its switch, Off · Shadow · On at Shadow, with its Shadow days of the 3 needed", async ({ page }) => {
  const stub = await stubOperations(page);
  await page.goto("/settings/operations?playbook=idling");
  const sw = page.getByRole("radiogroup", { name: "Idling switch" });
  await expect(sw.getByRole("radio", { name: "Shadow" })).toHaveAttribute("aria-checked", "true");
  await expect(sw.getByRole("radio", { name: "On" })).toBeEnabled();
  await expect(sw.getByRole("radio", { name: "Off" })).toBeEnabled();
  await expect(page.locator("[data-test='ops-mode']")).toContainText("2 of 3 since 12/05/2026");
  await expect(page.locator("[data-test='ops-promotion']")).toHaveCount(0);
  // The trucks the pilot is chosen from are on the page, one answer each.
  await expect(page.locator("[data-test='ops-list-1200']")).toBeVisible();
  expect(stub.calls.filter((c) => c.method !== "GET")).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
  expect(stub.unstubbed).toEqual([]);
});

test("the Automations list shows each worker as a card of short values — switch badge, Shadow days, the week, AI today — on a phone", async ({ page }) => {
  const stub = await stubOperations(page);
  await page.goto("/settings/operations");
  await expect(page.locator("[data-test='automation-idling']").first()).toHaveText("Idling");
  await expect(page.locator("[data-test='automation-switch-idling']").first()).toHaveText("Shadow");
  await expect(page.locator("[data-test='automation-shadow-idling']").first()).toHaveText("2 of 3");
  await expect(page.locator("[data-test='automation-closedAlone-idling']").first()).toHaveText("12");
  await expect(page.locator("[data-test='automation-ai-idling']").first()).toHaveText("$0.84");
  // In Shadow every truck is watched (`effectiveMode` never reads the pilot list there) — never "No trucks yet".
  await expect(page.locator("[data-test='automation-trucks-idling']").first()).toHaveText("All trucks (Shadow)");
  // A section title, as Follow-up rules' "Samsara warnings" — not an uppercase label.
  await expect(page.getByRole("heading", { name: "AI workers", level: 2 })).toHaveCSS("text-transform", "none");
  expect(stub.calls.filter((c) => c.method !== "GET")).toEqual([]);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "the page scrolls sideways").toBeLessThanOrEqual(0);
  expect(stub.unstubbed).toEqual([]);
});
