import { computed, type ComputedRef } from "vue";
import { useDriversQuery } from "./useDrivers";
import { useTrailersQuery } from "./useTrailers";
import { useVehiclesQuery } from "./useVehicles";

/**
 * The menus of a filter that narrows a list to roster records BY ID — trucks, trailers, drivers — the
 * shape every exact filter ⌘K's places open with (SIDEBAR-REDESIGN-PLAN D-SB10, Q-SB5): the name the
 * office uses on the menu, the record's id in the URL. One definition, so the pages that gained such a
 * filter sort and label it one way; the fuel pages built the truck menu by hand before this existed.
 */
export interface RosterOption {
  value: string;
  label: string;
}

const byLabel = (a: RosterOption, b: RosterOption) => a.label.localeCompare(b.label, undefined, { numeric: true });

/** Every truck by unit number, numerically: 98 before 848. */
export function useTruckOptions(): ComputedRef<RosterOption[]> {
  const { data } = useVehiclesQuery();
  return computed(() => (data.value ?? []).map((v) => ({ value: v.id, label: v.unit_number })).sort(byLabel));
}

/**
 * Trucks, then trailers, on one menu — for a list whose rows are either (a roadside inspection's units).
 * A trailer is labelled so: a fleet may number a trailer and a truck alike.
 */
export function useUnitOptions(): ComputedRef<RosterOption[]> {
  const trucks = useTruckOptions();
  const { data: trailers } = useTrailersQuery();
  return computed(() => [
    ...trucks.value,
    ...(trailers.value ?? []).map((t) => ({ value: t.id, label: `Trailer ${t.unit_number}` })).sort(byLabel),
  ]);
}

/**
 * The employed drivers by name. Archived ones stay on the menu, as they stay on the read (`useDriversQuery`
 * says why): a list of past tests or scores still names them.
 */
export function useDriverOptions(): ComputedRef<RosterOption[]> {
  const { data } = useDriversQuery();
  return computed(() => (data.value ?? []).map((d) => ({ value: d.id, label: d.full_name })).sort(byLabel));
}
