import { describe, expect, it } from "vitest";
import type { OpsSourceRun, OpsStore } from "../../modules/ops/index.js";
import { startSourceRuns, type LiveSource } from "./sourceRuns.js";

// Synthetic ids only. A fake store holding just the three calls `startSourceRuns` makes.
const ORG = "00000000-0000-4000-8000-0000000000a1";
const SOURCE = "00000000-0000-4000-8000-0000000000e1";
const PLAYBOOK = { key: "tires", version: 2 };

function fakeStore(prior: OpsSourceRun[]) {
  const started: string[] = [];
  const store = {
    readSwitches: async () => ({ globalDisabled: false, orgCap: null, playbookMode: "watch", pilotVehicleIds: [], holdoutVehicleIds: [], pilotAll: false }),
    runsForSources: async () => prior,
    startRun: async (r: { sourceId: string }) => {
      started.push(r.sourceId);
      return { id: "run", created: true };
    },
  } as unknown as OpsStore;
  return { store, started };
}

const held = (createdAt: string, reason = "stale_fact: reading"): OpsSourceRun => ({ sourceId: SOURCE, state: "held", reason, createdAt });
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
    const resolved = Array.from({ length: 5 }, (_, i) => ({ sourceId: SOURCE, state: "resolved" as const, reason: null, createdAt: `2026-12-08T1${i}:00:00.000Z` }));
    const bounded = fakeStore(resolved);
    expect(await startSourceRuns(bounded.store, ORG, PLAYBOOK, "tire_signal_episode", 5, [live("2026-12-09T08:00:00.000Z")])).toEqual({ started: 0 });
  });
});
