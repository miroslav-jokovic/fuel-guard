import { expect, test } from "@playwright/test";
import { IDLING_ID, NEEDS_CALL_ID, stubFollowUpsDesk } from "./fixtures/followUpsDesk";

/**
 * The AI worker's timeline on the desk row (OPERATIONS-ORCHESTRATOR-PLAN ORC-C5, D-ORC57, §7.3): on dispatch's desk
 * (D-ORC92) the idling case the worker handed to a person reads red for that reason, says who raised it and why in
 * its own words beside its source, and its run reads as turns in words — what it looked at, what it did, what it
 * decided, and the turn the standard rule stood in for — between the engine's own steps. Built, in Chromium, against
 * the stubbed API's raw JSON (`fixtures/followUpsDesk.ts`, `WORKER_RUN`).
 */
test.use({ hasTouch: false, isMobile: false });

test("an idling case the AI worker escalated shows its words and source, and the worker's turns in words", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto("/loads/follow-ups?view=all");
  await page.getByRole("tab", { name: /^Idling/ }).click();
  await page.locator("[data-follow-up-list]").getByText("Automatic check · idling").first().click();
  await expect(page).toHaveURL(new RegExp(`open=${IDLING_ID}`));
  const column = page.locator("[data-side-column='follow-up']");

  // The problem the worker authored: red for its own reason, its source, who raised it and its words.
  const kase = column.locator("[data-test='case']");
  await expect(kase.locator("[data-test='case-colour']")).toHaveText("Unresolved");
  await expect(kase.locator("[data-test='case-reason']")).toHaveText("The automatic check handed it to a person");
  await expect(kase.locator("[data-test='case-source']")).toHaveText("Opened from: Idle stop");
  const raised = kase.locator("[data-test='case-raised']");
  await expect(raised).toContainText("Handed to a person by Automatic check · idling");
  await expect(raised.locator("[data-test='case-raised-words']")).toHaveText("“No reply 30 minutes after the text and the engine is still on.”");
  await expect(raised).toContainText("What it saw: Still idling 70 minutes, no reply to the text.");

  // The run: held because the worker handed it on; three turns in words, between the engine's steps.
  const run = column.locator("[data-test='run']");
  await expect(run.locator("[data-test='run-state']")).toHaveText("Held — Handed to a person");
  const turns = run.locator("[data-test='run-turn']");
  await expect(turns).toHaveCount(3);
  await expect(turns.nth(0)).toHaveAttribute("data-ended", "decided");
  await expect(turns.nth(0).locator("[data-test='run-turn-line']")).toHaveText([
    "Looked at: vehicle now, driver on truck, weather at truck",
    // The tool call and the engine's act step it wrote are one line: in Shadow nothing is sent, and here the
    // executor would have refused it too (`wouldStop`), so the desk never claims a text `on` could not send.
    "Would have: notify driver — but it would have been stopped: Nothing can send this yet",
    "Decided: wait and check again — “Idling 40 minutes at 72°F with no load stop; texted the driver to shut down.”",
  ]);
  await expect(turns.nth(1)).toHaveAttribute("data-ended", "fell_back");
  await expect(turns.nth(1)).toContainText("The AI worker could not finish");
  await expect(turns.nth(1)).toContainText("The AI service did not answer; the standard rule decided instead.");
  await expect(turns.nth(2).locator("[data-test='run-turn-line']")).toHaveText([
    "Looked at: vehicle now",
    "Decided: hand it to a person — “Still idling 70 minutes, no reply to the text.”",
    "Why a person: “No reply 30 minutes after the text and the engine is still on.”",
  ]);

  // The engine's own steps keep their rows, in order around the turns; no "Used tool · done" row is left.
  const steps = run.locator("[data-test='run-step']");
  await expect(steps.first()).toHaveText(/Noticed · done/);
  await expect(steps.nth(1)).toContainText("Checked · held: Counting the idle minutes (×2)");
  await expect(steps.last()).toContainText("Escalated · held: Handed to a person");
  await expect(run).not.toContainText("Used tool");
  expect(stub.unstubbed).toEqual([]);
});

test("on a phone the worker's turns wrap inside the drawer, with nothing scrolling sideways", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/loads/follow-ups?view=all&category=idling&open=${IDLING_ID}`);
  const dialog = page.locator("[role='dialog']");
  await expect(dialog.locator("[data-test='run-turn']")).toHaveCount(3);
  const overflow = await dialog.locator("[data-test='run']").evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  expect(stub.unstubbed).toEqual([]);
});

test("a case whose driver cannot be texted says on the list and in the case that a person needs to call, with the number (ORC-C5b)", async ({ page }) => {
  const stub = await stubFollowUpsDesk(page);
  await page.setViewportSize({ width: 1920, height: 1000 });
  await page.goto("/loads/follow-ups?view=all");
  await page.getByRole("tab", { name: /^Idling/ }).click();
  const list = page.locator("[data-follow-up-list]");
  // On the list, before anything is opened: the state says it is a call.
  await expect(list.getByText("Needs a call — can't text")).toHaveCount(1);
  await list.getByText("Needs a call — can't text").click();
  await expect(page).toHaveURL(new RegExp(`open=${NEEDS_CALL_ID}`));

  const kase = page.locator("[data-side-column='follow-up'] [data-test='case']");
  await expect(kase.locator("[data-test='case-colour']")).toHaveText("Unresolved");
  await expect(kase.locator("[data-test='case-reason']")).toHaveText("The driver can't be texted: a person needs to call");
  const call = kase.locator("[data-test='case-needs-call']");
  await expect(call).toContainText("Needs a person to call");
  await expect(call.locator("[data-test='case-needs-call-why']")).toHaveText("Driver opted out of these messages");
  await expect(call).toContainText("Call MIKE JOHNSON 3 at");
  await expect(call.locator("[data-test='case-needs-call-tel']")).toHaveAttribute("href", /^tel:/);
  // The worker's own case (texts allowed) says nothing of the kind.
  await page.goto(`/loads/follow-ups?view=all&category=idling&open=${IDLING_ID}`);
  await expect(page.locator("[data-side-column='follow-up'] [data-test='case-colour']")).toHaveText("Unresolved");
  await expect(page.locator("[data-test='case-needs-call']")).toHaveCount(0);
  expect(stub.unstubbed).toEqual([]);
});
