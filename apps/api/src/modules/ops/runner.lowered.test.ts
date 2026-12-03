import { describe, expect, it } from "vitest";
import type { OpsHarmFacts } from "@silvicom/shared";
import { DRIVER, T0, opsRunnerWorld as world } from "../../testing/opsRunnerWorld.js";
import type { MemoryAction } from "../../testing/opsMemoryStore.js";
import { runOne } from "./runner.js";
import type { OpsSwitches } from "./store.js";

// Audit 2026-12-03, defect 1 (D-ORC11): an action prepared in Confirm is SENT later, after a person approves it.
// The mode must be asked again then, exactly as a fresh action asks it — every way down, not only `off`: the owner,
// the org cap, the harm breaker, and the truck moved to the holdout or off the pilot list. ORC-K6 added the cancel;
// these pin each way down, and defect 3's duplicate rule beside them (D-ORC33).

const APPROVER = "00000000-0000-4000-8000-0000000000b0";
const TRUCK = "00000000-0000-4000-8000-00000000c765";
const CLEAN: OpsHarmFacts = { optedOut: false, outsideWindow: false, driving: false, hosDriverId: DRIVER, inShop: false };

/**
 * Runs in Confirm whose prepared actions a person has approved, each scheduled to send on its next claim. All are
 * prepared before any is approved, so each claim takes the run the test means.
 */
async function approvedInConfirm(w: ReturnType<typeof world>, subjects: readonly string[] = ["truck-765"]): Promise<MemoryAction[]> {
  w.store.switches.playbookMode = "confirm";
  const runs = subjects.map((subject_id) => w.store.addRun({ subject_id }));
  for (const _ of runs) expect(await runOne(w.deps, await w.claim())).toBe("awaiting_confirm");
  return runs.map((run) => {
    const action = w.store.actions.find((a) => a.runId === run.id)!;
    // What 0701 `ops_confirm_action` does on the final approval: `approved_by`, and the run scheduled again.
    action.approvedBy = APPROVER;
    Object.assign(w.store.runs.find((r) => r.id === run.id)!, { state: "scheduled", due_at: T0.toISOString() });
    return action;
  });
}

describe("audit 2026-12-03 defect 1 — a confirmed action is sent only if the mode read NOW still allows it (D-ORC11)", () => {
  it("an action confirmed after the check was lowered to watch is cancelled, not sent", async () => {
    const w = world();
    const action = (await approvedInConfirm(w))[0]!;
    w.store.switches.playbookMode = "watch"; // the owner lowers the check while the confirmation sits on the desk

    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toEqual([]);
    // Cancelled, so 0701 can never take a confirmation of it again; the reason is on the row and the audit.
    expect(action.status).toBe("cancelled");
    expect(action.error).toMatch(/the check is in watch/);
    expect(w.audits).toEqual([
      expect.objectContaining({ actorId: null, action: "ops.action.cancelled", entityId: action.id, meta: expect.objectContaining({ why: "mode_lowered", lowered: "playbook", approvedBy: APPROVER }) }),
    ]);
  });

  it.each<[string, Partial<OpsSwitches>, "playbook" | "vehicle"]>([
    ["the org cap was lowered to watch", { orgCap: "watch" }, "playbook"],
    ["its truck was moved to the holdout", { holdoutVehicleIds: [TRUCK] }, "vehicle"],
    ["its truck was taken off the pilot list", { pilotAll: false, pilotVehicleIds: [] }, "vehicle"],
  ])("an action confirmed after %s is cancelled, not sent", async (_why, change, lowered) => {
    const w = world();
    const action = (await approvedInConfirm(w))[0]!;
    Object.assign(w.store.switches, change);

    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toEqual([]);
    expect(action.status).toBe("cancelled");
    expect(w.audits.map((a) => [a.action, a.meta?.lowered])).toEqual([["ops.action.cancelled", lowered]]);
  });

  it("an action confirmed after the harm breaker lowered the playbook is cancelled, not sent", async () => {
    // Two trucks' actions approved in Confirm; the first send is harmful, the breaker (0703) lowers the playbook to
    // Watch, and the second — approved by a person minutes before — must not go out.
    const w = world({ harmFacts: { ...CLEAN, outsideWindow: true } });
    const [first, second] = (await approvedInConfirm(w, ["truck-1", "truck-2"])) as [MemoryAction, MemoryAction];

    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(first.status).toBe("succeeded");
    expect(w.store.breakerTrips).toEqual([{ from: "confirm", actionId: first.id }]);

    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toHaveLength(1);
    expect(second.status).toBe("cancelled");
  });

  it("an approved action is sent once when the mode still allows it — the re-check changes nothing then", async () => {
    const w = world();
    const action = (await approvedInConfirm(w))[0]!;
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toHaveLength(1);
    expect(action.status).toBe("succeeded");
  });

  it("a pending action found on replay after the playbook dropped to watch is cancelled, not sent", async () => {
    // Act mode: the process dies ON mark_sent, so the outbox row is provably never called (pending). Before the
    // re-claim the owner lowers the playbook; the replay must not send what Watch forbids.
    const w = world();
    w.store.addRun();
    w.store.crashOn("actionTransition");
    await expect(runOne(w.deps, await w.claim())).rejects.toThrow("process died");
    expect(w.store.actions[0]!.status).toBe("pending");
    w.store.switches.playbookMode = "watch";
    w.store.expireLease(w.store.runs[0]!.id);
    expect(await runOne(w.deps, await w.claim())).toBe("waiting");
    expect(w.calls).toEqual([]);
    expect(w.store.actions[0]!.status).toBe("cancelled");
  });
});

describe("audit 2026-12-03 defect 3 — a duplicate is two sends for one run step AND attempt (D-ORC33)", () => {
  it("a second cycle's reminder under the same step key is not a duplicate send", async () => {
    const w = world({ harmFacts: CLEAN });
    w.store.addRun();
    await runOne(w.deps, await w.claim());
    w.advance(15);
    await runOne(w.deps, await w.claim());
    expect(w.calls.map((c) => c.key.split(":").slice(2).join(":"))).toEqual(["message_driver:1", "message_driver:2"]);
    const checks = w.store.steps.filter((s) => s.stepKey === "harm_message_driver");
    expect(checks.map((c) => [c.attempt, c.outcome])).toEqual([[1, "done"], [2, "done"]]);
    expect(w.store.breakerTrips).toEqual([]);
  });

  it("a send already on the ledger for the same run, step and attempt is counted; one for another attempt is not", async () => {
    const w = world({ harmFacts: CLEAN });
    const run = w.store.addRun();
    await runOne(w.deps, await w.claim());
    const sent = w.store.actions[0]!;
    // The memory outbox dedupes by key exactly as 0691's unique key does, so the runner itself can never open a
    // second row for one step; ask the store as the harm check does, from a different action of the same step.
    const other = "00000000-0000-4000-8000-0000000000fa";
    expect(await w.store.countSends(run.org_id, run, "message_driver", 1, other)).toBe(1);
    expect(await w.store.countSends(run.org_id, run, "message_driver", 2, other)).toBe(0);
    expect(await w.store.countSends(run.org_id, run, "message_driver", 1, sent.id)).toBe(0);
  });
});
