import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { defineComponent, h, ref } from "vue";
import type { RepairCanWaitIssueDto } from "@silvicom/shared";

/**
 * "Can wait — FleetPal issue" on Open work orders (D-RW56): the road worker's proposed issues listed with the unit,
 * the issue's name and its priority, the drawer from the URL (`?rwi=`), and the approval sent at the case's version
 * the screen read — only by somebody who may approve. With nothing waiting the section is not drawn. The data hooks
 * are stubbed; the API's `routes.test.ts` pins the wire.
 */
const issues = ref<RepairCanWaitIssueDto[]>([]);
const canApprove = ref(true);
const mutateAsync = vi.fn(async () => ({ id: "b1", version: 6 }));
vi.mock("@/features/maintenance/useRepairWorkOrders", async () => {
  const { ref: r } = await import("vue");
  return {
    useRepairCanWaitQuery: () => ({ data: issues, isError: r(false), error: r(null), refetch: vi.fn() }),
    useCanApproveWorkOrders: () => canApprove,
    useApproveCanWaitIssue: () => ({ mutateAsync, isPending: r(false) }),
  };
});
vi.mock("@/stores/toast", () => ({ useToastStore: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/SlideOver.vue", () => ({
  default: defineComponent({
    props: { open: Boolean, title: String },
    setup: (p, { slots }) => () => (p.open ? h("aside", { "data-test": "drawer" }, [h("h2", p.title), slots.default?.(), h("footer", slots.footer?.())]) : null),
  }),
}));

const Section = (await import("./RepairCanWaitSection.vue")).default;

const issue = (o: Partial<RepairCanWaitIssueDto> = {}): RepairCanWaitIssueDto => ({
  breakdownId: "b1", version: 5, unit: { kind: "trailer", id: "t", number: "5310" }, name: "Left marker lamp out",
  description: "Driver reports the left side marker lamp is out.", priority: "LOW", component: "034-001-002", proposedAt: "2026-12-10T14:00:00.000Z", ...o,
});

async function mountAt(url = "/") {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: { render: () => null } }] });
  await router.push(url);
  await router.isReady();
  const w = mount(Section, { global: { plugins: [router] } });
  await flushPromises();
  return w;
}

describe("RepairCanWaitSection", () => {
  it("lists each proposed issue with its unit and priority, and opens one from the URL with its exact words", async () => {
    issues.value = [issue(), issue({ breakdownId: "b2", unit: { kind: "truck", id: "v", number: "702" }, name: "Mud flap torn", priority: "MEDIUM" })];
    canApprove.value = true;
    const w = await mountAt("/?rwi=b1");
    const section = w.find("section");
    expect(section.text()).toContain("Can wait — FleetPal issue");
    expect(w.findAll("li")).toHaveLength(2);
    expect(w.findAll("li")[1]!.text()).toContain("Truck 702");
    expect(w.findAll("li")[1]!.text()).toContain("Medium");
    const drawer = w.find("[data-test=drawer]");
    expect(drawer.text()).toContain("FleetPal issue for Trailer 5310");
    expect(drawer.text()).toContain("Driver reports the left side marker lamp is out.");
    expect(drawer.text()).toContain("034-001-002");
  });

  it("approves at the version the screen read", async () => {
    issues.value = [issue()];
    canApprove.value = true;
    mutateAsync.mockClear();
    const w = await mountAt("/?rwi=b1");
    const approve = w.findAll("footer button").find((b) => b.text() === "Approve")!;
    await approve.trigger("click");
    await flushPromises();
    expect(mutateAsync).toHaveBeenCalledWith({ breakdownId: "b1", version: 5 });
  });

  it("shows no Approve to somebody who may not approve", async () => {
    issues.value = [issue()];
    canApprove.value = false;
    const w = await mountAt("/?rwi=b1");
    expect(w.findAll("footer button").map((b) => b.text())).toEqual(["Close"]);
  });

  it("draws nothing when no issue waits", async () => {
    issues.value = [];
    const w = await mountAt();
    expect(w.html()).toBe("<!--v-if-->");
  });
});
