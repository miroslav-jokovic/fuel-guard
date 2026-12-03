import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import type { FollowUpDetail } from "@silvicom/shared";

/**
 * Confirm and Reject on the case (ORC-C4): a run held in `confirm` mode waits on a person, and the desk says what
 * for and lets whoever the API would let decide it do so, through ORC-K4b's `POST /api/ops/actions/:id/…`.
 * Who may is Q-ORC23's `canDecideHeldAction` — the managers of the desk that lists the case, plus admins, never
 * the preparer — asked of the real session fields the API reads (role, the member's section claim, the user id).
 */
const ME = "00000000-0000-4000-8000-000000000031";
const state = vi.hoisted(() => ({ calls: [] as unknown[], role: "technician" as string, sections: null as Record<string, string> | null }));
vi.mock("./useFollowUps", () => ({
  useOpsActionDecision: () => ({ mutateAsync: async (v: unknown) => void state.calls.push(v), isPending: ref(false) }),
}));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ role: state.role, sections: state.sections, userId: "00000000-0000-4000-8000-000000000031" }) }));
import FollowUpCase from "./FollowUpCase.vue";

const ACTION = "00000000-0000-4000-8000-0000000005a1";
const step = (n: number, outcome: "done" | "held" | "awaiting_confirm", o: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-0000000004${String(n).padStart(2, "0")}`, kind: outcome === "awaiting_confirm" ? "act" : "verify", outcome,
  holdReason: outcome === "held" ? "counting" : null, stepKey: "s", attempt: 1, mode: "confirm", principal: "policy:idling", actionId: null,
  createdAt: `2026-12-03T10:0${n}:00Z`, detail: {}, ...o,
});
const detail = (state: "awaiting_confirm" | "waiting", canAct = true, category = "maintenance", principal = "policy:idling"): FollowUpDetail =>
  ({
    canAct,
    line: { category, colour: "yellow", colourReason: "waiting", source: null, escalationLevel: 0, escalatedAt: null, closedByPolicy: null },
    communications: [],
    holdLabels: { counting: "Counting the idle minutes" },
    run: {
      run: { id: "r1", playbookKey: "idling", playbookVersion: 1, state, outcome: null, reason: null, dueAt: "2026-12-03T10:00:00Z", createdAt: "2026-12-03T10:00:00Z", endedAt: null },
      steps: [step(1, "held"), step(2, "awaiting_confirm", { actionId: ACTION, principal, detail: { capability: "messaging.message_driver" } })],
      truncated: false,
    },
  }) as unknown as FollowUpDetail;

beforeEach(() => {
  setActivePinia(createPinia());
  state.calls = [];
  state.role = "technician";
  state.sections = null;
});

describe("a run waiting on a person (Q-ORC23)", () => {
  it("offers Confirm and Reject to whoever manages the desk that lists the case, and sends the decision for that action", async () => {
    state.role = "technician"; // manages maintenance, the idling case's desk
    const w = mount(FollowUpCase, { props: { detail: detail("awaiting_confirm") } });
    expect(w.get("[data-test=run-confirm]").text()).toContain("messaging.message_driver");
    await w.get("[data-test=run-confirm-yes]").trigger("click");
    await w.get("[data-test=run-confirm-no]").trigger("click");
    await flushPromises();
    expect(state.calls).toEqual([{ actionId: ACTION, decision: "confirm" }, { actionId: ACTION, decision: "reject" }]);
  });

  it("a safety manager decides a safety-desk case", () => {
    state.role = "safety_manager";
    const w = mount(FollowUpCase, { props: { detail: detail("awaiting_confirm", true, "safety") } });
    expect(w.find("[data-test=run-confirm-yes]").exists()).toBe(true);
  });

  it("says who decides, without buttons, to somebody the API would refuse — the capability's own section no longer decides", () => {
    state.role = "dispatcher"; // manages dispatch, messaging's `sectionRequired`, but not the maintenance desk
    const w = mount(FollowUpCase, { props: { detail: detail("awaiting_confirm") } });
    expect(w.find("[data-test=run-confirm-yes]").exists()).toBe(false);
    expect(w.get("[data-test=run-confirm]").text()).toContain("Somebody else who manages this desk confirms it.");
  });

  it("follows the member's own section claim, and never offers the preparer their own action", () => {
    state.role = "technician";
    state.sections = { maintenance: "view" };
    expect(mount(FollowUpCase, { props: { detail: detail("awaiting_confirm") } }).find("[data-test=run-confirm-yes]").exists()).toBe(false);
    state.role = "admin";
    state.sections = null;
    expect(mount(FollowUpCase, { props: { detail: detail("awaiting_confirm", true, "maintenance", `user:${ME}`) } }).find("[data-test=run-confirm-yes]").exists()).toBe(false);
  });

  it("offers no Confirm or Reject on the read-only on-call view, even to an admin (D-ORC41)", () => {
    state.role = "admin";
    const w = mount(FollowUpCase, { props: { detail: detail("awaiting_confirm", false) } });
    expect(w.find("[data-test=run-confirm-yes]").exists()).toBe(false);
    expect(w.find("[data-test=run-confirm-no]").exists()).toBe(false);
    expect(w.get("[data-test=run-confirm]").text()).toContain("Read-only here: the desk that lists this case confirms it.");
  });

  it("offers nothing once the run no longer waits, and words the playbook's own hold as it declares it", () => {
    const w = mount(FollowUpCase, { props: { detail: detail("waiting") } });
    expect(w.find("[data-test=run-confirm]").exists()).toBe(false);
    expect(w.findAll("[data-test=run-step]")[0]!.text()).toContain("held: Counting the idle minutes");
  });
});
