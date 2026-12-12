import { describe, expect, it, vi } from "vitest";
import { collectedSources, runRepairDetectors } from "./warningDesk.js";
import type { RepairsDetectorResult, TireDetectorResult } from "./playbooks/repairs/index.js";

// R#7 (audit 2026-12-09): the road worker's detector reads a warning kind only when this pass's sync collected its
// source without an error, so a failed Samsara read never opens a case from a lamp that may have gone dark since.
describe("warning desk — which sources this pass collected (R#7)", () => {
  it("a source read cleanly counts; one that errored, or was never run, does not", () => {
    const got = collectedSources({
      lamp: { fetched: 3, written: 3, refused: 0 },
      dvir: { fetched: 0, written: 0, refused: 0, error: "Samsara 503" },
      safety: { fetched: 1, written: 1, refused: 0 },
    });
    expect([...got].sort()).toEqual(["lamp", "safety"]);
  });

  it("HOS's own 'not due' is current by its cadence; any other skip is not a read", () => {
    const got = collectedSources({
      hos: { fetched: 0, written: 0, refused: 0, skipped: "not due" },
      alert: { fetched: 0, written: 0, refused: 0, skipped: "no alert rule is on" },
    });
    expect([...got]).toEqual(["hos"]);
  });
});

// T1#1 + D-RW66: a detector that throws never fails the pass or the other detector, and is counted for the alarm.
describe("warning desk — the repair detectors fail alone and are counted (T1#1, D-RW66)", () => {
  const signalsOk: RepairsDetectorResult = { skipped: null, staleKinds: [], signals: 1, opened: 1, added: 0, unchanged: 0, refused: 0, wouldOpen: 0, unknownUnit: 0, repeats: 0, repeatFailed: 0 };
  const tiresOk: TireDetectorResult = { skipped: null, handoffs: 0, opened: 0, added: 0, unchanged: 0, refused: 0, wouldOpen: 0, repeats: 0, repeatFailed: 0 };
  const boom = async (): Promise<never> => { throw new Error("tire_signal_episodes: statement timeout"); };

  it("the tire detector throws → tires null, the signal detector still ran, failed = 1", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let signalRan = false;
    const r = await runRepairDetectors("org-1", { signal: async () => { signalRan = true; return { ...signalsOk }; }, tire: boom });
    expect(signalRan).toBe(true);
    expect(r).toEqual({ signals: signalsOk, tires: null, failed: 1 });
    expect(String(logged.mock.calls[0]![0])).toContain("[warning-desk] repairs tire detector failed for org org-1");
    logged.mockRestore();
  });

  it("both throw → failed = 2; neither throws → failed = 0", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await runRepairDetectors("org-1", { signal: boom, tire: boom })).toEqual({ signals: null, tires: null, failed: 2 });
    expect(await runRepairDetectors("org-1", { signal: async () => ({ ...signalsOk }), tire: async () => ({ ...tiresOk }) })).toMatchObject({ failed: 0 });
    logged.mockRestore();
  });
});

// D-RW66: the CloudWatch alarm (infra/server/cloudwatch/repair-detectors.sh) counts this one JSON line, written only
// when a detector failed — a clean pass writes nothing, so "no data" is never mistaken for a failure.
describe("warning desk — a failed repair detector writes the alarm's metric line (D-RW66)", () => {
  const boom = async (): Promise<never> => {
    throw new Error("boom");
  };

  it("one failure → one `repairDetector` line naming the org and which detector failed", async () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runRepairDetectors("org-1", { signal: boom, tire: async () => ({}) as TireDetectorResult });
    const lines = log.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("repairDetector"));
    expect(lines.map((l) => JSON.parse(l))).toEqual([{ opsMetric: "repairDetector", orgId: "org-1", failed: 1, signal: 1, tire: 0 }]);
    err.mockRestore();
    log.mockRestore();
  });

  it("a clean pass writes no metric line", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runRepairDetectors("org-1", { signal: async () => ({}) as RepairsDetectorResult, tire: async () => ({}) as TireDetectorResult });
    expect(log.mock.calls.some((c) => String(c[0]).includes("repairDetector"))).toBe(false);
    log.mockRestore();
  });
});
