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
    colour: "yellow", colourReason: "waiting", source: null, runId: null, escalationLevel: 0, escalatedAt: null, closedByPolicy: null,
  },
  script: null,
  canAct: true,
  warnings: [],
  actions: [],
  history: [],
  communications: [],
  bills: [],
  run: null,
  holdLabels: {},
};
vi.mock("./useFollowUps", () => ({
  useFollowUpDetailQuery: () => ({ data: computed(() => detail), isLoading: ref(false), isError: ref(false), error: ref(null), isFetching: ref(false), refetch: vi.fn() }),
  useFollowUpAction: () => ({ mutateAsync: async (v: unknown) => void state.calls.push(v), isPending: ref(false) }),
  useFollowUpVideo: () => ({ mutateAsync: vi.fn(), isPending: ref(false) }),
  useFollowUpBulkAction: () => ({ mutateAsync: async (v: unknown) => void state.calls.push(v), isPending: ref(false) }),
  useFollowUpAssigneesQuery: () => ({ data: ref({ people: [{ id: "00000000-0000-4000-8000-0000000000b1", name: "Mira Desk" }] }), isError: ref(false) }),
  useOpsActionDecision: () => ({ mutateAsync: vi.fn(), isPending: ref(false) }),
}));
vi.mock("@/composables/useOrgTimezone", () => ({ useOrgTimezone: () => ({ zone: computed(() => "America/Chicago"), isResolved: computed(() => true) }) }));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ userId: "00000000-0000-4000-8000-0000000000c1" }) }));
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
    expect(options).toEqual([
      "Choose…", "Called the driver", "Called — no answer", "Sent to the shop", "Take it — it is mine", "Give it to…",
      "Closed — fixed", "Closed — not a problem", "Snooze — set it aside", "Only add a note",
    ]);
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
    // C2 (D-WD24): a close also says WHY it is not a problem, from that family's codes.
    expect(w.text()).toContain("Choose why it is not a problem.");
    await w.get("[data-decision-outcome]").setValue("false_alert");
    await w.get("form").trigger("submit");
    await flushPromises();
    expect(state.calls).toEqual([{ id: detail.line.id, action: "closed_not_a_problem", outcomeCode: "false_alert", note: "Sensor fault, the shop confirmed it", version: 7 }]);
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

/**
 * C2: every act the desk records, from the one form (D-WD22–D-WD25) — what each sends to the API.
 */
describe("the follow-up drawer's workflow acts (C2)", () => {
  const choose = async (w: ReturnType<typeof mountDrawer>, action: string, outcome?: string) => {
    await w.get("[data-decision-action]").setValue(action);
    if (outcome) await w.get("[data-decision-outcome]").setValue(outcome);
    await w.get("form").trigger("submit");
    await flushPromises();
  };

  it("takes the line for the person saving, and gives it to whoever they pick", async () => {
    const w = mountDrawer();
    await choose(w, "take");
    expect(state.calls.at(-1)).toMatchObject({ action: "assigned", assigneeId: "00000000-0000-4000-8000-0000000000c1", version: 7 });
    await choose(mountDrawer(), "give", "00000000-0000-4000-8000-0000000000b1");
    expect(state.calls.at(-1)).toMatchObject({ action: "assigned", assigneeId: "00000000-0000-4000-8000-0000000000b1" });
  });

  it("asks when to call back on No answer, and sends that moment", async () => {
    await choose(mountDrawer(), "no_answer", "1h");
    const sent = state.calls.at(-1) as { action: string; dueAt: string };
    expect(sent.action).toBe("no_answer");
    expect(Math.abs(Date.parse(sent.dueAt) - (Date.now() + 3_600_000))).toBeLessThan(60_000);
  });

  it("refuses a picked call-back time in the past, beside the field", async () => {
    const w = mountDrawer();
    await w.get("[data-decision-action]").setValue("no_answer");
    await w.get("[data-decision-outcome]").setValue("pick");
    expect(w.find("[data-test='call-back-at']").exists()).toBe(true);
    const before = state.calls.length;
    await w.get("form").trigger("submit");
    await flushPromises();
    expect(state.calls.length).toBe(before);
    expect(w.text()).toContain("Pick a time later than now.");
  });

  it("snoozes for a reason and a length, and wants a note for Other", async () => {
    const w = mountDrawer();
    await w.get("[data-decision-action]").setValue("snoozed");
    await w.get("[data-decision-outcome]").setValue("other");
    await w.get("form").trigger("submit");
    await flushPromises();
    expect(w.text()).toContain("Say why it is set aside");
    await choose(mountDrawer(), "snoozed", "unit_in_shop");
    expect(state.calls.at(-1)).toMatchObject({ action: "snoozed", snoozeReason: "unit_in_shop", snoozedUntil: expect.any(String) });
  });
});

describe("the follow-up drawer's case (ORC-C3)", () => {
  it("says the case's colour with its reason, and that nobody was messaged", () => {
    const w = mountDrawer();
    expect(w.get("[data-test='case-colour']").text()).toBe("Waiting");
    expect(w.get("[data-test='case-reason']").text()).toBe("Waiting");
    expect(w.find("[data-test='case-source']").exists()).toBe(false);
    expect(w.get("[data-test='messages']").text()).toContain("No messages to or from the driver since this started.");
    expect(w.find("[data-test='run']").exists()).toBe(false);
  });

  it("names a playbook case's source and rung, and each message with what became of it", async () => {
    const before = { line: detail.line, communications: detail.communications };
    detail.line = { ...detail.line, colour: "red", colourReason: "escalated", source: { kind: "idle_episode", id: "e1" }, escalationLevel: 1, escalatedAt: "2026-11-28T10:30:00Z" };
    detail.communications = [
      { id: "00000000-0000-4000-8000-0000000000d1", channel: "driver_app", direction: "outbound", address: null, tagged: true, subject: null, excerpt: "Truck 1201 has idled 20 minutes.", author: "Automatic check · idling", at: "2026-11-28T10:05:00Z", status: "read", statusAt: "2026-11-28T10:09:00Z" },
    ];
    try {
      const w = mountDrawer();
      expect(w.get("[data-test='case-colour']").text()).toBe("Unresolved");
      expect(w.get("[data-test='case-reason']").text()).toBe("Escalated");
      expect(w.get("[data-test='case-source']").text()).toBe("Opened from: Idle stop");
      expect(w.get("[data-test='case-ladder']").text()).toContain("Escalated: rung 1");
      const m = w.get("[data-test='message']").text();
      expect(m).toContain("Driver app · Automatic check · idling");
      expect(m).toContain("Read ");
      expect(m).toContain("Truck 1201 has idled 20 minutes.");
    } finally {
      Object.assign(detail, before);
    }
  });

  it("shows the run working the case: where it stands, and its steps with the re-checks folded", () => {
    const before = detail.run;
    const step = (id: string, kind: "detect" | "verify", outcome: "done" | "held", holdReason: string | null, createdAt: string) => ({
      id, kind, outcome, holdReason, stepKey: kind, attempt: 1, mode: "watch" as const, principal: "policy:idling", actionId: null, createdAt, detail: {}, worker: null,
    });
    detail.run = {
      run: { id: "r1", playbookKey: "idling", playbookVersion: 1, state: "held", outcome: null, reason: "attempts_exhausted", dueAt: "2026-11-28T10:00:00Z", createdAt: "2026-11-28T10:00:00Z", endedAt: "2026-11-28T11:00:00Z" },
      steps: [step("s1", "detect", "done", null, "2026-11-28T10:00:00Z"), step("s2", "verify", "held", "counting", "2026-11-28T10:01:00Z"), step("s3", "verify", "held", "counting", "2026-11-28T10:02:00Z")],
      truncated: false,
    };
    try {
      const w = mountDrawer();
      expect(w.get("[data-test='run-state']").text()).toBe("Held — Ran out of attempts");
      expect(w.findAll("[data-test='run-step']")).toHaveLength(2);
      expect(w.findAll("[data-test='run-step']")[1]!.text()).toContain("Checked · held: counting (×2)");
    } finally {
      detail.run = before;
    }
  });
});
