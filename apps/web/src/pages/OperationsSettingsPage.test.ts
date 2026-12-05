import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { answerConfirm } from "@silvicom/ui/testing";
import type { OpsPlaybookSettingsView } from "@silvicom/shared";

/**
 * Settings › Automations (ORC-R2b, D-ORC50; ORC-R5b, Q-ORC36): the switch Off · Shadow · On — turning down is one click
 * and a confirm, turning up a confirm and the app's own password prompt — and no evidence ladder anywhere on the page;
 * without a worker in the link, the Automations card: one row per automation with its switch, trucks and budget today.
 */
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ apiFetch }));
vi.mock("@/lib/stepUp", () => ({ verifyStepUp: async () => "verified" }));
vi.mock("@/components/ui/PageHeader.vue", () => ({ default: { template: "<header><slot /></header>" } }));
vi.mock("@/composables/useVehicles", async () => {
  const { ref } = await import("vue");
  return { useVehiclesQuery: () => ({ data: ref([]), isLoading: ref(false), isFetching: ref(false), error: ref(null), refetch: vi.fn() }) };
});
const Page = (await import("./OperationsSettingsPage.vue")).default;

function view(over: Partial<OpsPlaybookSettingsView> = {}): OpsPlaybookSettingsView {
  return {
    playbook: { key: "idling", version: 1, actions: ["messaging.message_driver"], ceiling: "act", declared: { limits: { perDriverPerDay: 3, perOrgPerDay: 600 }, escalation: [] } },
    settings: { mode: "watch", saved: true, pilotVehicleIds: [], holdoutVehicleIds: [], pilotAll: false, limits: null, escalationMinutes: null, updatedAt: null },
    orgCap: null,
    global: { disabled: false, reason: null },
    effective: { mode: "watch", limits: { perDriverPerDay: 3, perOrgPerDay: 600 }, escalation: { rungs: [], source: "declared", ignored: null } },
    switch: { position: "shadow", raiseNeedsFreshSignIn: true },
    aiToday: { playbookMicroUsd: 840_000, orgMicroUsd: 840_000, ceilingMicroUsd: 25_000_000 },
    week: { from: "2026-11-28", to: "2026-12-04", closedAlone: 12, closedLegit: 3, escalated: 2, reopened: 1, fallbackTurns: 1, aiCostMicroUsd: 4_210_000 },
    ...over,
  };
}

const mounted: VueWrapper[] = [];
beforeEach(() => setActivePinia(createPinia()));
afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
  apiFetch.mockReset();
});

async function render(at = "/settings/operations?playbook=idling") {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/settings/operations", component: { template: "<div/>" } }] });
  await router.push(at);
  await router.isReady();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const w = mount(defineComponent({ setup: () => () => h(Page) }), { attachTo: document.body, global: { plugins: [router, [VueQueryPlugin, { queryClient: client }]] } });
  mounted.push(w);
  await flushPromises();
  return w;
}
const button = (w: VueWrapper, test: string) => w.find(`[data-test='${test}']`);

describe("OperationsSettingsPage", () => {
  it("shows the switch at Shadow, with no evidence and no promotion on the page", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: view() });
    const w = await render();
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "GET" });
    expect(button(w, "ops-switch-shadow").attributes("aria-pressed")).toBe("true");
    expect(button(w, "ops-switch-on").attributes("disabled")).toBeUndefined();
    expect(w.find("[data-test='ops-promotion']").exists()).toBe(false);
    expect(w.text()).not.toMatch(/evidence|promot/i);
  });

  it("turning on is a confirm, then the app's password prompt when the API asks for a fresh sign-in", async () => {
    apiFetch.mockImplementation(async (_path: string, o?: { method?: string }) =>
      o?.method === "PUT"
        ? { ok: false, status: 401, error: { code: "step_up_required", message: "Turning a check up needs you to sign in again." } }
        : { ok: true, status: 200, data: view() },
    );
    const asked = answerConfirm(true);
    const w = await render();
    await button(w, "ops-switch-on").trigger("click");
    await flushPromises();
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ title: "Turn on Idling?", tone: "danger" }));
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "PUT", body: { mode: "act", from: "watch" } });
    expect(document.body.textContent).toContain("Turning a check up needs you to sign in again.");
  });

  it("turning off is one click and a confirm, sent as a lowering from the mode seen", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: view({ settings: { ...view().settings, mode: "act" }, switch: { position: "on", raiseNeedsFreshSignIn: true } }) });
    const asked = answerConfirm(true);
    const w = await render();
    await button(w, "ops-switch-off").trigger("click");
    await flushPromises();
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ title: "Turn off Idling?", tone: "danger" }));
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "PUT", body: { mode: "off", from: "act" } });
  });

  const LIST = { playbooks: [{ key: "idling", version: 1, label: "Idling", caseCategory: "idling", reviewSection: "maintenance", effectiveMode: "watch", canConfigure: true, canReview: true }] };
  const answer = (v: OpsPlaybookSettingsView) => async (path: string, o?: { method?: string }) =>
    path === "/api/ops/playbooks" ? { ok: true, status: 200, data: LIST } : o?.method === "PUT" ? { ok: true, status: 200, data: view({ settings: { ...v.settings, mode: "off" }, switch: { position: "off", raiseNeedsFreshSignIn: true } }) } : { ok: true, status: 200, data: v };

  it("without a worker in the link, lists each automation the runner loads with its switch, trucks and AI budget today (Q-ORC36)", async () => {
    apiFetch.mockImplementation(answer(view()));
    const w = await render("/settings/operations");
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks", { method: "GET" });
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "GET" });
    expect(button(w, "automation-idling").text()).toBe("Idling");
    expect(button(w, "ops-switch-shadow").attributes("aria-pressed")).toBe("true");
    expect(button(w, "automation-trucks-idling").text()).toBe("No trucks yet");
    expect(button(w, "automation-ai-idling").text()).toBe("$0.84 of $25.00 today");
    // D-ORC58's six figures, as the API read them for the row — never recounted here.
    expect(button(w, "automation-week-idling").text()).toBe("12 closed on its own · 3 needed no action · 2 escalated · 1 reopened · 1 turn by the fixed rule · AI $4.21");
  });

  it("names the other automations' spend when the shared ceiling holds more than this worker's, and every-truck coverage", async () => {
    apiFetch.mockImplementation(answer(view({ settings: { ...view().settings, pilotAll: true }, aiToday: { playbookMicroUsd: 840_000, orgMicroUsd: 3_100_000, ceilingMicroUsd: 25_000_000 } })));
    const w = await render("/settings/operations");
    expect(button(w, "automation-trucks-idling").text()).toBe("Every truck");
    expect(button(w, "automation-ai-idling").text()).toBe("$0.84 of $25.00 today ($3.10 with the other automations)");
  });

  it("turning a worker off from its row is the same one click and a confirm", async () => {
    apiFetch.mockImplementation(answer(view({ settings: { ...view().settings, mode: "act" }, switch: { position: "on", raiseNeedsFreshSignIn: true } })));
    const asked = answerConfirm(true);
    const w = await render("/settings/operations");
    await button(w, "ops-switch-off").trigger("click");
    await flushPromises();
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ title: "Turn off Idling?", tone: "danger" }));
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "PUT", body: { mode: "off", from: "act" } });
  });
});
