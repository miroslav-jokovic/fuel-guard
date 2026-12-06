import { computed, type Ref } from "vue";
import type { DataTableColumn } from "@silvicom/ui";
import {
  DRIVER_CONSENT_FILTER_LABELS,
  DRIVER_CONSENT_FILTERS,
  type Driver,
  type DriverConsentFilter,
  type DriverConsentProgress,
  type DriverConsentRosterRow,
  type DriverOverviewRow,
} from "@silvicom/shared";
import { useConsentAccess } from "@/composables/useConsentAccess";
import { useDriverConsentRoster } from "@/composables/useDriverContactConsent";
import { consentFilterCounts, type RosterRowFilters } from "./rosterRows";

/**
 * Consent on the Drivers list (ORC-CN4; owner 2026-12-06): the Consent column, its sort, and the Consent filter that
 * turns the list into the follow-up list Dispatch and Safety call from. Out of `DriversPage.vue`, which stood at 497
 * of its 500 lines — the home-time pattern (`useRosterHomeTime`).
 *
 * Read only for a reader in a consent section (`useConsentAccess`); for anybody else `visible` is false: no column,
 * no filter, nothing asked of the API.
 */
export function useRosterConsent(consent: Ref<string>) {
  const access = useConsentAccess();
  const visible = access.canView;
  const q = useDriverConsentRoster(visible);
  const byDriver = computed<ReadonlyMap<string, DriverConsentRosterRow>>(() => new Map((q.data.value?.drivers ?? []).map((r) => [r.driverId, r])));
  const progress = computed<ReadonlyMap<string, DriverConsentProgress>>(() => new Map([...byDriver.value].map(([id, r]) => [id, r.progress])));

  /** "Not finished (12)" — counted by the list's own predicate with every other control as set (D-DQ18). */
  function options(drivers: Ref<readonly Driver[]>, overview: Ref<ReadonlyMap<string, DriverOverviewRow>>, filters: Ref<RosterRowFilters>) {
    return computed(() => {
      const counts = q.data.value ? consentFilterCounts(drivers.value, overview.value, filters.value) : null;
      return [
        { value: "", label: "Any" },
        ...DRIVER_CONSENT_FILTERS.map((k) => ({ value: k, label: counts ? `${DRIVER_CONSENT_FILTER_LABELS[k]} (${counts[k]})` : DRIVER_CONSENT_FILTER_LABELS[k] })),
      ];
    });
  }

  /** The filter as the predicate reads it: none for a reader who cannot see consent. */
  const filter = computed(() => (visible.value && (DRIVER_CONSENT_FILTERS as readonly string[]).includes(consent.value) ? consent.value : ""));
  const chips = computed(() => (filter.value ? [{ key: "consent", label: "Consent", value: DRIVER_CONSENT_FILTER_LABELS[filter.value as DriverConsentFilter] }] : []));
  /** The Consent column only for a reader who may read it, as the Notes column (D-UN14). */
  const columns = (cols: DataTableColumn[]): DataTableColumn[] => (visible.value ? cols : cols.filter((c) => c.key !== "consent"));

  return { visible, canManage: access.canManage, byDriver, progress, filter, chips, options, columns };
}
