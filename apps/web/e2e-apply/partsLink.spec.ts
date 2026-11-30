import { expect, test } from "@playwright/test";
import { CARRIER, partOneLink, stubApi, TOKEN } from "./stubApi";

/**
 * A link the office sent for the document photos only (ADD-AND-SEND-PLAN.md AS-3, D-AS9), in a real
 * browser, against the built page.
 *
 *   · It opens on the photo list, even though Part 1 and the permissions are unfinished — they were not sent.
 *   · "I'm done" ends the visit on "That's everything for now", which promises no application link.
 *   · Nothing on the way writes a draft: the page asks the server for the bundle and nothing else.
 */
const url = `/apply/${TOKEN}`;

test("a photos-only link opens on the photos and ends on everything-done", async ({ page }) => {
  const base = partOneLink() as Record<string, unknown> & { phases: Record<string, unknown> };
  const stub = await stubApi(page, {
    ...base,
    phases: { ...base.phases, requestedParts: ["documents"] },
    offeredDocumentSlots: ["medical_card", "twic", "passport"],
  });
  await page.goto(url);

  await expect(page.getByRole("heading", { name: `Photos for ${CARRIER}` })).toBeVisible();
  await expect(page.locator('[data-document-slot="passport"]')).toBeVisible();
  // Part 1 was not sent, so none of it is asked, and neither is "what this involves".
  await expect(page.getByRole("heading", { name: "About you" })).toHaveCount(0);

  await page.getByRole("button", { name: "I'm done" }).click();
  await expect(page.getByText("That's everything for now")).toBeVisible();
  // The permissions wait promises an application link a parts link may never be sent.
  await expect(page.getByText("We have your permissions")).toHaveCount(0);

  const asked = [...new Set(stub.state.calls.map((c) => `${c.method} ${c.path.replace(`/${TOKEN}`, "")}`))];
  expect(asked.filter((a) => a.startsWith("PUT") || a.includes("/draft"))).toEqual([]);
  expect(stub.state.unstubbed).toEqual([]);
});
