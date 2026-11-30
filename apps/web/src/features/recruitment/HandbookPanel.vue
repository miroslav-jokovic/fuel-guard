<script setup lang="ts">
import { computed, ref } from "vue";
import { HANDBOOK_PLACEMENTS, formatDisplayDate, formatDisplayDateTime } from "@silvicom/shared";
import {
  AppButton as BaseButton,
  AppCombobox as ComboSelect,
  AppFormField as FormField,
  QueryState,
} from "@silvicom/ui";
import { useToastStore } from "@/stores/toast";
import SignatoryRegister from "@/features/recruitment/SignatoryRegister.vue";
import SignedPaperUpload from "@/features/recruitment/SignedPaperUpload.vue";
import {
  useCountersignHandbook,
  useExtendHandbookLink,
  useHandbookStatus,
  useRepresentatives,
} from "@/features/recruitment/useHandbook";

/**
 * The driver handbook, worked from the step's drawer (HANDBOOK-SIGNING-PLAN.md HB4; D-HB1..D-HB5).
 *
 * ── THE MOVES, IN THE ORDER THE DATABASE HOLDS ────────────────────────────────────────────────
 * The envelope the office sent for signing opens the handbook too (D-AW16, C3s4b): the driver files the
 * application and goes straight on to the handbook's five places on the same link, with the signature
 * they adopted for the application; then the office COUNTERSIGNS for the carrier with a Representative,
 * which files the signed handbook. There is no separate opening press any more — "Open handbook signing"
 * was retired with C3s4b — so the panel shows where the driver is, keeps their link alive, and offers the
 * countersignature once they are done.
 *
 * ⚠ Q-HB1 (D-HB7): the same press countersigns the APPLICATION's four carrier lines (pages 18, 19 and
 * 22) with the same Representative, before the handbook is filed. The hint and the toast say so, because
 * an office that did not know would go looking for a second button that does not exist.
 *
 * ── THE REPRESENTATIVES (D-HB3) ───────────────────────────────────────────────────────────────
 * Added with their signature and removed, as the maintenance inspectors are. One who has countersigned
 * a handbook cannot be removed — the server says so, and that sentence is what the toast shows. The
 * list and its form are `SignatoryRegister`, the same one Settings → Recruiting shows (Q-AW42), so a
 * Representative can be added before any driver reaches this step and still be added here.
 *
 * ── ON PAPER INSTEAD (ADD-AND-SEND-PLAN.md AS-5, D-AS3) ───────────────────────────────────────
 * An applicant who did the application on paper never reaches the link's handbook (it opens after an
 * application filed there), so the office uploads the handbook they signed in ink. `done` without `filedAt`
 * is that paper — the step's own fold says done, and the link's filing stamp says nothing was signed there.
 */
const props = defineProps<{ driverId: string; done: boolean }>();

const toast = useToastStore();
const driverId = computed(() => props.driverId);
const statusQ = useHandbookStatus(driverId);
const repsQ = useRepresentatives();
const extend = useExtendHandbookLink(driverId);
const countersign = useCountersignHandbook(driverId);

const status = computed(() => statusQ.data.value ?? null);
const reps = computed(() => repsQ.data.value ?? []);
const repOptions = computed(() => reps.value.map((r) => ({ value: r.id, label: `${r.full_name} — ${r.title}` })));
const driverPlaces = HANDBOOK_PLACEMENTS.filter((p) => p.party === "driver");
const signedCount = computed(() => status.value?.driverSigned.length ?? 0);
const linkExpired = computed(() => Boolean(status.value && Date.parse(status.value.linkExpiresAt) <= Date.now()));

const representativeId = ref("");
function forgetRepresentative(id: string): void {
  if (representativeId.value === id) representativeId.value = "";
}

// ── the two acts ───────────────────────────────────────────────────────────────────────────────
/**
 * APPLICATION-FLOW-V2-PLAN.md A-2: every press keeps the driver's link alive for another of the
 * carrier's link lifetimes (Q-AW41) — the toast says the date the server set, never a number restated
 * here. Nothing else extends a filed invitation's link, and 0374 refuses every handbook mark on a lapsed
 * one — the countersignature included (`extendHandbookLink` has why it outlived the opening).
 */
async function extendLink(): Promise<void> {
  try {
    const { expiresAt } = await extend.mutateAsync(undefined);
    toast.success("Link extended", `The driver's link is open until ${formatDisplayDateTime(expiresAt)}.`);
  } catch (e) {
    toast.error("Could not extend the driver's link", e instanceof Error ? e.message : undefined);
  }
}

async function countersignAndFile(): Promise<void> {
  try {
    await countersign.mutateAsync({ representative_id: representativeId.value });
    toast.success("Handbook filed", "The signed handbook and the countersigned application are in the driver's file.");
  } catch (e) {
    toast.error("Could not file the handbook", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <div class="space-y-6">
    <!-- D-US5: a failed read used to draw nothing at all here — no status, no reason. -->
    <QueryState
      :loading="statusQ.isLoading.value"
      :error="statusQ.isError.value ? statusQ.error.value : null"
      :retrying="statusQ.isFetching.value"
      loading-text="Loading the handbook…"
      error-text="Could not load where the handbook stands."
      compact
      @retry="statusQ.refetch()"
    >
      <template v-if="status">
        <p v-if="!status.filedAt && done" class="text-sm text-ink" data-testid="handbook-on-paper">
          A handbook signed on paper is in the driver's file.
        </p>

        <p v-else-if="status.filedAt" class="text-sm text-ink">
          Signed and filed on {{ formatDisplayDate(status.filedAt, "") }}. The signed handbook and the countersigned
          application are in the driver's file.
        </p>

        <p v-else-if="!status.canOpen" class="text-sm text-ink-secondary">
          The handbook is signed after the application. It opens here once the application is signed and filed.
        </p>

        <div v-else class="space-y-3">
          <p class="text-sm font-medium text-ink">
            {{ status.driverComplete ? "The driver has signed every place" : `The driver has signed ${signedCount} of ${driverPlaces.length}` }}
          </p>
          <ul class="divide-y divide-edge border-y border-edge">
            <li v-for="place in driverPlaces" :key="place.id" class="flex items-start justify-between gap-3 py-2 text-xs">
              <span class="text-ink">{{ place.what }}</span>
              <span :class="status.driverSigned.includes(place.id) ? 'text-ink' : 'text-ink-muted'">
                {{ status.driverSigned.includes(place.id) ? "Signed" : "Not yet" }}
              </span>
            </li>
          </ul>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <p class="text-xs" :class="linkExpired ? 'text-danger-700' : 'text-ink-secondary'">
              {{ linkExpired
                ? `The driver's link expired on ${formatDisplayDateTime(status.linkExpiresAt)}. Extend it before they sign or you countersign.`
                : `The driver's link is open until ${formatDisplayDateTime(status.linkExpiresAt)}.` }}
            </p>
            <BaseButton variant="secondary" size="sm" :disabled="extend.isPending.value" @click="extendLink">
              {{ extend.isPending.value ? "Extending…" : "Extend the driver's link" }}
            </BaseButton>
          </div>
        </div>
      </template>
    </QueryState>

    <!-- The countersignature: only once the driver is done, and never after filing. -->
    <div v-if="status?.driverComplete && !status.filedAt" class="space-y-4">
      <h3 class="text-sm font-semibold text-ink">Countersign for the carrier</h3>
      <FormField v-if="reps.length > 0" v-slot="{ id }" label="Representative" hint="Their signature prints on the handbook's Agreed line and on the application's four carrier lines (pages 18, 19 and 22).">
        <ComboSelect :id="id" v-model="representativeId" :options="repOptions" />
      </FormField>
      <BaseButton
        v-if="reps.length > 0"
        variant="primary"
        size="sm"
        :disabled="!representativeId || countersign.isPending.value"
        @click="countersignAndFile"
      >
        {{ countersign.isPending.value ? "Filing…" : "Countersign and file" }}
      </BaseButton>
    </div>

    <!-- AS-5 (D-AS3): or they signed the handbook on paper — while the step is open and they have signed nothing on the link. -->
    <div v-if="!done && !status?.filedAt && signedCount === 0" class="space-y-3 border-t border-edge pt-4" data-testid="handbook-paper">
      <div>
        <h3 class="text-sm font-semibold text-ink">Signed on paper</h3>
        <p class="mt-1 text-xs text-ink-secondary">
          Did they sign a printed handbook? Upload the scan. It marks this step done and goes in the driver's file.
        </p>
      </div>
      <SignedPaperUpload
        paper="handbook"
        :driver-id="driverId"
        drop-label="Drag & drop the signed handbook"
        button-label="Upload paper handbook"
        done-toast="Paper handbook recorded"
      />
    </div>

    <!-- The Representatives, managed here like the maintenance inspectors (D-HB3). -->
    <div class="space-y-3">
      <h3 class="text-sm font-semibold text-ink">Representatives</h3>
      <SignatoryRegister
        kind="representative"
        @added="representativeId = $event.id"
        @removed="forgetRepresentative"
      />
    </div>
  </div>
</template>
