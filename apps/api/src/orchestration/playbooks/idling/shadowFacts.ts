// D-ORC118's wrong-fact check (ORC-I2, lane P): for every would-be idling text or call recorded in Shadow, the facts it
// rested on — the driver, the driver↔truck pairing, the truck, the place, the idle minutes and the duty status — are
// re-read AS OF the step's instant from the records that own them, and every difference is reported with the fact,
// both values and both sources. The bar is ZERO: one wrong-fact case stops the Shadow-day count (D-ORC118 (2)).
//
// ── WHAT EACH FACT IS CHECKED AGAINST ───────────────────────────────────────────────────────────────────────
//  · truck          `vehicles.unit_number` of the run's vehicle.
//  · driver         the run's step names a driver (`detail.driverId`): it must be the facts' driver, and the facts'
//                   HOS driver (`gate.hos.samsaraDriverId`) must be that driver's Samsara id (`drivers`).
//  · pairing        `driver_vehicle_assignments` open on the truck at the step's instant: the driver must be one of
//                   them. No assignment on record at that instant is UNVERIFIED (reported, not counted as wrong).
//  · duty status    the ELD segment in effect at the step's instant (`hos_duty_segments`, via the samsara module).
//  · idle minutes   the stop's own start (`idle_episodes.idle_since`) to the step's instant, within IDLE_MIN_SLACK.
//  · place          the position the step used must be fresh at the step's instant (POSITION_FRESH_MS), and within
//                   SAME_PLACE_METERS of where the stop began (`idle_episodes.started_lat/lng`): the same rules that
//                   define a stop, read, not restated. Samsara's place NAME has no history to re-read; the point does.
//  · phone          the number the step would have used against `drivers.phone` — the CURRENT value (no history is
//                   kept), named as such in the report.
import { metersBetween, normalisePhone, POSITION_FRESH_MS, SAME_PLACE_METERS } from "@silvicom/shared";

/**
 * How far the step's idle minutes may sit from the record's. The world is read at most WORLD_TTL_MS (20 s) before the
 * tick, and the tick runs every 30 s: a minute covers both; two leaves room for a slow Samsara call.
 */
export const IDLE_MIN_SLACK = 2;

/** The facts a recorded would-be act stored (`detail.facts`, IdlingFacts as written), read defensively. */
export interface StoredStepFacts {
  driverId?: string | null;
  unitNumber?: string | null;
  idleMinutes?: number | null;
  place?: string | null;
  gate?: {
    hos?: { samsaraDriverId?: string | null; dutyStatus?: string | null; fetchedAt?: string | null } | null;
    episode?: { idleSince?: string | null; latest?: { lat?: number; lng?: number; sampledAt?: string } | null } | null;
    driver?: { phone?: string | null } | null;
  } | null;
}

export interface ShadowActStep {
  runId: string;
  stepKey: string;
  at: string;
  vehicleId: string | null;
  episodeId: string | null;
  /** The driver the step itself names (`detail.driverId`). */
  driverId: string | null;
  facts: StoredStepFacts | null;
}

export interface FactRecords {
  vehicles: ReadonlyMap<string, { unitNumber: string | null; samsaraVehicleId: string | null }>;
  episodes: ReadonlyMap<string, { idleSince: string; startedLat: number | null; startedLng: number | null }>;
  drivers: ReadonlyMap<string, { samsaraDriverId: string | null; phone: string | null }>;
  /** By the truck's Samsara id. */
  pairings: ReadonlyMap<string, readonly { driverSamsaraId: string; startAt: string; endAt: string | null }[]>;
  /** By our driver id. */
  duty: ReadonlyMap<string, readonly { status: string; startedAt: string; endedAt: string | null }[]>;
}

export type FactName = "truck" | "driver" | "pairing" | "duty_status" | "idle_minutes" | "place" | "phone";

export interface FactFinding {
  runId: string;
  stepKey: string;
  at: string;
  fact: FactName;
  /** What the step rested on, and where it came from. */
  used: string | null;
  usedSource: string;
  /** What the record says for that instant, and which record. */
  recorded: string | null;
  recordedSource: string;
  /** wrong: the two disagree. unverified: the record holds nothing for that instant to compare with. */
  verdict: "wrong" | "unverified";
}

const openAt = (at: number, start: string, end: string | null) => Date.parse(start) <= at && (end === null || Date.parse(end) > at);

/** Every finding for one would-be act. An empty list is a step whose every checked fact matched its record. */
export function checkStepFacts(step: ShadowActStep, r: FactRecords): FactFinding[] {
  const out: FactFinding[] = [];
  const at = Date.parse(step.at);
  const f = step.facts ?? {};
  const add = (fact: FactName, used: string | null, usedSource: string, recorded: string | null, recordedSource: string, verdict: FactFinding["verdict"] = "wrong") =>
    out.push({ runId: step.runId, stepKey: step.stepKey, at: step.at, fact, used, usedSource, recorded, recordedSource, verdict });

  const vehicle = step.vehicleId ? r.vehicles.get(step.vehicleId) : undefined;
  if (vehicle && (f.unitNumber ?? null) !== vehicle.unitNumber) add("truck", f.unitNumber ?? null, "step facts: unitNumber", vehicle.unitNumber, "vehicles.unit_number");

  // Driver: the step's own driver, the facts' driver and the HOS driver must be one person.
  const driverId = f.driverId ?? null;
  if (step.driverId !== null && step.driverId !== driverId) add("driver", step.driverId, "step: driverId", driverId, "step facts: driverId");
  const driver = driverId ? r.drivers.get(driverId) : undefined;
  const hosDriver = f.gate?.hos?.samsaraDriverId ?? null;
  if (driver && hosDriver !== null && driver.samsaraDriverId !== hosDriver) add("driver", hosDriver, "step facts: gate.hos.samsaraDriverId (Samsara HOS)", driver.samsaraDriverId, "drivers.samsara_driver_id");

  // Pairing at the instant: the driver must be among those assigned to the truck then.
  const sv = vehicle?.samsaraVehicleId ?? null;
  const usedSamsara = driver?.samsaraDriverId ?? hosDriver;
  if (sv && usedSamsara) {
    const paired = (r.pairings.get(sv) ?? []).filter((p) => openAt(at, p.startAt, p.endAt)).map((p) => p.driverSamsaraId);
    if (paired.length === 0) add("pairing", usedSamsara, "step facts: driver's Samsara id", null, "driver_vehicle_assignments (none open at this instant)", "unverified");
    else if (!paired.includes(usedSamsara)) add("pairing", usedSamsara, "step facts: driver's Samsara id", paired.join(" "), "driver_vehicle_assignments open on the truck at this instant");
  }

  // Duty status at the instant, from the ELD log.
  const used = f.gate?.hos?.dutyStatus ?? null;
  if (driverId && used !== null) {
    const seg = (r.duty.get(driverId) ?? []).filter((s) => openAt(at, s.startedAt, s.endedAt)).sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
    const src = `step facts: gate.hos.dutyStatus (read ${f.gate?.hos?.fetchedAt ?? "at an unknown time"})`;
    if (!seg) add("duty_status", used, src, null, "hos_duty_segments (no segment at this instant)", "unverified");
    else if (seg.status !== used) add("duty_status", used, src, seg.status, `hos_duty_segments from ${seg.startedAt}`);
  }

  const ep = step.episodeId ? r.episodes.get(step.episodeId) : undefined;
  if (ep) {
    const recordedMin = (at - Date.parse(ep.idleSince)) / 60_000;
    if (typeof f.idleMinutes === "number" && Math.abs(f.idleMinutes - recordedMin) > IDLE_MIN_SLACK) {
      add("idle_minutes", String(Math.round(f.idleMinutes)), "step facts: idleMinutes", String(Math.round(recordedMin)), `idle_episodes.idle_since ${ep.idleSince} to the step`);
    }
    const usedSince = f.gate?.episode?.idleSince ?? null;
    if (usedSince !== null && Date.parse(usedSince) !== Date.parse(ep.idleSince)) add("idle_minutes", usedSince, "step facts: gate.episode.idleSince", ep.idleSince, "idle_episodes.idle_since");

    const p = f.gate?.episode?.latest;
    if (p?.sampledAt && at - Date.parse(p.sampledAt) > POSITION_FRESH_MS) {
      add("place", `sampled ${p.sampledAt}`, "step facts: gate.episode.latest.sampledAt", `older than ${POSITION_FRESH_MS / 60_000} min at ${step.at}`, "POSITION_FRESH_MS (stale reading)");
    }
    if (p && typeof p.lat === "number" && typeof p.lng === "number" && ep.startedLat !== null && ep.startedLng !== null) {
      const m = metersBetween({ lat: p.lat, lng: p.lng }, { lat: ep.startedLat, lng: ep.startedLng });
      if (m > SAME_PLACE_METERS) add("place", `${p.lat},${p.lng}`, "step facts: gate.episode.latest", `${ep.startedLat},${ep.startedLng} (${Math.round(m)} m away)`, `idle_episodes.started_lat/lng, SAME_PLACE_METERS ${SAME_PLACE_METERS}`);
    }
  }

  const usedPhone = normalisePhone(f.gate?.driver?.phone ?? null);
  if (driver && usedPhone !== null && usedPhone !== normalisePhone(driver.phone)) add("phone", usedPhone, "step facts: gate.driver.phone", normalisePhone(driver.phone), "drivers.phone (current; no history is kept)");
  return out;
}
