import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import type { OperationsOverview, UserRole } from "@silvicom/shared";

/**
 * The Operations page (ORC-R2, D-ORC28): each check's mode, lists and day, the confirmations waiting on the desk,
 * the harm breaker, open cases by colour linked to their desks, and the feeds the checks read with their breaker —
 * every link shown exactly when its page opens for the reader.
 */
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ apiFetch }));
vi.mock("@/components/ui/PageHeader.vue", () => ({ default: { template: "<header><slot /><slot name='actions' /></header>" } }));
vi.mock("@/stores/session", async () => {
  const { fakeSession } = await import("@/testing/fakeSession");
  const s = fakeSession("admin");
  return { useSessionStore: () => s, __session: s };
});
const Page = (await import("./OperationsPage.vue")).default;

const zero = { green: 0, yellow: 0, red: 0, gray: 0 };
const OVERVIEW: OperationsOverview = {
  day: "2026-12-03",
  global: { disabled: false, reason: null },
  orgCap: null,
  playbooks: [
    {
      key: "idling", version: 2, label: "Idling", caseCategory: "idling", mode: "confirm",
      pilot: { vehicles: 12, all: false }, holdout: { vehicles: 10 },
      today: { runs: 31, wouldAct: 0, acted: 7, held: 4 }, awaitingConfirm: 3,
      harmBreaker: { lowered: false, lastTrippedAt: null }, sources: ["samsara_idle"],
    },
  ],
  cases: [
    { category: "maintenance", colours: { ...zero, red: 2, yellow: 5 } },
    { category: "idling", colours: { ...zero, yellow: 3, gray: 1 } },
    { category: "safety", colours: zero },
    { category: "compliance", colours: zero },
    { category: "route", colours: zero },
  ],
  connectors: [
    { source: "samsara_idle", feed: "idle", label: "Idle time", state: "late", ageMinutes: 300, targetMinutes: 60, lastSuccessAt: "2026-12-03T10:00:00Z", lead: "Idle time last arrived 5 hours ago.", breakerOpen: true, readBy: ["idling"] },
  ],
};

const mounted: VueWrapper[] = [];
beforeEach(() => setActivePinia(createPinia()));
afterEach(async () => {
  while (mounted.length) mounted.pop()!.unmount();
  apiFetch.mockReset();
  ((await import("@/stores/session")) as unknown as { __session: { role: UserRole } }).__session.role = "admin";
});

const PAGES = ["/operations", "/operations/briefings", "/operations/review", "/settings/operations", "/shop/follow-ups", "/safety/follow-ups", "/loads/follow-ups"];
async function render(answer: unknown, role: UserRole = "admin") {
  ((await import("@/stores/session")) as unknown as { __session: { role: UserRole } }).__session.role = role;
  apiFetch.mockResolvedValue(answer);
  const router = createRouter({ history: createMemoryHistory(), routes: PAGES.map((path) => ({ path, component: { template: "<div/>" } })) });
  await router.push("/operations");
  await router.isReady();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const w = mount(defineComponent({ setup: () => () => h(Page) }), { attachTo: document.body, global: { plugins: [router, [VueQueryPlugin, { queryClient: client }]] } });
  mounted.push(w);
  await flushPromises();
  return w;
}
const hrefs = (w: VueWrapper) => w.findAll("a").map((a) => a.attributes("href"));

describe("OperationsPage", () => {
  it("shows each check's mode, lists and day, and links its waiting confirmations to the desk that works them", async () => {
    const w = await render({ ok: true, data: OVERVIEW });
    expect(apiFetch).toHaveBeenCalledWith("/api/operations/overview");
    const checks = w.find("[data-test='ops-checks']");
    expect(checks.text()).toContain("Idling");
    expect(checks.text()).toContain("Confirm");
    expect(checks.text()).toContain("Pilot: 12 trucks, holdout: 10 trucks");
    expect(w.find("[data-test='ops-check-today']").text()).toBe("31 started · 0 would act · 7 acted · 4 held");
    expect(checks.text()).toContain("Not tripped");
    expect(w.find("[data-test='ops-check-confirm']").attributes("href")).toBe("/loads/follow-ups?category=idling");
    expect(hrefs(w)).toEqual(expect.arrayContaining(["/settings/operations?playbook=idling", "/operations/review?playbook=idling", "/operations/briefings"]));
  });

  it("offers a fleet manager no settings link: a check's settings are the admin's (Q-ORC7)", async () => {
    const w = await render({ ok: true, data: OVERVIEW }, "fleet_manager");
    expect(hrefs(w)).not.toContain("/settings/operations?playbook=idling");
    expect(w.find("[data-test='ops-checks']").text()).toContain("Idling");
  });

  it("totals the open cases by colour and links each category to its own desk", async () => {
    const w = await render({ ok: true, data: OVERVIEW });
    const totals = w.find("[data-test='ops-case-totals']").text();
    expect(totals).toMatch(/Unresolved\s*2/);
    expect(totals).toMatch(/Waiting\s*8/);
    expect(totals).toMatch(/False or no data\s*1/);
    expect(hrefs(w)).toEqual(expect.arrayContaining(["/shop/follow-ups?category=maintenance", "/safety/follow-ups?category=safety", "/loads/follow-ups?category=route"]));
  });

  it("says a late feed has paused the checks that read it", async () => {
    const w = await render({ ok: true, data: OVERVIEW });
    const feeds = w.find("[data-test='ops-feeds']").text();
    expect(feeds).toContain("Idle time");
    expect(feeds).toContain("Late");
    expect(feeds).toContain("Paused: data too old");
    expect(feeds).toContain("Read by Idling");
  });

  it("says when the harm breaker put a check back to Shadow, and when automation is off for everyone", async () => {
    const tripped = structuredClone(OVERVIEW);
    tripped.playbooks[0]!.harmBreaker = { lowered: true, lastTrippedAt: "2026-12-02T16:00:00Z" };
    tripped.global = { disabled: true, reason: "Paused by support." };
    const w = await render({ ok: true, data: tripped });
    expect(w.find("[data-test='ops-checks']").text()).toContain("Tripped: back in Shadow");
    expect(w.find("[data-test='ops-global-off']").text()).toContain("Paused by support.");
  });

  it("says it could not load rather than drawing zeros", async () => {
    const w = await render({ ok: false, error: { code: "internal", message: "boom" } });
    expect(w.text()).toContain("Could not load the operations overview.");
    expect(w.find("[data-test='ops-checks']").exists()).toBe(false);
  });
});
