/**
 * Samsara payloads → one `samsara_warnings` row shape (WARNING-DESK-PLAN D-WD4). Pure: no clock, no I/O.
 *
 * Six sources, one row. Each parser takes exactly what the live API returned on 2026-11-26 (shapes in
 * the plan §1) and refuses — returns null — anything without the identity the row is keyed on, so a
 * vendor shape change shows up as `refused` in the run's stats rather than as a half-filled row.
 *
 * Nothing outside `modules/samsara` parses a Samsara payload (docs/ARCHITECTURE.md §2); the desk reads
 * these rows.
 */
import {
  alertRuleDefault,
  alertRuleKey,
  faultCodeGroup,
  HOS_DRIVING_TYPES,
  SERIOUS_SAFETY_BEHAVIOURS,
  type AlertConfigurationSummary,
  type TruckFaultCode,
  type WarningSource,
  type WarningSubject,
} from "@silvicom/shared";
import { parseFaultReading } from "./faultCodes.js";

export interface WarningRow {
  org_id: string;
  source: WarningSource;
  source_key: string;
  kind: string;
  subject_kind: WarningSubject;
  vehicle_samsara_id: string | null;
  trailer_samsara_id: string | null;
  driver_samsara_id: string | null;
  unit_name: string | null;
  driver_name: string | null;
  label: string;
  happened_at: string;
  ended_at: string | null;
  still_active: boolean;
  samsara_url: string | null;
  detail: Record<string, unknown>;
  updated_at: string;
}

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);
const idOf = (v: unknown): string | null => str(obj(v)?.id) ?? (typeof obj(v)?.id === "number" ? String(obj(v)?.id) : null);
const nameOf = (v: unknown): string | null => str(obj(v)?.name);
const isoOrNull = (v: unknown): string | null => {
  const s = str(v);
  return s && Number.isFinite(Date.parse(s)) ? new Date(Date.parse(s)).toISOString() : null;
};

/** A truck Samsara still lists after a device swap or a sale ("783 - OLD", "556 - SOLD"): not ours to chase. */
export function isRetiredUnitName(name: string | null): boolean {
  return name !== null && /\s-\s*(OLD|SOLD)\b/i.test(name);
}

/** The detail column holds ≤ 2 KB (0653's CHECK); trim long strings rather than fail the row. */
function smallDetail(d: Obj): Obj {
  const out: Obj = {};
  for (const [k, v] of Object.entries(d)) {
    if (v === null || v === undefined) continue;
    out[k] = typeof v === "string" ? v.slice(0, 300) : v;
  }
  return JSON.stringify(out).length > 1800 ? { note: "detail trimmed" } : out;
}

interface Base {
  orgId: string;
  seenAt: string;
}

/**
 * One alert incident (`GET /alerts/incidents/stream`). Keyed on `incidentUrl`, which is unique per
 * incident (1,764 of 1,764 in ten days). The subject comes from the configuration's derived rule:
 * speed and low fuel are the driver's, the rest the truck's.
 */
export function alertIncidentRow(raw: unknown, config: AlertConfigurationSummary, b: Base): WarningRow | null {
  const i = obj(raw);
  const url = str(i?.incidentUrl);
  const at = isoOrNull(i?.happenedAtTime);
  if (!i || !url || !at) return null;
  const conditions = Array.isArray(i.conditions) ? i.conditions : [];
  let vehicle: unknown = null;
  let driver: unknown = null;
  let trailer: unknown = null;
  const triggerIds: number[] = [];
  for (const c of conditions) {
    const co = obj(c);
    if (typeof co?.triggerId === "number") triggerIds.push(co.triggerId);
    for (const d of Object.values(obj(co?.details) ?? {})) {
      const dd = obj(d);
      vehicle ??= dd?.vehicle ?? null;
      driver ??= dd?.driver ?? null;
      trailer ??= dd?.trailer ?? null;
    }
  }
  const resolved = i.isResolved === true;
  const subject = alertRuleDefault(config).subject;
  return {
    org_id: b.orgId,
    source: "alert",
    source_key: url,
    kind: alertRuleKey(config.id),
    subject_kind: subject === "trailer" && !trailer ? "truck" : subject,
    vehicle_samsara_id: idOf(vehicle),
    trailer_samsara_id: idOf(trailer),
    driver_samsara_id: idOf(driver),
    unit_name: nameOf(vehicle) ?? nameOf(trailer),
    driver_name: nameOf(driver),
    label: config.name,
    happened_at: at,
    ended_at: resolved ? isoOrNull(i.resolvedAtTime) : null,
    still_active: !resolved,
    samsara_url: url,
    detail: smallDetail({ triggerIds }),
    updated_at: b.seenAt,
  };
}

/**
 * One safety event (`GET /safety-events/stream`, includeAsset + includeDriver). Keyed on the event id.
 * Serious if any behaviour is in SERIOUS_SAFETY_BEHAVIOURS (D-WD11). Samsara's coaching state rides in
 * `detail` so the desk shows it without asking Samsara again (D-WD8). A dismissed event is not a
 * warning: it is stored inactive so a re-read cannot resurrect it, and the evaluator never counts it.
 */
export function safetyEventRow(raw: unknown, b: Base): WarningRow | null {
  const e = obj(raw);
  const id = str(e?.id);
  const at = isoOrNull(e?.startMs) ?? isoOrNull(e?.createdAtTime);
  if (!e || !id || !at) return null;
  const labels = (Array.isArray(e.behaviorLabels) ? e.behaviorLabels : [])
    .map((l) => str(obj(l)?.label))
    .filter((l): l is string => l !== null);
  const state = str(e.eventState);
  const dismissed = state === "dismissed";
  const serious = labels.some((l) => SERIOUS_SAFETY_BEHAVIOURS.has(l));
  return {
    org_id: b.orgId,
    source: "safety",
    source_key: id,
    kind: dismissed ? "safety_dismissed" : serious ? "safety_serious" : "safety_other",
    subject_kind: "driver",
    vehicle_samsara_id: idOf(e.asset),
    trailer_samsara_id: null,
    driver_samsara_id: idOf(e.driver),
    unit_name: nameOf(e.asset),
    driver_name: nameOf(e.driver),
    label: labels.length ? labels.join(", ") : "Safety event",
    happened_at: at,
    ended_at: at,
    still_active: false,
    samsara_url: str(e.inboxEventUrl),
    detail: smallDetail({ eventState: state, hasVideo: Array.isArray(e.media) && e.media.length > 0 }),
    updated_at: b.seenAt,
  };
}

/**
 * One DVIR defect (`GET /defects/stream`). Keyed on the defect id; open while `isResolved` is false.
 * A trailer defect is the trailer's, otherwise the truck's.
 */
export function defectRow(raw: unknown, b: Base): WarningRow | null {
  const d = obj(raw);
  const id = str(d?.id) ?? (typeof d?.id === "number" ? String(d.id) : null);
  const at = isoOrNull(d?.createdAtTime);
  if (!d || !id || !at) return null;
  const trailerId = idOf(d.trailer);
  const vehicleId = idOf(d.vehicle);
  if (!trailerId && !vehicleId) return null;
  const resolved = d.isResolved === true;
  return {
    org_id: b.orgId,
    source: "dvir",
    source_key: id,
    kind: "dvir_open",
    subject_kind: trailerId ? "trailer" : "truck",
    vehicle_samsara_id: vehicleId,
    trailer_samsara_id: trailerId,
    driver_samsara_id: null,
    unit_name: nameOf(d.trailer) ?? nameOf(d.vehicle),
    driver_name: null,
    label: str(d.comment)?.trim() || "Defect reported on inspection",
    happened_at: at,
    ended_at: resolved ? isoOrNull(d.resolvedAtTime) ?? isoOrNull(d.updatedAtTime) : null,
    still_active: !resolved,
    samsara_url: null,
    detail: smallDetail({ dvirId: str(d.dvirId), defectTypeId: str(d.defectTypeId) }),
    updated_at: b.seenAt,
  };
}

/** Midnight UTC of an instant's date, as ISO — a per-day key when Samsara gives no day. */
function utcDayOf(iso: string | null): string | null {
  return iso ? `${iso.slice(0, 10)}T00:00:00.000Z` : null;
}

/**
 * One HOS violation (`GET /fleet/hos/violations`). A broken driving limit is keyed on driver + type +
 * the moment it began.
 *
 * ── LOGS NOT SUBMITTED ARE KEYED BY THEIR DAY (WARNING-DESK-V2-PLAN D-WD19) ──────────────────────
 * An uncertified log is a fact about one driver-DAY, and Samsara restamps the CURRENT day's
 * `violationStartTime` on every read (measured 2026-11-28: one driver's 11-26 came back at 13:43, 14:47,
 * 15:47… — 2,393 rows for 493 driver-days). Keyed on that moving time, each hourly re-read was a new
 * warning, and every line read "31 times". So `unsubmittedLogs` is keyed — and dated — by
 * `day.startTime`, the driver's day as Samsara draws it, which a finished day already carried. A
 * violation with no day (not seen live) falls back to the UTC date of its time, which is still one key
 * per day, never one per read.
 */
export function hosViolationRow(raw: unknown, b: Base): WarningRow | null {
  const v = obj(raw);
  const type = str(v?.type);
  const driverId = idOf(v?.driver);
  const dayStart = isoOrNull(obj(v?.day)?.startTime);
  const startedAt = isoOrNull(v?.violationStartTime);
  const at = type === "unsubmittedLogs" ? (dayStart ?? utcDayOf(startedAt)) : (startedAt ?? dayStart);
  if (!v || !type || !driverId || !at) return null;
  const kind = type === "unsubmittedLogs" ? "hos_unsubmitted" : HOS_DRIVING_TYPES.has(type) ? "hos_driving" : null;
  if (!kind) return null;
  return {
    org_id: b.orgId,
    source: "hos",
    source_key: `${driverId}:${type}:${at}`,
    kind,
    subject_kind: "driver",
    vehicle_samsara_id: null,
    trailer_samsara_id: null,
    driver_samsara_id: driverId,
    unit_name: null,
    driver_name: nameOf(v.driver),
    label: str(v.description) ?? type,
    happened_at: at,
    ended_at: at,
    still_active: false,
    samsara_url: null,
    detail: smallDetail({ type, durationMs: typeof v.durationMs === "number" ? v.durationMs : null }),
    updated_at: b.seenAt,
  };
}

/** The lamps one truck shows right now, from its `faultCodes` stat. */
export interface TruckLamps {
  vehicleId: string;
  name: string | null;
  stop: boolean;
  amber: boolean;
  /**
   * The codes behind the lamp, kept on the lamp row as the drawer's fallback when Samsara does not
   * answer (D-ORM10). Whole codes — SPN, FMI, module — because 53% of live codes have no description
   * (measured 2026-11-27) and a description alone told the shop nothing. At most `LAMP_DETAIL_CODES`,
   * then cut to `LAMP_DETAIL_BYTES` (below).
   */
  codes: TruckFaultCode[];
}

export const LAMP_DETAIL_CODES = 8;
const LAMP_DETAIL_TEXT = 80;

export function truckLamps(raw: unknown): TruckLamps | null {
  const v = obj(raw);
  const id = idOf(v);
  if (!v || !id) return null;
  const name = nameOf(v);
  if (isRetiredUnitName(name)) return null;
  const { codes, lamps } = parseFaultReading(v.faultCodes);
  const short = (t: string | null) => (t && t.length > LAMP_DETAIL_TEXT ? t.slice(0, LAMP_DETAIL_TEXT) : t);
  return {
    vehicleId: id,
    name,
    stop: lamps?.stop === true,
    amber: lamps?.warning === true || lamps?.emissions === true,
    codes: fitDetail(vehicleCodesFirst(codes).slice(0, LAMP_DETAIL_CODES).map((c) => ({ ...c, moduleName: short(c.moduleName), description: short(c.description), fmiDescription: short(c.fmiDescription) }))),
  };
}

/**
 * Drop codes from the end until `{ codes }` is under `LAMP_DETAIL_BYTES` as text — the row is refused
 * outright past 0653's `pg_column_size(detail) <= 2048`, and a refused row would fail the collector's
 * whole lamp write, not just this truck's. The budget is TEXT bytes but the CHECK measures jsonb, which
 * is larger: on the live fleet's worst truck (2026-11-27), 1,556 text bytes were 2,007 in production's
 * Postgres — 41 bytes from refusal — and 1,199 were 1,604. Hence 1,200, which kept 205 of 217 live
 * codes; the twelve cut were on trucks with more than seven.
 */
export const LAMP_DETAIL_BYTES = 1200;

/** When codes must be cut, the truck's own go first and the cameras' and radios' last (Q-ORM7). */
function vehicleCodesFirst(codes: TruckFaultCode[]): TruckFaultCode[] {
  return [...codes.filter((c) => faultCodeGroup(c) === "vehicle"), ...codes.filter((c) => faultCodeGroup(c) === "electronics")];
}
function fitDetail(codes: TruckFaultCode[]): TruckFaultCode[] {
  const out = [...codes];
  while (out.length > 0 && Buffer.byteLength(JSON.stringify({ codes: out })) > LAMP_DETAIL_BYTES) out.pop();
  return out;
}
