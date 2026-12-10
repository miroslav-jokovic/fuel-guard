import { describe, expect, it } from "vitest";
import type { OpsSourceRun, OpsStore } from "../../modules/ops/index.js";
import { startSourceRuns, type LiveSource } from "./sourceRuns.js";

// Synthetic ids only. A fake store holding just the three calls `startSourceRuns` makes.
const ORG = "00000000-0000-4000-8000-0000000000a1";
const SOURCE = "00000000-0000-4000-8000-0000000000e1";
const PLAYBOOK = { key: "tires", version: 2 };

function fakeStore(prior: OpsSourceRun[], playbookMode: "watch" | "confirm" | "act" = "watch") {
  const started: string[] = [];
  const store = {
    readSwitches: async () => ({ globalDisabled: false, orgCap: null, playbookMode, pilotVehicleIds: [], holdoutVehicleIds: [], pilotAll: false }),
    runsForSources: async () => prior,
    startRun: async (r: { sourceId: string }) => {
      started.push(r.sourceId);
      return { id: "run", created: true };
    },
  } as unknown as OpsStore;
  return { store, started };
}

const held = (createdAt: string, reason = "stale_fact: reading", shadowExhausted = false): OpsSourceRun => ({ sourceId: SOURCE, state: "held", reason, createdAt, shadowExhausted });
const live = (freshAt?: string): LiveSource => ({
  sourceId: SOURCE,
  subjectKind: "tire",
  subjectId: "truck:axle1tirefromleft1",
  vehicleId: "truck",
  since: "2026-12-08T12:00:00.000Z",
  ...(freshAt ? { freshAt } : {}),
});
// Five data holds, as production's one flat used on 2026-12-08 (19:13Z–21:30Z).
const fiveStale = ["19:13", "20:14", "20:19", "21:25", "21:30"].map((t) => held(`2026-12-08T${t}:00.000Z`));

describe("startSourceRuns — the per-source bound (ORC-T1 audit T1#4)", () => {
  it("five data holds use up the bound while the signal's data has not moved since them", async () => {
    const f = fakeStore(fiveStale);
    expect(await startSourceRuns(f.store, ORG, PLAYBOOK, "tire_signal_episode", 5, [live("2026-12-08T19:00:00.000Z")])).toEqual({ started: 0 });
  });

  it("a new reading after them re-arms the bound: the signal is judged again", async () => {
    const f = fakeStore(fiveStale);
    expect(await startSourceRuns(f.store, ORG, PLAYBOOK, "tire_signal_episode", 5, [live("2026-12-09T08:00:00.000Z")])).toEqual({ started: 1 });
    expect(f.started).toEqual([SOURCE]);
  });

  it("a signal without freshAt keeps the plain bound (idling's stops)", async () => {
    const f = fakeStore(fiveStale);
    expect(await startSourceRuns(f.store, ORG, PLAYBOOK, "tire_signal_episode", 5, [live()])).toEqual({ started: 0 });
  });

  it("only data holds are forgiven: a run that ended on a decision still stops the signal, fresh data or not", async () => {
    const decided = fakeStore([held("2026-12-08T19:13:00.000Z", "stopped")]);
    expect(await startSourceRuns(decided.store, ORG, PLAYBOOK, "tire_signal_episode", 5, [live("2026-12-09T08:00:00.000Z")])).toEqual({ started: 0 });
    const resolved = Array.from({ length: 5 }, (_, i) => ({ sourceId: SOURCE, state: "resolved" as const, reason: null, shadowExhausted: false, createdAt: `2026-12-08T1${i}:00:00.000Z` }));
    const bounded = fakeStore(resolved);
    expect(await startSourceRuns(bounded.store, ORG, PLAYBOOK, "tire_signal_episode", 5, [live("2026-12-09T08:00:00.000Z")])).toEqual({ started: 0 });
  });
});

describe("startSourceRuns — Shadow does not use up a source (D-RW62)", () => {
  const usedUpInShadow = held("2026-12-08T19:13:00.000Z", "attempts_exhausted", true);
  const usedUpActing = held("2026-12-08T19:13:00.000Z", "attempts_exhausted", false);

  it("a run that only ever recorded would_act and ran out of attempts starts again once the mode is above watch", async () => {
    for (const mode of ["confirm", "act"] as const) {
      const f = fakeStore([usedUpInShadow], mode);
      expect(await startSourceRuns(f.store, ORG, PLAYBOOK, "tire_signal_episode", 5, [live()])).toEqual({ started: 1 });
    }
  });

  it("in Shadow the same run stays ended: Shadow alone never restarts what it finished with", async () => {
    const f = fakeStore([usedUpInShadow], "watch");
    expect(await startSourceRuns(f.store, ORG, PLAYBOOK, "tire_signal_episode", 5, [live()])).toEqual({ started: 0 });
  });

  it("a run that acted, or was handed to a person without a would_act, stays ended in any mode", async () => {
    const f = fakeStore([usedUpActing], "act");
    expect(await startSourceRuns(f.store, ORG, PLAYBOOK, "tire_signal_episode", 5, [live()])).toEqual({ started: 0 });
  });

  it("restarted runs still count against the per-source bound", async () => {
    const five = Array.from({ length: 5 }, (_, i) => held(`2026-12-08T1${i}:00:00.000Z`, "attempts_exhausted", true));
    const f = fakeStore(five, "act");
    expect(await startSourceRuns(f.store, ORG, PLAYBOOK, "tire_signal_episode", 5, [live()])).toEqual({ started: 0 });
  });
});
