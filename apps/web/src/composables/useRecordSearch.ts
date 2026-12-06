import { computed, type Ref } from "vue";
import { refDebounced } from "@vueuse/core";
import { useQuery } from "@tanstack/vue-query";
import {
  DRIVER_STATUS_LABELS,
  EMPLOYED_DRIVER_STATUSES,
  RECORD_SEARCH_FETCH,
  RECORD_SEARCH_LIMIT,
  isInServiceVehicleStatus,
  recordMatchRank,
  recordSearchPattern,
  recordSearchTerm,
  splitKindWord,
  type DriverStatus,
  type LoadSearchResponse,
} from "@silvicom/shared";
import { supabase } from "@/lib/supabase";
import { apiFetch } from "@/lib/api";
import { useOpens } from "@/composables/useOpens";
import { useSessionStore } from "@/stores/session";
import type { PaletteEntry } from "@/lib/commandPalette";
import { placesFor } from "@/lib/recordPlaces";
import {
  anyColumnIlike,
  detailOf,
  recordEntry,
  searchableKinds,
  type RecordHit,
  type RecordKind,
  type SearchableKind,
} from "@/lib/recordSearch";

/**
 * The palette's record reads (SIDEBAR-REDESIGN-PLAN.md D-SB8). Who may search which kind, and why, is
 * in `lib/recordSearch.ts`; this file only asks.
 *
 * Each read is the one its list page already makes — the same table, the same RLS, the same status
 * rule (Drivers lists the EMPLOYED, so an applicant is found in Recruitment, not here) — narrowed by
 * the term, then ranked so the name typed exactly comes first and five are kept (D-SB10). A kind that fails is reported by name and the others still answer, so one
 * slow table does not blank the palette.
 */

type Fetcher = (pattern: string, term: string) => Promise<RecordHit[]>;

const rows = <T>({ data, error }: { data: unknown; error: { message: string } | null }): T[] => {
  if (error) throw new Error(error.message);
  return (data ?? []) as T[];
};

const FETCHERS: Record<RecordKind, Fetcher> = {
  truck: async (pattern) => {
    type Row = { id: string; unit_number: string; year: number | null; make: string | null; model: string | null; status: string | null };
    const found = rows<Row>(
      await supabase
        .from("vehicles")
        .select("id, unit_number, year, make, model, status")
        .or(anyColumnIlike(["unit_number", "plate", "vin"], pattern))
        .order("unit_number", { ascending: true })
        .limit(RECORD_SEARCH_FETCH),
    );
    return found.map((v) => ({
      id: v.id,
      name: v.unit_number,
      detail: detailOf(v.year, v.make, v.model, isInServiceVehicleStatus(v.status) ? null : "Not in service"),
    }));
  },
  trailer: async (pattern) => {
    type Row = { id: string; unit_number: string; make: string | null; trailer_type: string | null };
    const found = rows<Row>(
      await supabase
        .from("trailers")
        .select("id, unit_number, make, trailer_type")
        .or(anyColumnIlike(["unit_number", "plate"], pattern))
        .order("unit_number", { ascending: true })
        .limit(RECORD_SEARCH_FETCH),
    );
    return found.map((t) => ({ id: t.id, name: t.unit_number, detail: detailOf(t.make, t.trailer_type) }));
  },
  driver: async (pattern) => {
    type Row = { id: string; full_name: string; employee_id: string | null; status: DriverStatus };
    const found = rows<Row>(
      await supabase
        .from("drivers")
        .select("id, full_name, employee_id, status")
        .in("status", [...EMPLOYED_DRIVER_STATUSES])
        .or(anyColumnIlike(["full_name", "employee_id"], pattern))
        .order("full_name", { ascending: true })
        .limit(RECORD_SEARCH_FETCH),
    );
    return found.map((d) => ({
      id: d.id,
      name: d.full_name,
      detail: detailOf(d.employee_id, d.status === "active" ? null : DRIVER_STATUS_LABELS[d.status]),
    }));
  },
  load: async (_pattern, term) => {
    const res = await apiFetch<LoadSearchResponse>(`/api/dispatch/loads/search?q=${encodeURIComponent(term)}`);
    if (!res.ok || !res.data) throw new Error(res.error?.message ?? "Could not search loads.");
    return res.data.loads.map((l) => ({ id: l.id, name: l.ref, detail: detailOf(l.customer_name, l.driver_name) }));
  },
};

/** One record found, ranked against the term (`recordMatchRank`: 0 is the name exactly). */
export interface FoundRecord {
  kind: RecordKind;
  hit: RecordHit;
  rank: number;
  entry: PaletteEntry;
}

export interface RecordSearchResult {
  /** Best first: exact names, then names that start with the term, then the rest; ties keep kind order. */
  found: FoundRecord[];
  entries: PaletteEntry[];
  /** Kinds whose read failed, by noun, so the palette can say which part of the answer is missing. */
  failed: string[];
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Ask every kind, then rank (D-SB10). A kind word typed beside the name ("848 truck") narrows the
 * search to that kind and is not searched for; each kind's rows are ranked exact-first and cut to
 * `RECORD_SEARCH_LIMIT` (the read fetched `RECORD_SEARCH_FETCH`, because the database's text order
 * would otherwise put 1848 ahead of 848 and could cut 848 off), and the kinds are then merged by rank.
 */
export async function runRecordSearch(typed: string, searchable: readonly SearchableKind[]): Promise<RecordSearchResult> {
  const split = splitKindWord(typed, searchable);
  const term = split.term;
  const kinds = split.kind ? searchable.filter((k) => k.kind === split.kind) : searchable;
  const pattern = recordSearchPattern(term);
  const settled = await Promise.allSettled(kinds.map((k) => FETCHERS[k.kind](pattern, term)));
  const found: FoundRecord[] = [];
  const failed: string[] = [];
  settled.forEach((s, i) => {
    const kind = kinds[i]!;
    if (s.status !== "fulfilled") {
      failed.push(`${kind.noun}s`);
      return;
    }
    const ranked = s.value
      .map((hit) => ({ hit, rank: recordMatchRank(hit.name, term) }))
      .sort((a, b) => a.rank - b.rank || byName.compare(a.hit.name, b.hit.name))
      .slice(0, RECORD_SEARCH_LIMIT);
    for (const r of ranked) found.push({ kind: kind.kind, hit: r.hit, rank: r.rank, entry: recordEntry(kind, r.hit) });
  });
  // A stable sort: equal ranks keep the kinds' order (trucks, trailers, drivers, loads).
  found.sort((a, b) => a.rank - b.rank);
  return { found, entries: found.map((f) => f.entry), failed };
}

/**
 * The rows the palette lists: each record, and under the ones the person evidently MEANT — the name typed
 * exactly, or the only record found — the pages it can be opened on (`recordPlaces.ts`). Every record
 * expanded would bury five trucks under fifty rows; none expanded is the "only Vehicles" report.
 */
export function withPlaces(found: readonly FoundRecord[], places: (f: FoundRecord) => PaletteEntry[]): PaletteEntry[] {
  return found.flatMap((f) => (f.rank === 0 || found.length === 1 ? [f.entry, ...places(f)] : [f.entry]));
}

/** Debounced record search for the palette's query, over the kinds `entries` and the guard allow. */
export function useRecordSearch(query: Ref<string>, entries: Ref<PaletteEntry[]>) {
  const opens = useOpens();
  const session = useSessionStore();
  const kinds = computed(() => searchableKinds(entries.value, opens));
  const debounced = refDebounced(query, 200);
  const term = computed(() => recordSearchTerm(debounced.value));
  const typedTerm = computed(() => recordSearchTerm(query.value));
  const kindKey = computed(() => kinds.value.map((k) => k.kind).join(","));

  const search = useQuery({
    queryKey: computed(() => ["record-search", kindKey.value, term.value] as const),
    enabled: computed(() => term.value !== null && kinds.value.length > 0),
    queryFn: () => runRecordSearch(term.value!, kinds.value),
    staleTime: 30_000,
    retry: false,
  });

  // An answer is shown only for what is typed NOW: a result list for "104" left under "1042" while the
  // new read runs would offer a row the new term does not match.
  const current = computed(() => (term.value !== null && term.value === typedTerm.value ? search.data.value : undefined));

  return {
    kinds,
    records: computed(() =>
      withPlaces(current.value?.found ?? [], (f) =>
        placesFor(f.kind, f.hit, { entries: entries.value, opens, role: session.role, sections: session.sections }),
      ),
    ),
    failed: computed(() => current.value?.failed ?? []),
    /** True from the keystroke until the answer for what is typed NOW has arrived. */
    searching: computed(
      () => kinds.value.length > 0 && typedTerm.value !== null && (typedTerm.value !== term.value || search.isFetching.value),
    ),
  };
}
