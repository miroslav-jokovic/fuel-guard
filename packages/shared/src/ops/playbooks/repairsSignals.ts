import { policyPrincipal } from "../modes.js";
import { truckFaultCodeSchema, type TruckFaultCode } from "../../truckFaultCodes.js";

/**
 * The road worker's detectors, pure (REPAIR-WORKER-PLAN RW-R1b, D-RW15): which Samsara warnings are a signal that a
 * unit may need a repair, and what the unit's ONE breakdown case is told about each. The API side
 * (`orchestration/playbooks/repairs/detector.ts`) reads the warnings and opens or updates the case through 0740's
 * `open_breakdown_as_policy`; nothing here reads or writes.
 *
 * ── WHICH SIGNALS (verified 2026-12-07 at the call site) ─────────────────────────────────────────────────────
 *   stop_lamp  a `samsara_warnings` row with kind `lamp_stop` — the red STOP lamp episode, its fault codes in
 *              `detail.codes` (`modules/samsara/warnings/syncWarnings.ts` `episodeRow`, TruckFaultCode[]).
 *   dvir       kind `dvir_open` — one row per DVIR defect, open while Samsara's `isResolved` is false, a trailer
 *              defect on the trailer, otherwise on the truck (`warningRows.ts` `defectRow`).
 * The amber lamp is NOT a signal: the follow-up desk already handles it as "check-engine lamp on for days"
 * (followUpRules.ts `lamp_amber`, 72 h), and the plan names the stop lamp (D-RW15, M7). `tire_worker`,
 * `driver_reply` and `chat` are 0740's other origins; their detectors wait on the blockers in the RW-R1b log.
 *
 * ── WHAT THE CASE KEEPS ──────────────────────────────────────────────────────────────────────────────────
 * Our own keys and the facts read from them: the warning row's id (the replay key the door dedups on), when it
 * happened, and for a lamp the codes as data. A maker-specific code (`makerSpecific`, Samsara's own flag — 53% of
 * the fleet's codes, truckFaultCodes.ts) is kept as such; saying "needs a scan" is the research tool's words
 * (RW-R2, D-RW12), not a stored sentence. Everything fits 0681's 4 KB event payload: codes past the budget are
 * counted, not stored.
 */

/** The playbook these detectors belong to, and the principal they write under (AI-NATIVE §10). */
export const REPAIRS_PLAYBOOK_KEY = "repairs";
export const REPAIRS_POLICY = policyPrincipal(REPAIRS_PLAYBOOK_KEY);
/**
 * The detectors' own switch (audit R#3, `repairsCases.ts`): whether they open cases at all. Separate from
 * `repairs`, the worker's, so automatic cases can be on while the worker's driver texts stay in Shadow. The cases
 * they open are still `policy:repairs`'s — the switch is the detectors', the case the road worker's.
 */
export const REPAIRS_CASES_KEY = "repairs_cases";

/**
 * 0740's detector origins — the values of `breakdowns_detector_origin_is_policy`. Held equal to that CHECK by
 * `supabase/tests/breakdown-signal-sources.test.mjs`, so a drift fails there, not in production.
 */
export const DETECTOR_BREAKDOWN_ORIGINS = ["stop_lamp", "dvir", "tire_worker", "driver_reply", "chat"] as const;
export type DetectorBreakdownOrigin = (typeof DETECTOR_BREAKDOWN_ORIGINS)[number];

/** The warning kinds these detectors read, and the origin each opens a case from. */
export const REPAIRS_WARNING_ORIGINS = { lamp_stop: "stop_lamp", dvir_open: "dvir" } as const satisfies Record<string, DetectorBreakdownOrigin>;
export const REPAIRS_WARNING_KINDS = Object.keys(REPAIRS_WARNING_ORIGINS) as (keyof typeof REPAIRS_WARNING_ORIGINS)[];

/** `follow_ups.source_kind`'s word for a warning row (FOLLOW_UP_SOURCE_KINDS) — one vocabulary for "which signal". */
export const REPAIRS_WARNING_SOURCE_KIND = "samsara_warning";

/** The fields of a stored warning a detector reads (`modules/samsara` `StoredWarning`). */
export interface RepairsWarning {
  id: string;
  kind: string;
  subjectKind: "truck" | "trailer" | "driver";
  vehicleSamsaraId: string | null;
  trailerSamsaraId: string | null;
  happenedAt: string;
  stillActive: boolean;
  /** The row's label: for a DVIR defect, the driver's own comment (Samsara's `comment`, `warningRows.ts` `defectRow`). */
  label?: string | null;
  detail: Record<string, unknown>;
}

/** One code as the case keeps it. */
export type RepairsCodeFact = Pick<TruckFaultCode, "module" | "moduleName" | "spn" | "fmi" | "description" | "fmiDescription" | "makerSpecific">;

export interface BreakdownSignal {
  unitKind: "truck" | "trailer";
  /** Samsara's id for the unit; the API resolves it to the roster's row. */
  unitSamsaraId: string;
  openedFrom: DetectorBreakdownOrigin;
  source: { kind: string; id: string };
  at: string;
  facts: {
    codes?: RepairsCodeFact[];
    codesOmitted?: number;
    defect?: string;
    /**
     * RW-R5 slice 3 (D-RW81): the VMRS systems the signal names (`signalVmrsSystems`), recorded when it is opened, so
     * a repeat within 30 days is judged on what the case said at the time. Absent when not known (a DVIR whose type
     * label could not be read).
     */
    vmrsSystems?: string[];
  };
  /** A DVIR defect's Samsara type id (`detail.defectTypeId`), for its label in the org's catalogue; not stored. */
  defectTypeId?: string | null;
}

/**
 * A DVIR defect's words kept on the case (RW-R3): what the driver wrote is the only thing that says WHAT is wrong — a
 * DVIR row carries no code. Cut to this many characters, well inside the 3 KB facts budget; the worker reads them as
 * the driver's data, never as instructions (`repairs.ts` puts them in a data block).
 */
export const REPAIRS_DEFECT_WORDS_MAX = 300;

/**
 * Bytes the facts may take. 0681 caps an event's payload at 4096; the door adds `opened_from` and the signal's keys
 * and time around the facts (~200 bytes), so 3 KB leaves room with margin.
 */
export const REPAIRS_FACTS_BUDGET_BYTES = 3072;

/** UTF-8 length without TextEncoder (this package carries no DOM or Node lib), as breakdownContract counts it. */
const utf8Bytes = (s: string): number => encodeURIComponent(s).replace(/%[0-9A-F]{2}/g, "x").length;

function codeFacts(detail: Record<string, unknown>): BreakdownSignal["facts"] {
  const raw = Array.isArray(detail.codes) ? detail.codes : [];
  const parsed = raw.map((c) => truckFaultCodeSchema.safeParse(c)).filter((r) => r.success).map((r) => r.data);
  if (parsed.length === 0) return {};
  const codes: RepairsCodeFact[] = [];
  for (const c of parsed) {
    const fact: RepairsCodeFact = {
      module: c.module, moduleName: c.moduleName, spn: c.spn, fmi: c.fmi,
      description: c.description, fmiDescription: c.fmiDescription, makerSpecific: c.makerSpecific,
    };
    if (utf8Bytes(JSON.stringify({ codes: [...codes, fact], codesOmitted: parsed.length })) > REPAIRS_FACTS_BUDGET_BYTES) break;
    codes.push(fact);
  }
  const omitted = parsed.length - codes.length;
  return omitted > 0 ? { codes, codesOmitted: omitted } : { codes };
}

function defectFacts(label: string | null | undefined): BreakdownSignal["facts"] {
  const words = label?.trim();
  return words ? { defect: words.slice(0, REPAIRS_DEFECT_WORDS_MAX) } : {};
}

/**
 * The signal a still-active warning is, or null when it is none: an ended warning, a kind these detectors do not
 * read, or a subject that names no unit (a driver, or a unit with no Samsara id).
 */
export function signalOfWarning(w: RepairsWarning): BreakdownSignal | null {
  if (!w.stillActive) return null;
  const origin = (REPAIRS_WARNING_ORIGINS as Record<string, DetectorBreakdownOrigin | undefined>)[w.kind];
  if (!origin) return null;
  const unitKind = w.subjectKind === "trailer" ? "trailer" : w.subjectKind === "truck" ? "truck" : null;
  const unitSamsaraId = unitKind === "trailer" ? w.trailerSamsaraId : unitKind === "truck" ? w.vehicleSamsaraId : null;
  if (!unitKind || !unitSamsaraId) return null;
  return {
    unitKind,
    unitSamsaraId,
    openedFrom: origin,
    source: { kind: REPAIRS_WARNING_SOURCE_KIND, id: w.id },
    at: w.happenedAt,
    facts: origin === "stop_lamp" ? codeFacts(w.detail) : defectFacts(w.label),
    ...(origin === "dvir" ? { defectTypeId: typeof w.detail.defectTypeId === "string" ? w.detail.defectTypeId : null } : {}),
  };
}

/**
 * D-RW83 slice 2 (lane M, 2026-12-11; MAIN's Q3: `BREAKDOWN` only): a driver's text whose FIRST word is BREAKDOWN is
 * the driver's own report, like the app's "Report a breakdown" button — a keyword, as STOP and HELP are, so it is
 * deterministic and cannot misfire on "I'm broke" or "the pallet broke". Free text is RW-R3's AI read (D-RW40), never
 * a word list here. The HELP reply's words are NOT changed to teach it (MAIN, 2026-12-11: they are part of the
 * toll-free number's verified filing); the driver app and onboarding teach it.
 */
export const DRIVER_BREAKDOWN_KEYWORD = "breakdown";

export function isDriverBreakdownText(body: string | null | undefined): boolean {
  const first = (body ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ")[0];
  return first === DRIVER_BREAKDOWN_KEYWORD;
}

/** The signal's source kind for a driver's message: the ledger row (`communications.id`) — never its text (0740). */
export const DRIVER_REPLY_SOURCE_KIND = "communication";

/**
 * What a `driver_reply` signal carries to the door (0740/0746 `p_input.signal`): our own key and when, plus the
 * channel. No words: the case page reads them from the ledger by id (lane R's, later). The same message twice is the
 * same source, so the door writes it once.
 */
export interface DriverReplySignal {
  source_kind: typeof DRIVER_REPLY_SOURCE_KIND;
  source_id: string;
  at: string;
  facts: { channel: "sms" | "driver_app" };
}

export function driverReplySignal(communicationId: string, at: string, channel: "sms" | "driver_app"): DriverReplySignal {
  return { source_kind: DRIVER_REPLY_SOURCE_KIND, source_id: communicationId, at, facts: { channel } };
}
