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
    shadowDays: { counted: 2, since: "2026-12-05", needed: 3, wrongFactOn: null },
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
/** One position of the worker's switch (`AppSegmentedControl`: a radio per position). */
const position = (w: VueWrapper, label: string) => w.findAll("[data-test='ops-switch'] [role='radio']").find((b) => b.text() === label)!;
/** Opens a row's menu (teleported to the body) and clicks one of its items. */
async function fromMenu(w: VueWrapper, rowName: string, item: string): Promise<void> {
  await w.find(`button[aria-label='${rowName} actions']`).trigger("click");
  await flushPromises();
  (document.querySelector(`[data-test='${item}']`) as HTMLButtonElement).click();
  await flushPromises();
}

describe("OperationsSettingsPage", () => {
  it("shows the switch at Shadow, with no evidence and no promotion on the page", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: view() });
    const w = await render();
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "GET" });
    expect(position(w, "Shadow").attributes("aria-checked")).toBe("true");
    expect(position(w, "On").attributes("disabled")).toBeUndefined();
    // ORC-I2: the Shadow days of the 3 needed, first among the facts beside the switch.
    expect(w.find("[data-test='ops-mode']").text()).toContain("Shadow days2 of 3 since 12/05/2026");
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
    await position(w, "On").trigger("click");
    await flushPromises();
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ title: "Turn on Idling?", tone: "danger" }));
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "PUT", body: { mode: "act", from: "watch" } });
    expect(document.body.textContent).toContain("Turning a check up needs you to sign in again.");
  });

  it("turning off is one click and a confirm, sent as a lowering from the mode seen", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: view({ settings: { ...view().settings, mode: "act" }, switch: { position: "on", raiseNeedsFreshSignIn: true } }) });
    const asked = answerConfirm(true);
    const w = await render();
    await position(w, "Off").trigger("click");
    await flushPromises();
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ title: "Turn off Idling?", tone: "danger" }));
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "PUT", body: { mode: "off", from: "act" } });
  });

  it("the worker's page states its whole week and the AI budget all workers share, as the API read them (D-ORC58, Q-ORC36)", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: view({ aiToday: { playbookMicroUsd: 840_000, orgMicroUsd: 3_100_000, ceilingMicroUsd: 25_000_000 } }) });
    const t = (await render()).find("[data-test='ops-week']").text();
    for (const shown of ["11/28/2026 – 12/04/2026", "Closed on its own12", "Needed no action3", "Escalated to a person2", "Reopened within 24 hours1", "Turns by the fixed rule1", "AI cost, 7 days$4.21", "AI today$0.84", "Shared budget today$3.10 of $25.00"])
      expect(t).toContain(shown);
  });

  it("a wrong fact since the release shows the count as restarted, naming the day, on the page and in the list (D-ORC118)", async () => {
    const restarted = view({ shadowDays: { counted: 0, since: "2026-12-05", needed: 3, wrongFactOn: "2026-12-05" } });
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: restarted });
    expect((await render()).find("[data-test='ops-mode']").text()).toContain("Shadow daysRestarted — wrong fact on 12/05/2026");
    apiFetch.mockImplementation(answer(restarted));
    expect(button(await render("/settings/operations"), "automation-shadow-idling").text()).toBe("Restarted");
  });

  it("a cancelled confirm sends nothing and leaves the switch where it was", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: view() });
    answerConfirm(false);
    const w = await render();
    await position(w, "Off").trigger("click");
    await flushPromises();
    expect(apiFetch).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "PUT" }));
    expect(position(w, "Shadow").attributes("aria-checked")).toBe("true");
  });

  const LIST = { playbooks: [{ key: "idling", version: 1, label: "Idling", caseCategory: "idling", reviewSection: "maintenance", effectiveMode: "watch", canConfigure: true, canReview: true }] };
  const answer = (v: OpsPlaybookSettingsView) => async (path: string, o?: { method?: string }) =>
    path === "/api/ops/playbooks" ? { ok: true, status: 200, data: LIST } : o?.method === "PUT" ? { ok: true, status: 200, data: view({ settings: { ...v.settings, mode: "off" }, switch: { position: "off", raiseNeedsFreshSignIn: true } }) } : { ok: true, status: 200, data: v };

  it("without a worker in the link, lists each worker the runner loads with short cells: its switch badge, Shadow days, trucks, the week's figures and AI today (Q-ORC36, ORC-I2)", async () => {
    apiFetch.mockImplementation(answer(view()));
    const w = await render("/settings/operations");
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks", { method: "GET" });
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "GET" });
    expect(button(w, "automation-idling").text()).toBe("Idling");
    expect(button(w, "automation-switch-idling").text()).toBe("Shadow");
    expect(button(w, "automation-shadow-idling").text()).toBe("2 of 3");
    // In Shadow the pilot list is never read: every truck is watched (`effectiveMode`, coordinator's check 12-05).
    expect(button(w, "automation-trucks-idling").text()).toBe("All trucks (Shadow)");
    // D-ORC58's figures, one per cell, as the API read them for the row — never recounted here.
    expect(["closedAlone", "escalated"].map((k) => button(w, `automation-${k}-idling`).text())).toEqual(["12", "2"]);
    expect(button(w, "automation-ai-idling").text()).toBe("$0.84");
  });

  it("names the pilot list only once a worker is On, and no trucks when it is Off", async () => {
    const at = (mode: "act" | "off", pilot: string[]) => view({ settings: { ...view().settings, pilotVehicleIds: pilot }, effective: { ...view().effective, mode } });
    apiFetch.mockImplementation(answer(at("act", [])));
    expect(button(await render("/settings/operations"), "automation-trucks-idling").text()).toBe("No trucks yet");
    apiFetch.mockImplementation(answer(at("act", ["v1", "v2"])));
    expect(button(await render("/settings/operations"), "automation-trucks-idling").text()).toBe("2 trucks");
    apiFetch.mockImplementation(answer(at("off", ["v1"])));
    expect(button(await render("/settings/operations"), "automation-trucks-idling").text()).toBe("None (Off)");
  });

  it("titles the table as a section, as Follow-up rules does — not an uppercase label", async () => {
    apiFetch.mockImplementation(answer(view()));
    const h = (await render("/settings/operations")).find("h2.text-lg");
    expect(h.text()).toBe("AI workers");
    expect(h.classes()).not.toContain("uppercase");
  });

  it("shows every-truck coverage, and a worker whose Shadow start is not named as not counted", async () => {
    apiFetch.mockImplementation(
      answer(view({ settings: { ...view().settings, pilotAll: true }, effective: { ...view().effective, mode: "act" }, aiToday: { playbookMicroUsd: 840_000, orgMicroUsd: 3_100_000, ceilingMicroUsd: 25_000_000 }, shadowDays: { counted: 0, since: null, needed: 3, wrongFactOn: null } })),
    );
    const w = await render("/settings/operations");
    expect(button(w, "automation-trucks-idling").text()).toBe("Every truck");
    expect(button(w, "automation-shadow-idling").text()).toBe("Not counted");
  });

  it("turning a worker off from its row's menu is the same one click and a confirm", async () => {
    apiFetch.mockImplementation(answer(view({ settings: { ...view().settings, mode: "act" }, switch: { position: "on", raiseNeedsFreshSignIn: true } })));
    const asked = answerConfirm(true);
    const w = await render("/settings/operations");
    await fromMenu(w, "Idling", "automation-off-idling");
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ title: "Turn off Idling?", tone: "danger" }));
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "PUT", body: { mode: "off", from: "act" } });
  });
});
