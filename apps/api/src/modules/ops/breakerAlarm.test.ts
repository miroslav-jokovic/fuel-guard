import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { OPS_BREAKER_RECHECK_MIN, type OpsSourceFreshness } from "@silvicom/shared";
import { T0, opsRunnerWorld as world } from "../../testing/opsRunnerWorld.js";
import { OPS_RUNNER_INTERVAL_MS } from "./runtime.js";
import { opsTick } from "./scheduler.js";

// D-ORC42 × D-ORC36: `silvicom-<env>-ops-breaker-open` alarms on the tick line's `breakerOpenMaxMin`, which is a
// SAMPLE — a tick reports only the breakers its claimed runs derived. Production 2026-12-11 → 12-12: one FleetPal
// breaker open all evening, and the 5-minute alarm went OK for a minute every ~11 (22 ALARM/OK pairs), because a
// held run's 5-minute recheck often landed just past the window and the ticks between said 0.

const SCRIPT = new URL("../../../../../infra/server/cloudwatch/ops-runner.sh", import.meta.url);

/** One `alarm <name> "<description>" <metric> <statistic> <period> <periods> <threshold> …` line of the script. */
function alarmLine(name: string) {
  const m = readFileSync(SCRIPT, "utf8").match(new RegExp(`^alarm ${name} "[^"]*" (\\w+) (\\w+) (\\d+) (\\d+) (\\d+) (\\w+) (\\w+)$`, "m"));
  expect(m, `alarm ${name} in ops-runner.sh`).not.toBeNull();
  const [, metric, statistic, period, periods, threshold] = m!;
  return { metric, statistic, periodSec: Number(period), periods: Number(periods), threshold: Number(threshold) };
}

describe("the breaker-open alarm sees an open breaker on every window", () => {
  it("the metric is a sample: ticks between a held run's rechecks report 0 while the breaker stays open", async () => {
    const stale: OpsSourceFreshness = { source: "samsara_positions", label: "Truck positions", lastSuccessAt: new Date(T0.getTime() - 3 * 3_600_000).toISOString(), targetMs: 10 * 60_000 };
    const w = world({ sourceHealth: async () => [stale] });
    w.store.addRun();
    const minutes: number[] = [];
    for (let t = 0; t <= OPS_BREAKER_RECHECK_MIN * 2; t += OPS_RUNNER_INTERVAL_MS / 60_000) {
      minutes.push((await opsTick(w.deps, false)).metric.breakerOpenMaxMin);
      w.advance(OPS_RUNNER_INTERVAL_MS / 60_000);
    }
    // Open on the claim and each recheck, 0 on every tick between: the gap an alarm window has to span.
    expect(minutes.filter((m) => m > 30)).toHaveLength(3);
    expect(minutes.filter((m) => m === 0).length).toBeGreaterThan(minutes.length / 2);
  });

  it("its window exceeds the longest gap between samples: recheck + the due-lag alarm's line + one tick", () => {
    const breaker = alarmLine("breaker-open");
    const dueLag = alarmLine("due-lag");
    expect(breaker).toMatchObject({ metric: "breakerOpenMaxMin", statistic: "Maximum", periods: 1, threshold: 30 });
    expect(dueLag.metric).toBe("dueLagSec");
    // A recheck is claimed no later than its due time plus the lag the due-lag alarm tolerates; past that line
    // the due-lag alarm is the one that should be ringing. Was 300 s — shorter than one recheck cycle.
    const longestGapSec = OPS_BREAKER_RECHECK_MIN * 60 + dueLag.threshold + OPS_RUNNER_INTERVAL_MS / 1000;
    expect(breaker.periodSec).toBeGreaterThan(longestGapSec);
    expect(breaker.periodSec % 60).toBe(0); // CloudWatch periods over a minute are whole minutes
  });
});
