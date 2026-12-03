import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { createPinia, setActivePinia } from "pinia";
import { flushPromises, mount } from "@vue/test-utils";
import type { FollowUpDetail } from "@silvicom/shared";

/**
 * Confirm and Reject on the case (ORC-C4): a run held in `confirm` mode waits on a person, and the desk says what
 * for and lets whoever the API would let decide it do so, through ORC-K4b's `POST /api/ops/actions/:id/…`.
 * Who may is `manage` on the capability's own `sectionRequired`, read from the registry.
 */
const state = vi.hoisted(() => ({ calls: [] as unknown[], manages: new Set<string>() }));
vi.mock("./useFollowUps", () => ({
  useOpsActionDecision: () => ({ mutateAsync: async (v: unknown) => void state.calls.push(v), isPending: ref(false) }),
}));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: (s: string) => state.manages.has(s) }) }));
import FollowUpCase from "./FollowUpCase.vue";

const ACTION = "00000000-0000-4000-8000-0000000005a1";
const step = (n: number, outcome: "done" | "held" | "awaiting_confirm", o: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-0000000004${String(n).padStart(2, "0")}`, kind: outcome === "awaiting_confirm" ? "act" : "verify", outcome,
  holdReason: outcome === "held" ? "counting" : null, stepKey: "s", attempt: 1, mode: "confirm", principal: "policy:idling", actionId: null,
  createdAt: `2026-12-03T10:0${n}:00Z`, detail: {}, ...o,
});
const detail = (state: "awaiting_confirm" | "waiting", canAct = true): FollowUpDetail =>
  ({
    canAct,
    line: { colour: "yellow", colourReason: "waiting", source: null, escalationLevel: 0, escalatedAt: null, closedByPolicy: null },
    communications: [],
    holdLabels: { counting: "Counting the idle minutes" },
    run: {
      run: { id: "r1", playbookKey: "idling", playbookVersion: 1, state, outcome: null, reason: null, dueAt: "2026-12-03T10:00:00Z", createdAt: "2026-12-03T10:00:00Z", endedAt: null },
      steps: [step(1, "held"), step(2, "awaiting_confirm", { actionId: ACTION, detail: { capability: "messaging.message_driver" } })],
      truncated: false,
    },
  }) as unknown as FollowUpDetail;

beforeEach(() => {
  setActivePinia(createPinia());
  state.calls = [];
  state.manages = new Set();
});

describe("a run waiting on a person", () => {
  it("offers Confirm and Reject to whoever manages the capability's section, and sends the decision for that action", async () => {
    state.manages = new Set(["dispatch"]);
    const w = mount(FollowUpCase, { props: { detail: detail("awaiting_confirm") } });
    expect(w.get("[data-test=run-confirm]").text()).toContain("messaging.message_driver");
    await w.get("[data-test=run-confirm-yes]").trigger("click");
    await w.get("[data-test=run-confirm-no]").trigger("click");
    await flushPromises();
    expect(state.calls).toEqual([{ actionId: ACTION, decision: "confirm" }, { actionId: ACTION, decision: "reject" }]);
  });

  it("says who decides, without buttons, to somebody the API would refuse", () => {
    state.manages = new Set(["maintenance"]);
    const w = mount(FollowUpCase, { props: { detail: detail("awaiting_confirm") } });
    expect(w.find("[data-test=run-confirm-yes]").exists()).toBe(false);
    expect(w.get("[data-test=run-confirm]").text()).toContain("Somebody who manages this step's section confirms it.");
  });

  it("offers no Confirm or Reject on the read-only on-call view, even to someone who manages the capability's section (D-ORC41)", () => {
    state.manages = new Set(["dispatch"]);
    const w = mount(FollowUpCase, { props: { detail: detail("awaiting_confirm", false) } });
    expect(w.find("[data-test=run-confirm-yes]").exists()).toBe(false);
    expect(w.find("[data-test=run-confirm-no]").exists()).toBe(false);
    expect(w.get("[data-test=run-confirm]").text()).toContain("Read-only here: the desk that lists this case confirms it.");
  });

  it("offers nothing once the run no longer waits, and words the playbook's own hold as it declares it", () => {
    state.manages = new Set(["dispatch"]);
    const w = mount(FollowUpCase, { props: { detail: detail("waiting") } });
    expect(w.find("[data-test=run-confirm]").exists()).toBe(false);
    expect(w.findAll("[data-test=run-step]")[0]!.text()).toContain("held: Counting the idle minutes");
  });
});
