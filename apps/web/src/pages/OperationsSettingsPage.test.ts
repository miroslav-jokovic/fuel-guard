import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { answerConfirm } from "@silvicom/ui/testing";
import type { OpsPlaybookSettingsView } from "@silvicom/shared";

/**
 * Settings › Automatic checks (ORC-R2b, D-ORC50): the switch Off · Shadow · On — turning down is one click and a
 * confirm, turning up a confirm and the app's own password prompt — and no evidence ladder anywhere on the page.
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

  it("without a check named in the link it says it cannot list them, and guesses none", async () => {
    const w = await render("/settings/operations");
    expect(apiFetch).not.toHaveBeenCalled();
    expect(button(w, "ops-no-playbook").exists()).toBe(true);
  });
});
