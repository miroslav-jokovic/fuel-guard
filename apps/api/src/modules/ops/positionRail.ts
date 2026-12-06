// D-ORC118 (2026-12-06): the position re-read right before an action, shared by the runner's code path (runner.ts,
// before the planned actions) and the worker's harness (turn/harness.ts, on every action call). One rule, read from
// @silvicom/shared's `positionRecheck`, so the two paths cannot hold the truck to different bounds.
import { positionRecheck, type OpsPosition, type OpsPositionVerdict } from "@silvicom/shared";
import type { OpsPositionReader, PlaybookRuntime } from "./runtime.js";
import type { OpsRunRow } from "./store.js";

/** What the re-read found: null when nothing was re-read (no reader, no truck, or no position in the decision). */
export interface PositionCheck {
  verdict: OpsPositionVerdict | null;
  live: OpsPosition | null;
}

export async function checkPositionNow(reader: OpsPositionReader | undefined, run: OpsRunRow, pb: PlaybookRuntime<unknown>, facts: unknown, now: Date): Promise<PositionCheck | null> {
  if (!reader || !pb.usedPosition || !run.vehicle_id) return null;
  const used = pb.usedPosition(facts);
  if (!used) return null;
  const live = await reader(run.org_id, run.vehicle_id);
  return { verdict: positionRecheck(used, live, now), live };
}
