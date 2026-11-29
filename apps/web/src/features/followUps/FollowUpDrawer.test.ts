import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount, RouterLinkStub } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { computed, ref } from "vue";
import type { FollowUpDetail } from "@silvicom/shared";

/**
 * The follow-up drawer's "Record what you did" (small-screen page audit, 2026-11-28): one choice and one
 * Save in place of six buttons. What a mount shows: the choices are the contract's actions, a choice the
 * contract says needs a note is refused without one before the API, and a save carries the version read.
 */
const state = { calls: [] as unknown[] };
const detail: FollowUpDetail = {
  line: {
    id: "00000000-0000-4000-8000-000000000001", ruleKey: "harsh", ruleLabel: "Harsh braking", windowDays: 3, category: "safety",
    severity: "urgent", status: "new", outcome: null, subjectKind: "truck", subjectName: null, inRoster: true,
    truck: { id: null, number: "1201" }, trailer: null, driver: { id: null, name: "MIKE JOHNSON", phone: null, source: "samsara" },
    warningCount: 0, firstAt: "2026-11-27T10:00:00Z", lastAt: "2026-11-28T10:00:00Z", contactedAt: null, closedAt: null,
    mine: false, looksFixed: false, warnedAgain: false, version: 7,
    assignee: null, dueAt: null, callBackDue: false, cantReach: false, snoozedUntil: null, snoozeReason: null, snoozed: false, outcomeCode: null, personKey: null,
  },
  script: null,
  canAct: true,
  warnings: [],
  actions: [],
  history: [],
};
vi.mock("./useFollowUps", () => ({
  useFollowUpDetailQuery: () => ({ data: computed(() => detail), isLoading: ref(false), isError: ref(false), error: ref(null), isFetching: ref(false), refetch: vi.fn() }),
  useFollowUpAction: () => ({ mutateAsync: async (v: unknown) => void state.calls.push(v), isPending: ref(false) }),
  useFollowUpVideo: () => ({ mutateAsync: vi.fn(), isPending: ref(false) }),
}));
import FollowUpDrawer from "./FollowUpDrawer.vue";

const mountDrawer = () =>
  mount(FollowUpDrawer, {
    props: { id: detail.line.id },
    global: { stubs: { RouterLink: RouterLinkStub, SlideOver: { template: "<div><div data-test='body'><slot /></div><footer data-test='footer'><slot name='footer' /></footer></div>" } } },
  });

beforeEach(() => {
  setActivePinia(createPinia());
  state.calls = [];
});

describe("the follow-up drawer's decision", () => {
  it("offers what a person does as one choice, not a row of buttons", () => {
    const w = mountDrawer();
    const options = w.get("[data-decision-action]").findAll("option").map((o) => o.text());
    expect(options).toEqual(["Choose…", "Called the driver", "Called — no answer", "Sent to the shop", "Closed — fixed", "Closed — not a problem", "Only add a note"]);
    expect(w.find("[data-test^='act-']").exists()).toBe(false);
  });

  it("refuses 'not a problem' without a note, before the API, then saves it with the version read", async () => {
    const w = mountDrawer();
    await w.get("[data-decision-action]").setValue("closed_not_a_problem");
    await w.get("form").trigger("submit");
    await flushPromises();
    expect(state.calls).toEqual([]);
    expect(w.text()).toContain("Say why it is not a problem");
    await w.get("textarea").setValue("Sensor fault, the shop confirmed it");
    await w.get("form").trigger("submit");
    await flushPromises();
    expect(state.calls).toEqual([{ id: detail.line.id, action: "closed_not_a_problem", note: "Sensor fault, the shop confirmed it", version: 7 }]);
    expect(w.emitted("close")).toHaveLength(1);
  });
});

describe("the follow-up drawer's call script (D-WD28)", () => {
  it("shows the rule's Say and Ask above the decision, and nothing when the rule has none", () => {
    expect(mountDrawer().find("[data-test='script']").exists()).toBe(false);
    detail.script = { say: "The camera recorded a serious driving event.", ask: "Are you and the truck OK?" };
    try {
      const text = mountDrawer().get("[data-test='script']").text();
      expect(text).toContain("Say: The camera recorded a serious driving event.");
      expect(text).toContain("Ask: Are you and the truck OK?");
    } finally {
      detail.script = null;
    }
  });
});

/**
 * WARNING-DESK-V2-PLAN C1: the decision is the drawer's pinned footer, opened on the line's next step
 * (D-WD33, §6a); the body links out to the records the line is about and lists the same problem's
 * earlier closes (D-WD29).
 */
describe("the follow-up drawer's footer and links (C1)", () => {
  it("records in the footer, not the body, opened on the line's next step", () => {
    const w = mountDrawer();
    expect(w.get("[data-test='footer']").find("[data-decision-action]").exists()).toBe(true);
    expect(w.get("[data-test='body']").find("[data-decision-action]").exists()).toBe(false);
    expect((w.get("[data-decision-action]").element as HTMLSelectElement).value).toBe("called");
  });

  it("draws no footer on a closed line", () => {
    const before = detail.line;
    detail.line = { ...before, status: "closed", outcome: "fixed", closedAt: "2026-11-28T11:00:00Z" };
    try {
      expect(mountDrawer().get("[data-test='footer']").find("form").exists()).toBe(false);
    } finally {
      detail.line = before;
    }
  });

  it("links to the driver's and the truck's pages when the roster knows them, and to nothing it does not", () => {
    const before = detail.line;
    detail.line = { ...before, truck: { id: "11111111-1111-4111-8111-111111111111", number: "1201" }, driver: { ...before.driver!, id: "22222222-2222-4222-8222-222222222222" } };
    try {
      const links = mountDrawer().findAllComponents(RouterLinkStub).map((l) => l.props("to"));
      expect(links).toEqual(["/drivers/22222222-2222-4222-8222-222222222222", "/vehicles/11111111-1111-4111-8111-111111111111"]);
    } finally {
      detail.line = before;
    }
    expect(mountDrawer().find("[data-test='links-out']").exists()).toBe(false);
  });

  it("says how many times the problem was open here before, and what was done each time", () => {
    detail.history = [
      { id: "00000000-0000-4000-8000-0000000000a1", closedAt: "2026-11-20T10:00:00Z", outcome: "fixed", outcomeCode: "part_replaced", warningCount: 3 },
      { id: "00000000-0000-4000-8000-0000000000a2", closedAt: "2026-09-01T10:00:00Z", outcome: "not_a_problem", outcomeCode: null, warningCount: 4 },
    ];
    try {
      const text = mountDrawer().get("[data-test='history-on-unit']").text();
      expect(text).toContain("The 3rd time this problem is open here since");
      expect(text).toContain("Part replaced");
      expect(text).toContain("Not a problem");
    } finally {
      detail.history = [];
    }
  });
});

