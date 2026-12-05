/**
 * Reads of `samsara_warnings` for the warning desk (WARNING-DESK-PLAN D-WD6). The table is this
 * collector's (D-ARC3); the desk — the `followups` harness, through `orchestration/warningDesk.ts` and
 * its own routes — reads it only through these functions. Every query is org-scoped: the API reads with
 * the service role, which bypasses RLS.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { TIRE_PRESSURE_TRIGGER, warningSubjectId, type DeskWarning, type WarningSubject } from "@silvicom/shared";
import { readFeedCursor } from "../lib/feedCursor.js";

/** The collector's watermark for the ATIS lamps (`syncWarnings.ts` feed `warnings:atis`). */
export const ATIS_WATERMARK = "warnings:atis";

export interface StoredWarning extends DeskWarning {
  id: string;
  source: string;
  /** Samsara's own identity for the warning: the safety event id, the defect id, the incident URL… */
  sourceKey: string;
  subjectId: string | null;
  samsaraUrl: string | null;
  detail: Record<string, unknown>;
  updatedAt: string;
}

const COLUMNS =
  "id, source, source_key, kind, subject_kind, vehicle_samsara_id, trailer_samsara_id, driver_samsara_id, unit_name, driver_name, label, happened_at, ended_at, still_active, samsara_url, detail, updated_at";
const PAGE = 1000;

function toWarning(r: Record<string, unknown>): StoredWarning {
  const w = {
    id: String(r.id),
    source: String(r.source),
    sourceKey: String(r.source_key),
    kind: String(r.kind),
    subjectKind: r.subject_kind as WarningSubject,
    vehicleSamsaraId: (r.vehicle_samsara_id as string | null) ?? null,
    trailerSamsaraId: (r.trailer_samsara_id as string | null) ?? null,
    driverSamsaraId: (r.driver_samsara_id as string | null) ?? null,
    unitName: (r.unit_name as string | null) ?? null,
    driverName: (r.driver_name as string | null) ?? null,
    label: String(r.label),
    happenedAt: new Date(Date.parse(String(r.happened_at))).toISOString(),
    endedAt: r.ended_at ? new Date(Date.parse(String(r.ended_at))).toISOString() : null,
    stillActive: r.still_active === true,
    samsaraUrl: (r.samsara_url as string | null) ?? null,
    detail: (r.detail as Record<string, unknown> | null) ?? {},
    updatedAt: String(r.updated_at),
  };
  return { ...w, subjectId: warningSubjectId(w) };
}

// Supabase's query builder type is deep; the paging helper takes the built query as a thunk.
type RangeQuery = { range: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }> };

async function allPages(build: () => RangeQuery, what: string): Promise<StoredWarning[]> {
  const out: StoredWarning[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw new Error(`samsara_warnings ${what}: ${error.message}`);
    const rows = (data ?? []) as Record<string, unknown>[];
    out.push(...rows.map(toWarning));
    if (rows.length < PAGE) return out;
  }
}

/** Warnings written or refreshed since `sinceIso` — what a tick has to re-evaluate. */
export function listWarningsUpdatedSince(admin: SupabaseClient, orgId: string, sinceIso: string): Promise<StoredWarning[]> {
  return allPages(
    () => admin.from("samsara_warnings").select(COLUMNS).eq("org_id", orgId).gte("updated_at", sinceIso).order("id") as unknown as RangeQuery,
    "updated",
  );
}

/** Every warning still active for the given kinds — open defects and lamps that are on, however old. */
export function listActiveWarnings(admin: SupabaseClient, orgId: string, kinds: readonly string[]): Promise<StoredWarning[]> {
  if (kinds.length === 0) return Promise.resolve([]);
  return allPages(
    () =>
      admin.from("samsara_warnings").select(COLUMNS).eq("org_id", orgId).eq("still_active", true).in("kind", [...kinds]).order("id") as unknown as RangeQuery,
    "active",
  );
}

export interface SubjectWarningQuery {
  kind: string;
  subjectKind: WarningSubject;
  subjectIds: readonly string[];
  /** Warnings that happened since this time, plus any still active whenever they began. */
  sinceIso: string;
}

const SUBJECT_COLUMN: Record<WarningSubject, string> = {
  truck: "vehicle_samsara_id",
  trailer: "trailer_samsara_id",
  driver: "driver_samsara_id",
};

/** One kind's warnings for a set of trucks, trailers or drivers. */
export async function listSubjectWarnings(admin: SupabaseClient, orgId: string, q: SubjectWarningQuery): Promise<StoredWarning[]> {
  if (q.subjectIds.length === 0) return [];
  const out: StoredWarning[] = [];
  for (let i = 0; i < q.subjectIds.length; i += 200) {
    const ids = q.subjectIds.slice(i, i + 200);
    out.push(
      ...(await allPages(
        () =>
          admin
            .from("samsara_warnings")
            .select(COLUMNS)
            .eq("org_id", orgId)
            .eq("kind", q.kind)
            .eq("subject_kind", q.subjectKind)
            .in(SUBJECT_COLUMN[q.subjectKind], [...ids])
            .or(`happened_at.gte.${q.sinceIso},still_active.eq.true`)
            .order("id") as unknown as RangeQuery,
        "subject",
      )),
    );
  }
  return out;
}

/**
 * Every tire warning that was live at any moment of `[fromIso, toIso)` — the daily briefing's tire list.
 * Two kinds, both already collected: the trailer's ATIS lamp episodes (`atis`) and the truck's own TPMS
 * alert incidents, found by Samsara's trigger type in `detail.triggerIds` (`TIRE_PRESSURE_TRIGGER`), never
 * by the configuration's name. "Live in the window" is: began inside it, ended inside it, or still on —
 * a lamp that came on the day before and is still on is yesterday's problem too.
 */
export async function listTireWarnings(admin: SupabaseClient, orgId: string, fromIso: string, toIso: string): Promise<StoredWarning[]> {
  const live = `happened_at.gte.${fromIso},ended_at.gte.${fromIso},still_active.eq.true`;
  const [lamps, alerts] = await Promise.all([
    allPages(
      () =>
        admin.from("samsara_warnings").select(COLUMNS).eq("org_id", orgId).eq("source", "atis").lt("happened_at", toIso).or(live).order("id") as unknown as RangeQuery,
      "tires (atis)",
    ),
    allPages(
      () =>
        admin
          .from("samsara_warnings")
          .select(COLUMNS)
          .eq("org_id", orgId)
          .eq("source", "alert")
          .contains("detail", { triggerIds: [TIRE_PRESSURE_TRIGGER] })
          .lt("happened_at", toIso)
          .or(live)
          .order("id") as unknown as RangeQuery,
      "tires (alert)",
    ),
  ]);
  return [...lamps, ...alerts];
}

/**
 * The trailer tire lamps for the `trailer_tires` playbook (OPERATIONS-ORCHESTRATOR-PLAN ORC-P3): every ATIS lamp
 * episode still on, and those that went off since `sinceIso` (a run whose lamp went off reads it to resolve), with
 * `checkedAt` — when the collector last read the lamps successfully (its `warnings:atis` watermark, written only
 * after a lamp read Samsara answered). A lamp row is only as current as the last read that could have ended it,
 * so `checkedAt` is the time the playbook dates the fact by (D-ORC6). Null = never read.
 */
export async function readAtisLampEpisodes(admin: SupabaseClient, orgId: string, sinceIso: string): Promise<{ checkedAt: string | null; episodes: StoredWarning[] }> {
  const [checkedAt, episodes] = await Promise.all([
    readFeedCursor(admin, orgId, ATIS_WATERMARK),
    allPages(
      () =>
        admin
          .from("samsara_warnings")
          .select(COLUMNS)
          .eq("org_id", orgId)
          .eq("source", "atis")
          .or(`still_active.eq.true,ended_at.gte.${sinceIso}`)
          .order("id") as unknown as RangeQuery,
      "atis",
    ),
  ]);
  const t = checkedAt ? Date.parse(checkedAt) : NaN;
  return { checkedAt: Number.isFinite(t) ? new Date(t).toISOString() : null, episodes };
}
