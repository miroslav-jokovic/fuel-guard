import { expect, test } from "@playwright/test";
import { stubFollowUpsDesk, LINE_IDS } from "./fixtures/followUpsDesk";

/**
 * The desk shows a follow-up as a CASE (OPERATIONS-ORCHESTRATOR-PLAN ORC-C3): its colour with the reason
 * (D-ORC9), the signal it came from and the rung its ladder reached (D-ORC7, D-ORC22), the run working it
 * (ORC-K4a's timeline), and every message about it with what became of each (D-ORC17) — built, in Chromium, against the stubbed API's raw JSON.
 * The first line is a playbook's case on rung 1; a Samsara rule line says only its colour.
 */
test.use({ hasTouch: false, isMobile: false });

test("a playbook's case opens with its colour and why, its source, its rung, its run's history, and its messages with what became of each", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto(`/shop/follow-ups?view=all&open=${LINE_IDS[0]}`);
  const column = page.locator("[data-side-column='follow-up']");
  const kase = column.locator("[data-test='case']");
  await expect(kase.locator("[data-test='case-colour']")).toHaveText("Unresolved");
  await expect(kase.locator("[data-test='case-reason']")).toHaveText("The automatic check ran out of attempts");
  await expect(kase.locator("[data-test='case-source']")).toHaveText("Opened from: Idle stop");
  await expect(kase.locator("[data-test='case-ladder']")).toContainText("Escalated: rung 1");

  // The run: held after its last attempt; three minutes of counting read as one row.
  const run = column.locator("[data-test='run']");
  await expect(run.locator("[data-test='run-state']")).toHaveText("Held — Ran out of attempts");
  const steps = run.locator("[data-test='run-step']");
  await expect(steps).toHaveCount(4);
  // The playbook's own hold, in the words its declaration gives (holdLabels, ORC-C4).
  await expect(steps.nth(1)).toContainText("Checked · held: Counting the idle minutes (×3)");
  await expect(steps.nth(2)).toContainText("Acted · done");

  const messages = column.locator("[data-test='message']");
  await expect(messages).toHaveCount(3);
  // Newest first: the driver's reply, the text that failed, the app message he read.
  await expect(messages.nth(0)).toContainText("Reply · Text · MIKE JOHNSON 0");
  await expect(messages.nth(0)).toContainText("Replied");
  await expect(messages.nth(0)).toContainText("not tagged to this case");
  await expect(messages.nth(1)).toContainText("Text · Automatic check · idling");
  await expect(messages.nth(1)).toContainText("Failed");
  await expect(messages.nth(2)).toContainText("Driver app · Automatic check · idling");
  await expect(messages.nth(2)).toContainText("Read");
  expect(stub.unstubbed).toEqual([]);
});

test("a Samsara rule line says its colour and nothing a playbook would add", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto(`/shop/follow-ups?view=all&open=${LINE_IDS[1]}`);
  const kase = page.locator("[data-side-column='follow-up'] [data-test='case']");
  await expect(kase.locator("[data-test='case-colour']")).toHaveText("Waiting");
  await expect(kase.locator("[data-test='case-source']")).toHaveCount(0);
  await expect(kase.locator("[data-test='case-ladder']")).toHaveCount(0);
  await expect(page.locator("[data-side-column='follow-up'] [data-test='run']")).toHaveCount(0);
  await expect(page.locator("[data-side-column='follow-up'] [data-test='messages']")).toContainText("No messages to or from the driver since this started.");
  expect(stub.unstubbed).toEqual([]);
});

test("on a phone the case and its messages fit the drawer, with nothing scrolling sideways", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/shop/follow-ups?view=all&open=${LINE_IDS[0]}`);
  const dialog = page.locator("[role='dialog']");
  await expect(dialog.locator("[data-test='case-colour']")).toHaveText("Unresolved");
  await expect(dialog.locator("[data-test='message']")).toHaveCount(3);
  const overflow = await dialog.locator("[data-test='messages']").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  expect(stub.unstubbed).toEqual([]);
});
