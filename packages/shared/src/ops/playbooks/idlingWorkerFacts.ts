import type { ContactConsentState } from "../../driverContactConsent.js";
import { metersBetween } from "../../idleEngine/timeline.js";

/**
 * The facts the idling WORKER reads beyond what the gate judges (OPERATIONS-ORCHESTRATOR-PLAN §5; ORC-I1 part 4,
 * the five read-tool gaps named in orchestrator-log/2026-12-04-orc-i1-read-tools.md). Gathered once per turn by
 * `gatherIdlingWorkerFacts` (api, playbooks/idling/workerFacts.ts) from each owner's reader — never per minute
 * tick, because only a run the rails do not hold wakes the worker (D-ORC68) and the 30-day history is a real read.
 *
 * None of these is read by the gate, so none changes a decision the code rule makes. Every field is nullable:
 * unknown is a fact the worker is told, and the prompt says unknown is never a reason (D-ORC69).
 */
export interface IdlingWorkerFacts {
  /** When these were gathered (ISO): the observed time of the facts with no source time of their own. */
  gatheredAt: string;
  /** Samsara's fuel level, percent, with its sample time; null when the truck does not report one. */
  fuel: { percent: number; at: string } | null;
  /** OEM optimized idle (engine starts and stops itself for the cab), from the truck's record (0048). */
  hasOptimizedIdle: boolean | null;
  /** The current load's trailer, from the roster: its type and whether it is a reefer. Null with no trailer. */
  trailer: { type: string | null; isReefer: boolean | null } | null;
  /** The driver's consent per channel (CN0, `driver_contact_consents`); null when no driver is on the truck. */
  consent: { texts: ContactConsentState | "none"; calls: ContactConsentState | "none" } | null;
  /** The last 30 days of idle stops, this one excluded (`idleHistoryFacts`); null when the read failed. */
  history: IdleHistoryFacts | null;
  /**
   * The driver's first name as a call greets them (`callFirstName` of the roster's display name), for the call's facts only —
   * no read tool shows it and no text uses it. Optional: absent on a recording made before calls (ORC-V1 rung 3).
   */
  driverFirstName?: string | null;
}

export interface IdleHistoryFacts {
  days: number;
  truck: { stops: number; idleHours: number };
  /** Null when no driver is known on the truck. */
  driver: { stops: number; idleHours: number } | null;
  /** The truck's stops within `IDLE_SAME_PLACE_METERS` of where it stands now: the repeat-place signal (§5). */
  truckHereBefore: number;
}

/** One past idle stop, as the idle module reads it. */
export interface PastIdleStop {
  vehicleId: string;
  driverId: string | null;
  idleSince: string;
  idleMinutes: number;
  lat: number;
  lng: number;
}

export const IDLE_HISTORY_DAYS = 30;
/**
 * "The same place": a truck stop's lot is a few hundred metres across, and the labelled set's repeat cases (D-ORC88)
 * were each one address. 300 m keeps two bays of one lot together and two lots apart.
 */
export const IDLE_SAME_PLACE_METERS = 300;

/** The 30-day summary the `idle_history` tool shows. The current stop (same truck, same `idleSince`) is excluded. */
export function idleHistoryFacts(
  past: readonly PastIdleStop[],
  now: { vehicleId: string; driverId: string | null; idleSince: string; at: { lat: number; lng: number } },
): IdleHistoryFacts {
  const others = past.filter((p) => !(p.vehicleId === now.vehicleId && p.idleSince === now.idleSince));
  const sum = (rows: readonly PastIdleStop[]) => ({ stops: rows.length, idleHours: Math.round((rows.reduce((n, r) => n + r.idleMinutes, 0) / 60) * 10) / 10 });
  const truck = others.filter((p) => p.vehicleId === now.vehicleId);
  return {
    days: IDLE_HISTORY_DAYS,
    truck: sum(truck),
    driver: now.driverId ? sum(others.filter((p) => p.driverId === now.driverId)) : null,
    truckHereBefore: truck.filter((p) => metersBetween(p, now.at) <= IDLE_SAME_PLACE_METERS).length,
  };
}
