import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { createMemoryHistory, createRouter } from "vue-router";
import type { BriefingDetail, BriefingList } from "@silvicom/shared";

/**
 * Briefings (ORC-R1): the reader's own past briefings, and one opened exactly as it was sent — its summary
 * and its figures. A failed read says so and is never "no briefings".
 */
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ apiFetch }));
vi.mock("@/components/ui/PageHeader.vue", () => ({ default: { template: "<header><slot /></header>" } }));
const Page = (await import("./OperationsBriefingsPage.vue")).default;

const ID = "11111111-1111-4111-8111-111111111111";
const LIST: BriefingList = {
  briefings: [{ id: ID, kind: "daily", title: "Daily operations briefing", periodLabel: "Tuesday 12/01/2026", status: "sent", sentAt: "2026-12-02T13:05:02Z", createdAt: "2026-12-02T13:05:00Z" }],
};
const DETAIL: BriefingDetail = {
  id: ID, status: "sent", sentAt: "2026-12-02T13:05:02Z", createdAt: "2026-12-02T13:05:00Z",
  record: {
    version: 1, kind: "daily", period: { from: "2026-12-01", to: "2026-12-01", label: "Tuesday 12/01/2026" },
    view: { idle: null, fuelProblems: null, followUps: null, connectors: { needingAttention: 0, feeds: [] }, onCallWithoutNumber: null, idleTrucks: null,
      tires: { trucks: 1, trailers: 0, stillOn: 1, rows: [{ kind: "truck", unit: "764", truck: null, driver: "Dee Hill", episodes: 2, hoursOn: 3.5, stillOn: true }] }, automations: null, shadow: null },
    facts: ["Period: Tuesday 12/01/2026.", "Follow-ups: 20 open (12 maintenance, 3 safety, 5 route)."],
    paragraphs: ["Twenty follow-ups are open; maintenance holds most."],
    prose: { source: "model", promptVersion: "v", model: "m", inputHash: null, requestId: null, inputTokens: 1, outputTokens: 1, fallbackReason: null },
    generatedAt: "2026-12-02T13:05:00Z",
  },
};

const mounted: VueWrapper[] = [];
afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
  apiFetch.mockReset();
});

async function render(at = "/operations/briefings") {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/operations/briefings", component: { template: "<div/>" } }] });
  await router.push(at);
  await router.isReady();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const w = mount(defineComponent({ setup: () => () => h(Page) }), { attachTo: document.body, global: { plugins: [router, [VueQueryPlugin, { queryClient: client }]] } });
  mounted.push(w);
  await flushPromises();
  return { w, router };
}

describe("OperationsBriefingsPage", () => {
  it("lists the reader's briefings with what they cover and whether they were sent", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: LIST });
    const { w } = await render();
    expect(apiFetch).toHaveBeenCalledWith("/api/briefings");
    expect(w.text()).toContain("Tuesday 12/01/2026");
    expect(w.text()).toContain("Daily operations briefing");
    expect(w.text()).toContain("Sent");
  });

  it("opens one from the URL, showing its summary and its figures as sent", async () => {
    apiFetch.mockImplementation(async (path: string) => ({ ok: true, status: 200, data: path === "/api/briefings" ? LIST : DETAIL }));
    await render(`/operations/briefings?b=${ID}`);
    expect(apiFetch).toHaveBeenCalledWith(`/api/briefings/${ID}`);
    expect(document.body.textContent).toContain("Twenty follow-ups are open; maintenance holds most.");
    expect(document.body.textContent).toContain("Follow-ups: 20 open (12 maintenance, 3 safety, 5 route).");
  });

  it("shows the lists the email carried — here the tire list, with its truck and driver", async () => {
    apiFetch.mockImplementation(async (path: string) => ({ ok: true, status: 200, data: path === "/api/briefings" ? LIST : DETAIL }));
    await render(`/operations/briefings?b=${ID}`);
    const text = document.body.textContent ?? "";
    expect(text).toContain("Tire pressure");
    for (const shown of ["764", "Truck tire alert", "Dee Hill", "3.5 h", "Still on"]) expect(text).toContain(shown);
    expect(text).not.toContain("Trucks that idled");
  });

  it("says a failed read failed, rather than showing an empty list", async () => {
    apiFetch.mockResolvedValue({ ok: false, status: 500, error: { code: "x", message: "Server error" } });
    const { w } = await render();
    expect(w.text()).not.toContain("No briefings yet");
    expect(w.text()).toContain("Could not load your briefings.");
  });
});
