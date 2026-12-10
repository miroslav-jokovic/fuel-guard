import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter } from "vue-router";
import { defineComponent, h, ref } from "vue";
import type { RepairWorkOrderDto } from "@silvicom/shared";

/**
 * The 360 orders above Open work orders (RW-W2, audit W#7): a draft a worker could not finish is listed under "Needs
 * details", naming what is missing; an order waiting for approval under "Waiting for approval" with its amount; an
 * approved one is in neither, and with nothing waiting the section is not drawn at all.
 */
const list = ref<RepairWorkOrderDto[]>([]);
vi.mock("@/features/maintenance/useRepairWorkOrders", async () => {
  const { ref: r } = await import("vue");
  return { useRepairWorkOrdersQuery: () => ({ data: list, isError: r(false), error: r(null), refetch: vi.fn() }) };
});
vi.mock("@/features/maintenance/RepairWorkOrderDrawer.vue", () => ({
  default: defineComponent({ props: { order: Object }, setup: (p) => () => h("aside", { "data-test": "drawer" }, (p.order as RepairWorkOrderDto | null)?.id ?? "") }),
}));

vi.mock("@/features/maintenance/RepairRunDrawer.vue", () => ({
  default: defineComponent({ props: { order: Object }, setup: (p) => () => h("aside", { "data-test": "run-drawer" }, (p.order as RepairWorkOrderDto | null)?.id ?? "") }),
}));

const Section = (await import("./RepairApprovalsSection.vue")).default;

const order = (o: Partial<RepairWorkOrderDto>): RepairWorkOrderDto => ({
  id: "o", status: "awaiting_approval", version: 1, unit: { kind: "truck", id: "t", number: "702" }, workPlace: "own_shop", vendorPlace: null,
  fleetpalVendorLocationId: null, jobLines: [{ componentFleetpalId: "c", description: "Replace left steer tire", amount: 412.5 }], estimate: 412.5,
  approvedAmount: null, bill: null, priority: null, repairPriorityClass: null, started: null, source: "bill", breakdownId: null,
  draftedBy: { kind: "run", name: null }, approvedAt: null, approvedBy: null, fleetpalWorkOrderId: null, fleetpalRun: null,
  createdAt: "2026-12-08T15:00:00.000Z", updatedAt: "2026-12-08T15:00:00.000Z", ...o,
});

async function mountAt(url = "/") {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: { render: () => null } }] });
  await router.push(url);
  await router.isReady();
  const w = mount(Section, { global: { plugins: [router] } });
  await flushPromises();
  return w;
}

describe("RepairApprovalsSection", () => {
  it("lists an unfinished draft under Needs details, naming what is missing, apart from the orders waiting for approval", async () => {
    list.value = [
      order({ id: "d1", status: "draft", workPlace: null, jobLines: [{ componentFleetpalId: null, description: "Brake chamber", amount: null }], estimate: null }),
      order({ id: "a1" }),
      order({ id: "p1", status: "approved" }),
    ];
    const w = await mountAt("/?rwo=d1");
    const [needs, waiting] = w.findAll("section");
    expect(needs!.text()).toContain("Needs details");
    expect(needs!.text()).toContain("Needs where the work is done, the part for 1 repair and an estimate");
    expect(needs!.text()).toContain("Finish");
    expect(waiting!.text()).toContain("Waiting for approval");
    expect(waiting!.text()).toContain("$412.50");
    expect(w.findAll("li")).toHaveLength(2);
    expect(w.find("[data-test=drawer]").text(), "a draft opens from the URL like a waiting order").toBe("d1");
  });

  it("lists an approved order whose worker stopped under Stuck, with the reason in words, and opens its run (D-RW66)", async () => {
    const run = (state: "held" | "waiting" | "resolved", reason: string | null) => ({ runId: "r", state, reason, updatedAt: "2026-12-09T11:00:00.000Z" });
    list.value = [
      order({ id: "s1", status: "approved", fleetpalRun: run("held", "attempts_exhausted") }),
      // Still working, or done: not stuck.
      order({ id: "w1", status: "approved", fleetpalRun: run("waiting", null) }),
      order({ id: "f1", status: "in_fleetpal", fleetpalRun: run("resolved", null) }),
    ];
    const w = await mountAt("/?rwr=s1");
    const sections = w.findAll("section");
    expect(sections).toHaveLength(1);
    expect(sections[0]!.text()).toContain("Stuck — not in FleetPal");
    expect(sections[0]!.text()).toContain("Held — Ran out of attempts");
    expect(sections[0]!.text()).toContain("See what happened");
    expect(w.find("[data-test=run-drawer]").text()).toBe("s1");
    expect(w.find("[data-test=drawer]").text(), "the order's own drawer stays shut").toBe("");
  });

  it("draws nothing when nothing waits on a person", async () => {
    list.value = [order({ status: "approved" })];
    const w = await mountAt();
    expect(w.text()).toBe("");
  });
});
