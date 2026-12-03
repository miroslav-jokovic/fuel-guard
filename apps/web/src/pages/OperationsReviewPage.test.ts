import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import type { OpsReviewItem, OpsReviewSample } from "@silvicom/shared";

/**
 * Review decisions (ORC-R2b, D-ORC31): the day's sample with how many are done and left, a decision read back
 * with what the check saw, a verdict posted as lane K's request, and no grading of an action the caller
 * approved themselves.
 */
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ apiFetch }));
vi.mock("@/components/ui/PageHeader.vue", () => ({ default: { template: "<header><slot /></header>" } }));
const Page = (await import("./OperationsReviewPage.vue")).default;

const RUN = "11111111-1111-4111-8111-111111111111";
const item = (n: number, over: Partial<OpsReviewItem> = {}): OpsReviewItem => ({
  runId: RUN, runCreatedAt: "2026-12-02T15:00:00.000Z", stepKey: `act_${n}`, attempt: 1, version: 1, decision: "act", outcome: "would_act",
  holdReason: null, at: "2026-12-02T15:20:00.000Z", why: "sampled",
  facts: { unitNumber: "1204", idleMinutes: 27, gate: { airTempF: 41, stops: [{ id: "s" }] } }, factsOmittedBytes: null,
  myVerdict: null, reviewers: 0, ownApproval: false, ...over,
});
const SAMPLE: OpsReviewSample = {
  playbook: "idling", day: "2026-12-02", seed: "org|idling|2026-12-02", section: "maintenance", holdLabels: {}, truncated: false,
  items: [item(1), item(2, { myVerdict: "real", reviewers: 1 }), item(3, { ownApproval: true, outcome: "acted" })],
};

const mounted: VueWrapper[] = [];
beforeEach(() => setActivePinia(createPinia()));
afterEach(() => {
  while (mounted.length) mounted.pop()!.unmount();
  apiFetch.mockReset();
});

async function render(at: string) {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/operations/review", component: { template: "<div/>" } }] });
  await router.push(at);
  await router.isReady();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const w = mount(defineComponent({ setup: () => () => h(Page) }), { attachTo: document.body, global: { plugins: [router, [VueQueryPlugin, { queryClient: client }]] } });
  mounted.push(w);
  await flushPromises();
  return { w, router };
}

describe("OperationsReviewPage", () => {
  it("counts the day's done and left, leaving out what the caller approved themselves", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: SAMPLE });
    const { w } = await render("/operations/review?playbook=idling");
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/reviews/sample?playbook=idling");
    const counts = w.find("[data-test='ops-review-counts']").text();
    expect(counts).toMatch(/Done\s*1/);
    expect(counts).toMatch(/Left\s*1/);
    expect(counts).toMatch(/Approved by you\s*1/);
  });

  it("reads a decision back in words and posts the verdict as the API's request", async () => {
    apiFetch.mockImplementation(async (path: string) =>
      path === "/api/ops/reviews" ? { ok: true, status: 200, data: { reviewId: "22222222-2222-4222-8222-222222222222", demoted: false } } : { ok: true, status: 200, data: SAMPLE },
    );
    await render(`/operations/review?playbook=idling&d=${RUN}:act_1:1`);
    const facts = document.querySelector("[data-test='ops-review-facts']")!.textContent!;
    expect(facts).toContain("Unit number");
    expect(facts).toContain("1204");
    expect(facts).toContain("Gate · Air temp f");
    expect(facts).toContain("1 record");
    (document.querySelector("[data-test='ops-review-verdict'] [role='radio']:nth-child(2)") as HTMLElement).click();
    await flushPromises();
    (document.querySelector("#ops-review-form") as HTMLFormElement).requestSubmit();
    await flushPromises();
    expect(apiFetch).toHaveBeenCalledWith("/api/ops/reviews", {
      method: "POST",
      body: { playbook: "idling", runId: RUN, runCreatedAt: "2026-12-02T15:00:00.000Z", stepKey: "act_1", attempt: 1, verdict: "not_real", harmKind: null },
    });
  });

  it("hides grading on an action the caller approved themselves", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: SAMPLE });
    await render(`/operations/review?playbook=idling&d=${RUN}:act_3:1`);
    expect(document.querySelector("[data-test='ops-review-own']")).not.toBeNull();
    expect(document.querySelector("#ops-review-form")).toBeNull();
    expect(document.querySelector("[data-test='ops-review-save']")).toBeNull();
  });

  it("tells a caller outside the reviewing section that the check is not theirs to review", async () => {
    apiFetch.mockResolvedValue({ ok: false, status: 403, error: { code: "forbidden", message: "Insufficient role" } });
    const { w } = await render("/operations/review?playbook=idling");
    expect(w.text()).toContain("You do not review this check.");
  });
});
