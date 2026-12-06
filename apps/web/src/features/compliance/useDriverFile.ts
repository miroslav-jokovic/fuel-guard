import { computed, ref, type Ref } from "vue";
import { buildDqFile, moduleEnabled } from "@silvicom/shared";
import { useModulesQuery } from "@/composables/useModules";
import { useDriverQuery } from "@/composables/useDrivers";
import {
  useCertificationsQuery,
  useDispatchHoldQuery,
  useDocumentsQuery,
  useQualificationRecordsQuery,
} from "@/composables/useCompliance";
import { useOrgToday } from "@/composables/useOrgTimezone";

/**
 * One driver's §391.51 file — its five reads and the engine's verdict (`buildDqFile`), in one place.
 *
 * Moved out of `QualificationSection` when the driver page grew a *Needs attention* card above its
 * tabs (DRIVER-PAGE-REDESIGN-PLAN D-DP5): the card and the File tab must read ONE file, or the card
 * could say "nothing needs attention" over a file that says "8 missing". vue-query shares the reads
 * by key, so two callers cost no second request.
 */
export function useDriverFile(driverId: Ref<string>) {
  const orgToday = useOrgToday();
  const driverQ = useDriverQuery(driverId);
  const subjectType = ref("driver");
  const certsQ = useCertificationsQuery(subjectType, driverId);
  const recordsQ = useQualificationRecordsQuery(driverId);
  const docsQ = useDocumentsQuery(subjectType, driverId);
  // A Med-Stop violation's day reaches only a testing-record reader (the api redacts it); for them the
  // return-to-duty item appears and stays missing until a record dated on or after it (§7A.15).
  const holdQ = useDispatchHoldQuery(driverId);
  const modules = useModulesQuery();

  const loading = computed(
    () =>
      driverQ.isLoading.value ||
      certsQ.isLoading.value ||
      recordsQ.isLoading.value ||
      docsQ.isLoading.value ||
      holdQ.isLoading.value ||
      modules.isLoading.value,
  );
  const retrying = computed(
    () =>
      driverQ.isFetching.value ||
      certsQ.isFetching.value ||
      recordsQ.isFetching.value ||
      docsQ.isFetching.value ||
      holdQ.isFetching.value ||
      modules.isFetching.value,
  );
  const errorMessage = computed<string | null>(() => {
    const failed = [driverQ, certsQ, recordsQ, docsQ, holdQ, modules].find((q) => q.isError.value);
    return failed ? "Could not load the qualification file." : null;
  });
  function retry(): void {
    void driverQ.refetch();
    void certsQ.refetch();
    void recordsQ.refetch();
    void docsQ.refetch();
    void holdQ.refetch();
    void modules.refetch();
  }

  // A computed, so it is the carrier's day once the zone loads rather than the fallback's at setup.
  const today = computed(() => orgToday());

  const file = computed(() =>
    buildDqFile({
      today: today.value,
      includeHazmat: moduleEnabled(modules.data.value ?? null, "hazmatguard"),
      // §391.51(b)(8) applies to non-CDL drivers only (D8) — same derivation the overview uses,
      // so the fleet queue and this page cannot disagree about the registry note.
      hasCdl: Boolean(driverQ.data.value?.cdl_number),
      // §40.25(j) (0237). Without this the file would never show the requirement, and the paperwork
      // that lifts a dispatch block would have nowhere to be filed from.
      returnToDutyRequired: driverQ.data.value?.return_to_duty_required === true,
      returnToDutyViolationOn: holdQ.data.value?.violationOn ?? null,
      certs: (certsQ.data.value ?? []).map((c) => ({
        kind: c.kind,
        qualifier: c.qualifier,
        trainingType: c.training_type,
        issuedAt: c.issued_at,
        expiresAt: c.expires_at,
        documentId: c.document_id,
      })),
      records: (recordsQ.data.value ?? []).map((r) => ({
        kind: r.kind,
        occurredOn: r.occurred_on,
        coversUntil: r.covers_until,
        documentId: r.document_id,
      })),
      documents: (docsQ.data.value ?? []).map((d) => ({ id: d.id, kind: d.kind })),
    }),
  );
  return { driverQ, certsQ, recordsQ, docsQ, holdQ, modules, loading, retrying, errorMessage, retry, today, file };
}
