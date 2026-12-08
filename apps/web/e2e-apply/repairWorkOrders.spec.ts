import { expect, test, type Page } from "@playwright/test";
import { stubRepairWorkOrders } from "./repairWorkOrdersStub";

/**
 * The Open work orders page with 360 repair work orders waiting for approval on top (REPAIR-WORKER-PLAN D-RW24,
 * D-RW25, RW-W2), built, in Chromium, against a stubbed API, at desk and phone width: the waiting orders are
 * listed above FleetPal's open list (an approved one is not), one opens in its drawer with the amount to
 * approve, Approve asks once and sends the version shown, Reject needs a reason, and nothing scrolls sideways.
 * Screenshots go to `E2E_SHOTS` when it is set (the PR's design check).
 */
const shot = async (page: Page, name: string) => {
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png`, fullPage: true });
};
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), "the page scrolls sideways").toBeLessThanOrEqual(0);

for (const [name, viewport] of [["desk", { width: 1440, height: 900 }], ["phone", { width: 390, height: 844 }]] as const) {
  test.describe(name, () => {
    test.use({ viewport });

    test("lists the orders waiting for approval above FleetPal's open list, and opens one with its amount", async ({ page }) => {
      const stub = await stubRepairWorkOrders(page);
      await page.goto("/shop/work-orders");
      const section = page.getByRole("region", { name: "Waiting for approval" });
      await expect(section).toBeVisible();
      await expect(section.getByRole("listitem")).toHaveCount(2);
      await expect(section).toContainText("Truck 702");
      await expect(section).toContainText("Trailer 5310");
      await expect(section).toContainText("$412.50");
      await expect(page.getByText("PM service A, oil and filters")).toBeVisible();
      await noSideways(page);
      await shot(page, `${name}-list`);

      await section.getByRole("button", { name: /Trailer 5310/ }).click();
      const drawer = page.getByRole("dialog");
      await expect(drawer).toContainText("above the $300.00 approved earlier");
      // D-RW33: the bill proposed only the repair class, so Approve waits for the other two.
      await expect(drawer.getByRole("button", { name: "Approve" })).toBeDisabled();
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
      await shot(page, `${name}-drawer`);
      expect(stub.unstubbed).toEqual([]);
    });

    test("Approve asks once, names the amount, and sends the version shown", async ({ page }) => {
      const stub = await stubRepairWorkOrders(page);
      await page.goto("/shop/work-orders?rwo=10000000-0000-4000-8000-000000000001");
      await page.getByRole("dialog").getByRole("button", { name: "Approve" }).click();
      await expect(page.getByText("Approve $412.50 for Truck 702?")).toBeVisible();
      await page.getByRole("dialog").filter({ hasText: "Approve $412.50 for Truck 702?" }).getByRole("button", { name: "Approve" }).click();
      await expect.poll(() => stub.calls).toEqual([
        { method: "POST", path: "/api/maintenance/repair-work-orders/10000000-0000-4000-8000-000000000001/approve", body: { version: 2 } },
      ]);
    });

    test("FleetPal's three fields: Approve waits for them, Edit sets them, and the start time goes as an instant", async ({ page }) => {
      const stub = await stubRepairWorkOrders(page);
      await page.goto("/shop/work-orders?rwo=10000000-0000-4000-8000-000000000002");
      const drawer = page.getByRole("dialog");
      await expect(drawer).toContainText("Before approving, set the priority and when the work began in Edit");
      await expect(drawer.getByRole("button", { name: "Approve" })).toBeDisabled();
      await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"));
      await shot(page, `${name}-needs-fields`);

      await drawer.getByRole("button", { name: "Edit" }).click();
      await drawer.getByLabel("Priority").selectOption("MEDIUM");
      await expect(drawer.getByLabel("Repair class")).toHaveValue("NON_SCHEDULED");
      await drawer.getByRole("group", { name: "For FleetPal" }).scrollIntoViewIfNeeded();
      await shot(page, `${name}-pickers`);
      await drawer.getByRole("button", { name: "Save" }).click();
      await expect.poll(() => stub.calls).toEqual([
        {
          method: "PATCH",
          path: "/api/maintenance/repair-work-orders/10000000-0000-4000-8000-000000000002",
          body: expect.objectContaining({ version: 2, priority: "MEDIUM", repairPriorityClass: "NON_SCHEDULED", started: null }),
        },
      ]);
      await noSideways(page);
    });

    test("Reject needs a reason before it sends", async ({ page }) => {
      const stub = await stubRepairWorkOrders(page);
      await page.goto("/shop/work-orders?rwo=10000000-0000-4000-8000-000000000001");
      const drawer = page.getByRole("dialog");
      await drawer.getByRole("button", { name: "Reject" }).click();
      const send = drawer.getByRole("button", { name: "Reject" });
      await expect(send).toBeDisabled();
      await drawer.getByLabel("Reason").fill("Tire is under warranty at the dealer");
      await shot(page, `${name}-reject`);
      await send.click();
      await expect.poll(() => stub.calls).toEqual([
        { method: "POST", path: "/api/maintenance/repair-work-orders/10000000-0000-4000-8000-000000000001/reject", body: { version: 2, reason: "Tire is under warranty at the dealer" } },
      ]);
    });
  });
}

test("with nothing waiting, the page reads as it did: no section", async ({ page }) => {
  const stub = await stubRepairWorkOrders(page, { orders: [] });
  await page.goto("/shop/work-orders");
  await expect(page.getByText("PM service A, oil and filters")).toBeVisible();
  await expect(page.getByRole("region", { name: "Waiting for approval" })).toHaveCount(0);
  expect(stub.unstubbed).toEqual([]);
});
