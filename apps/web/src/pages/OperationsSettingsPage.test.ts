import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { answerConfirm } from "@silvicom/ui/testing";
import type { OpsPlaybookSettingsView } from "@silvicom/shared";

/**
 * Settings › Automatic checks (ORC-R2b, D-ORC32, D-ORC34): the evidence beside its lower bound, every refusal in
 * plain words, the fresh sign-in through the app's own password prompt, counsel's attestation when the next step
 * is `act` of a driver-facing check, and lowering as one click and a confirm.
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
    evidence: {
      counts: { reviewed: 100, real: 95, reviewedDays: 3, confirmed: 0, approvedUnchanged: 0, confirmedDays: 0, harmful: 0, harmUnchecked: 2 },
      unrecorded: [],
      since: null,
      versions: { from: 1, to: 1 },
      lowerBound: { real: 0.8882, approvedUnchanged: null },
      expired: 0,
    },
    promotion: { to: "confirm", allowed: false, refusals: ["span_too_short", "harm_unchecked", "pilot_empty", "holdout_empty"], needsAttestation: false, needsFreshSignIn: true },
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
  it("shows each rate beside its lower bound and says every refusal in plain words, with promotion off", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: view() });
    const w = await render();
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "GET" });
    expect(w.text()).toContain("95% (95 of 100), at least 88%");
    const refusals = w.find("[data-test='ops-refusals']").text();
    expect(refusals).toContain("do not yet span 7 calendar days");
    expect(refusals).toContain("could not be checked for harm");
    expect(refusals).toContain("The pilot list is empty");
    expect(refusals).toContain("The holdout list is empty");
    expect(button(w, "ops-promote").attributes("disabled")).toBeDefined();
  });

  it("a promotion refused for a fresh sign-in opens the app's password prompt instead of an error", async () => {
    apiFetch.mockImplementation(async (_path: string, o?: { method?: string }) =>
      o?.method === "POST"
        ? { ok: false, status: 401, error: { code: "step_up_required", message: "Confirm your password to promote this check." } }
        : { ok: true, status: 200, data: view({ promotion: { to: "confirm", allowed: true, refusals: [], needsAttestation: false, needsFreshSignIn: true } }) },
    );
    const w = await render();
    await button(w, "ops-promote").trigger("click");
    await flushPromises();
    (document.querySelector("#ops-promote-form") as HTMLFormElement).requestSubmit();
    await flushPromises();
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/promote", { method: "POST", body: { from: "watch" } });
    expect(document.body.textContent).toContain("Confirm your password to promote this check.");
  });

  it("asks for counsel's reference and date before acting on drivers, and will not send without them", async () => {
    apiFetch.mockResolvedValue({
      ok: true,
      status: 200,
      data: view({ settings: { ...view().settings, mode: "confirm" }, promotion: { to: "act", allowed: true, refusals: [], needsAttestation: true, needsFreshSignIn: true } }),
    });
    const w = await render();
    await button(w, "ops-promote").trigger("click");
    await flushPromises();
    const submit = () => document.querySelector("[data-test='ops-promote-submit']") as HTMLButtonElement;
    expect(document.body.textContent).toContain("Counsel's review");
    expect(submit().disabled).toBe(true);
    const reference = document.querySelector("[data-test='ops-attestation-reference']") as HTMLInputElement;
    reference.value = "Smith LLP memo 2026-114";
    reference.dispatchEvent(new Event("input"));
    await flushPromises();
    // A reference alone is not an attestation: the date the review was given is part of it (0703).
    expect(submit().disabled).toBe(true);
  });

  it("lowering is one click and a confirm, sent as a lowering from the mode seen", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: view({ settings: { ...view().settings, mode: "confirm" } }) });
    const asked = answerConfirm(true);
    const w = await render();
    await button(w, "ops-lower-watch").trigger("click");
    await flushPromises();
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ title: "Lower Idling to Watch?", tone: "danger" }));
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/playbooks/idling/settings", { method: "PUT", body: { mode: "watch", from: "confirm" } });
  });

  it("without a check named in the link it says it cannot list them, and guesses none", async () => {
    const w = await render("/settings/operations");
    expect(apiFetch).not.toHaveBeenCalled();
    expect(button(w, "ops-no-playbook").exists()).toBe(true);
  });
});
