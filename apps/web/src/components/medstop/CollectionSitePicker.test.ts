import { describe, it, expect, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import type { MedstopSite } from "@silvicom/shared";
import CollectionSitePicker from "./CollectionSitePicker.vue";

/**
 * The site list of the order drawer (office review 2026-11-30): ten sites a page in Med-Stop's own
 * order, and a site's details open in a dialog before it is selected — the dialog says why there is no
 * phone or opening hours (Med-Stop's search sends neither; MEDSTOP-PLAN.md Q-MSO5).
 */
const site = (n: number, extra: Partial<MedstopSite> = {}): MedstopSite => ({
  id: `LOC-${n}`, name: `Site ${n}`, address: `${n} Main St`, city: "Chicago", state: "IL", zip: "60601", booked: n % 3, preferred: n === 1, rating: 5, ...extra,
});
const sites = Array.from({ length: 23 }, (_, i) => site(i + 1));
const rows = () => [...document.body.querySelectorAll("[data-site]")].map((b) => b.getAttribute("data-site"));
const button = (label: string) => [...document.body.querySelectorAll("button")].find((b) => b.textContent?.trim() === label) as HTMLButtonElement | undefined;

async function render(modelValue = "") {
  const w = mount(CollectionSitePicker, { props: { sites, modelValue }, attachTo: document.body });
  await flushPromises();
  return w;
}
beforeEach(() => {
  document.body.innerHTML = "";
});

describe("CollectionSitePicker", () => {
  it("shows ten sites a page, in Med-Stop's order", async () => {
    await render();
    expect(rows()).toEqual(sites.slice(0, 10).map((s) => s.id));
    button("Next")!.click();
    await flushPromises();
    expect(rows()).toEqual(sites.slice(10, 20).map((s) => s.id));
  });

  it("opens a site's details before selecting it, and selects only on the dialog's button", async () => {
    const w = await render();
    (document.body.querySelector('[data-site="LOC-4"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(w.emitted("update:modelValue")).toBeUndefined();
    const text = document.body.textContent ?? "";
    expect(text).toContain("4 Main St, Chicago, IL 60601");
    expect(text).toContain("4 of 23");
    expect(text).toContain("does not send the phone number or opening hours");
    button("Select this site")!.click();
    await flushPromises();
    expect(w.emitted("update:modelValue")).toEqual([["LOC-4"]]);
  });

  it("opens on the page that holds the site already picked (Order again)", async () => {
    await render("LOC-15");
    expect(rows()).toContain("LOC-15");
    expect(document.body.querySelector('[data-site="LOC-15"]')?.getAttribute("aria-current")).toBe("true");
  });
});
