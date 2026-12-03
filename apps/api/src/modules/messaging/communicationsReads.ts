import type { SupabaseClient } from "@supabase/supabase-js";
import {
  communicationStatus,
  type CommunicationAuthorKind,
  type CommunicationChannel,
  type CommunicationCounterpartKind,
  type CommunicationDirection,
  type CommunicationEventKind,
  type CommunicationStatus,
} from "@silvicom/shared";

/**
 * The communication ledger's reader for ONE case: every message about the case or to the people and units
 * it is about (OPERATIONS-ORCHESTRATOR-PLAN D-ORC17, ORC-C3 — written by lane C on assignment from the
 * coordinator, lane M idle; `communications.ts` stays the one writer).
 *
 * ── WHICH MESSAGES ARE A CASE'S ───────────────────────────────────────────────────────────────────
 * Two answers, merged, each one indexed (0694):
 *   · tagged with the case (`case_id`) — a playbook's message names its case when it sends (D-ORC17);
 *   · to or about the case's SUBJECT — its driver or its truck/trailer (`driver_id`, `vehicle_id`) — since
 *     the problem was first seen. Most messages today are not tagged: the driver line, the office's own
 *     texts and the idle texts write the driver and nothing else (ORC-M3). The boss's §7 list asks for
 *     "message, delivery/read" beside the case, and a dispatcher's text to the driver about the same tire is
 *     exactly that, tagged or not. The window starts at the case's first signal so last month's unrelated
 *     messages to the same driver are not dressed up as this problem's.
 *
 * ── STATUS IS DERIVED ─────────────────────────────────────────────────────────────────────────────
 * `communicationStatus()` over the message's events (communicationsContract.ts): never stored, so the desk,
 * the briefings and Ask 360 read one answer (the case colour's rule, D-ORC9).
 *
 * Every query is org-scoped: the API reads with the service role, which bypasses RLS.
 */

export interface CaseCommunicationScope {
  /** `follow_ups.id`. */
  caseId: string;
  /** Roster driver ids (`drivers.id`) the case is about or calls. */
  driverIds: readonly string[];
  /** Roster truck and trailer ids (`vehicles.id`, `trailers.id`) the case is about. */
  vehicleIds: readonly string[];
  /** When the problem was first seen; untagged messages before it are not the case's. */
  since: string;
}

export interface CaseCommunication {
  id: string;
  channel: CommunicationChannel;
  direction: CommunicationDirection;
  counterpartKind: CommunicationCounterpartKind;
  counterpartAddress: string | null;
  driverId: string | null;
  vehicleId: string | null;
  /** True when the message names this case; false when it reached the case's driver or unit untagged. */
  tagged: boolean;
  subject: string | null;
  /** The text as it was sent, cut at `CASE_COMMUNICATION_EXCERPT` characters for the desk. */
  excerpt: string;
  authorKind: CommunicationAuthorKind;
  authorRef: string | null;
  occurredAt: string;
  status: CommunicationStatus;
  /** When the status's own event happened; null when no event is recorded (`unknown`). */
  statusAt: string | null;
}

/** A desk shows the message, not an e-mail's whole body: the ledger keeps the whole text (D-ORC17). */
export const CASE_COMMUNICATION_EXCERPT = 600;
/** The newest this many. A case's messages are a handful; this is a guard, not a page size. */
export const CASE_COMMUNICATION_LIMIT = 50;

const COLUMNS =
  "id, channel, direction, counterpart_kind, counterpart_address, driver_id, vehicle_id, case_id, subject, body, author_kind, author_ref, occurred_at";

interface Row {
  id: string;
  channel: CommunicationChannel;
  direction: CommunicationDirection;
  counterpart_kind: CommunicationCounterpartKind;
  counterpart_address: string | null;
  driver_id: string | null;
  vehicle_id: string | null;
  case_id: string | null;
  subject: string | null;
  body: string;
  author_kind: CommunicationAuthorKind;
  author_ref: string | null;
  occurred_at: string;
}

const iso = (v: string) => new Date(Date.parse(v)).toISOString();
const excerptOf = (body: string) => (body.length > CASE_COMMUNICATION_EXCERPT ? `${body.slice(0, CASE_COMMUNICATION_EXCERPT - 1)}…` : body);

export async function readCaseCommunications(admin: SupabaseClient, orgId: string, scope: CaseCommunicationScope): Promise<CaseCommunication[]> {
  const sinceIso = iso(scope.since);
  const base = () => admin.from("communications").select(COLUMNS).eq("org_id", orgId);
  const reads = [base().eq("case_id", scope.caseId).order("occurred_at", { ascending: false }).limit(CASE_COMMUNICATION_LIMIT)];
  if (scope.driverIds.length > 0) {
    reads.push(base().in("driver_id", [...scope.driverIds]).gte("occurred_at", sinceIso).order("occurred_at", { ascending: false }).limit(CASE_COMMUNICATION_LIMIT));
  }
  if (scope.vehicleIds.length > 0) {
    reads.push(base().in("vehicle_id", [...scope.vehicleIds]).gte("occurred_at", sinceIso).order("occurred_at", { ascending: false }).limit(CASE_COMMUNICATION_LIMIT));
  }
  const byId = new Map<string, Row>();
  for (const { data, error } of await Promise.all(reads)) {
    if (error) throw new Error(`communications for case: ${error.message}`);
    for (const r of (data ?? []) as unknown as Row[]) byId.set(r.id, r);
  }
  const rows = [...byId.values()].sort((a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at)).slice(0, CASE_COMMUNICATION_LIMIT);
  if (rows.length === 0) return [];

  const { data: evData, error: evError } = await admin
    .from("communication_events")
    .select("communication_id, kind, occurred_at")
    .eq("org_id", orgId)
    .in("communication_id", rows.map((r) => r.id));
  if (evError) throw new Error(`communication_events for case: ${evError.message}`);
  const events = new Map<string, { kind: CommunicationEventKind; occurred_at: string }[]>();
  for (const e of (evData ?? []) as { communication_id: string; kind: CommunicationEventKind; occurred_at: string }[]) {
    events.set(e.communication_id, [...(events.get(e.communication_id) ?? []), e]);
  }

  return rows.map((r) => {
    const mine = events.get(r.id) ?? [];
    const status = communicationStatus(mine);
    const latest = mine.filter((e) => e.kind === status).reduce<string | null>((best, e) => (best === null || Date.parse(e.occurred_at) > Date.parse(best) ? e.occurred_at : best), null);
    return {
      id: r.id,
      channel: r.channel,
      direction: r.direction,
      counterpartKind: r.counterpart_kind,
      counterpartAddress: r.counterpart_address,
      driverId: r.driver_id,
      vehicleId: r.vehicle_id,
      tagged: r.case_id === scope.caseId,
      subject: r.subject,
      excerpt: excerptOf(r.body),
      authorKind: r.author_kind,
      authorRef: r.author_ref,
      occurredAt: iso(r.occurred_at),
      status,
      statusAt: latest ? iso(latest) : null,
    };
  });
}
