// RW-R5 slice 3 (D-RW81): when a detector opens a NEW case, it names the repair it repeats — the unit's newest case
// closed as repaired in the last 30 days — through 0774's `link_breakdown_repeat_as_policy`. On the shared VMRS system
// when both cases name one (`repeatLink`), on the unit alone when either names none, not at all when they name two
// different problems. Never a reopen: the old case stays closed, and the new one carries the link for the desk.
import { repeatLink, signalVmrsSystems, TIRE_VMRS_SYSTEM, type BreakdownEvent } from "@silvicom/shared";

/** 0774's window, and the orders-v 15 rule: "a new signal … within 30 days of a close". */
export const REPAIRS_REPEAT_WINDOW_DAYS = 30;

export type RepeatUnit = { kind: "truck"; vehicleId: string } | { kind: "trailer"; trailerId: string };

export interface RepeatDeps {
  readRecentRepair(orgId: string, unit: RepeatUnit, sinceIso: string): Promise<{ id: string; events: Pick<BreakdownEvent, "kind" | "payload">[] } | null>;
  linkRepeat(orgId: string, policy: string, id: string, prior: string, system: string | null): Promise<{ id: string; linked: boolean } | { code: string }>;
}

type SignalPayload = { signal?: { facts?: { vmrsSystems?: unknown; codes?: unknown; kind?: unknown } } };

/**
 * The systems a closed case's own signals named. The recorded `vmrsSystems` first (what the case said at the time);
 * for a signal recorded before them, a lamp's codes and a tire hand-off are read through the same table. A DVIR
 * without them names nothing: its type label was never kept, and a label read today is not what it said then.
 */
export function systemsOfEvents(events: readonly Pick<BreakdownEvent, "kind" | "payload">[]): string[] {
  const out = new Set<string>();
  for (const e of events) {
    if (e.kind !== "opened" && e.kind !== "signal") continue;
    const f = (e.payload as SignalPayload).signal?.facts;
    if (!f) continue;
    if (Array.isArray(f.vmrsSystems)) {
      for (const s of f.vmrsSystems) if (typeof s === "string") out.add(s);
    } else if (Array.isArray(f.codes)) {
      for (const s of signalVmrsSystems({ kind: "lamp", codes: f.codes as { module: number | null }[] })) out.add(s);
    } else if (typeof f.kind === "string") {
      out.add(TIRE_VMRS_SYSTEM);
    }
  }
  return [...out].sort();
}

/**
 * After a detector OPENED case `id` (never on a signal added to an open case): link it to the repair it repeats.
 * `linked` on a new link, `none` with no recent repair, `different` when the two name different problems.
 */
export async function linkIfRepeat(d: RepeatDeps, orgId: string, policy: string, unit: RepeatUnit, id: string, systems: readonly string[], now: Date): Promise<"linked" | "none" | "different" | "refused"> {
  const since = new Date(now.getTime() - REPAIRS_REPEAT_WINDOW_DAYS * 86_400_000).toISOString();
  const prior = await d.readRecentRepair(orgId, unit, since);
  if (!prior || prior.id === id) return "none";
  const rule = repeatLink(systems, systemsOfEvents(prior.events));
  if (!rule.link) return "different";
  const r = await d.linkRepeat(orgId, policy, id, prior.id, rule.system);
  return "linked" in r ? "linked" : "refused";
}
