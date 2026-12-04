<script setup lang="ts">
import { computed, ref } from "vue";
import { DQ_KIND_LABELS, type DriverSentPaperDto } from "@silvicom/shared";
import { AppButton as BaseButton, DataTable, type DataTableColumn } from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import { formatDate, formatDateTime } from "@/lib/format";
import { useToastStore } from "@/stores/toast";
import PaperReviewDrawer from "./PaperReviewDrawer.vue";
import { fetchDriverPhotoUrl, useDriverSentPapers } from "./usePaperIntake";

/**
 * Sent by drivers (DRIVER-APP-ENTERPRISE-PLAN DOC2, Q-DA4 2026-12-04): the med card and CDL photos drivers sent from
 * the app, waiting in the same review queue as the scanned stacks below it and filed through the same drawer. A
 * photo is one page, so the row says when it came instead of which pages; while the reader is still on it the dates
 * read "Reading…" and fill in by themselves. Nothing is filed until somebody checks it against the photo — a filed
 * scan outranks the McLeod and Med-Stop dates in the driver's file, so a person stands between the phone and it.
 *
 * Shown only when something is waiting: an empty card on a page about scanners would be noise.
 */
const toast = useToastStore();
const sent = useDriverSentPapers();
const items = computed<DriverSentPaperDto[]>(() => sent.data.value?.items ?? []);

const kindLabel = (i: DriverSentPaperDto): string => (i.kind ? (DQ_KIND_LABELS[i.kind] ?? i.kind) : "Not identified");
const columns: DataTableColumn[] = [
  { key: "driver", label: "Driver", width: "xl", card: "title" },
  { key: "paper", label: "Paper", width: "xl", card: "sentence" },
  { key: "expires", label: "Expires", headerClass: "w-40", cellClass: "text-ink-secondary", card: "figure" },
  { key: "sent", label: "Sent", headerClass: "w-48", cellClass: "text-ink-secondary", card: "figure" },
  { key: "view", label: "Photo", headerClass: "w-24", card: "figure" },
  { key: "review", label: "", headerClass: "w-36", card: "status" },
];

const reviewing = ref<DriverSentPaperDto | null>(null);
const viewing = ref<{ title: string; url: string } | null>(null);
async function view(i: DriverSentPaperDto): Promise<void> {
  try {
    viewing.value = { title: `${i.driverName ?? "Driver"} — ${kindLabel(i)}`, url: await fetchDriverPhotoUrl(i.id) };
  } catch (e) {
    toast.error("Could not open that photo", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <section v-if="items.length" class="space-y-3" data-testid="sent-by-drivers">
    <h2 class="text-lg font-semibold text-ink">Sent by drivers</h2>
    <!-- ui-adoption: unpaged — a queue of papers waiting for one person, emptied as they are filed (Q-DA4: ~20 med cards due a month). -->
    <!-- ui-adoption: never-empty — the whole section is shown only while a photo waits. -->
    <DataTable :columns="columns" :rows="items" row-key="id">
        <template #cell-driver="{ row }">
          <span class="text-ink">{{ (row as DriverSentPaperDto).driverName ?? "A driver no longer on the roster" }}</span>
        </template>
        <template #cell-paper="{ row }">
          <span class="text-ink">{{ kindLabel(row as DriverSentPaperDto) }}</span>
          <span v-if="(row as DriverSentPaperDto).title" class="mt-0.5 block text-xs text-ink-muted">“{{ (row as DriverSentPaperDto).title }}”</span>
          <span v-else-if="(row as DriverSentPaperDto).unread" class="mt-0.5 block text-xs text-ink-muted">The reader could not read it</span>
        </template>
        <template #cell-expires="{ row }">
          <span v-if="(row as DriverSentPaperDto).reading" class="text-ink-tertiary">Reading…</span>
          <span v-else-if="(row as DriverSentPaperDto).expiresOn">{{ formatDate((row as DriverSentPaperDto).expiresOn) }}</span>
          <span v-else class="text-ink-tertiary">—</span>
        </template>
        <template #cell-sent="{ row }">{{ formatDateTime((row as DriverSentPaperDto).sentAt) }}</template>
        <template #cell-view="{ row }">
          <BaseButton variant="ghost" size="sm" class="px-0 font-medium text-link hover:text-link-hover" :aria-label="`View the photo ${(row as DriverSentPaperDto).driverName ?? ''} sent`" @click="view(row as DriverSentPaperDto)">View</BaseButton>
        </template>
        <template #cell-review="{ row }">
          <BaseButton size="sm" @click="reviewing = row as DriverSentPaperDto">Check and file</BaseButton>
        </template>
    </DataTable>

    <PaperReviewDrawer
      :open="reviewing !== null"
      :item="reviewing"
      :where="reviewing ? `Sent from the driver app ${formatDateTime(reviewing.sentAt)}` : ''"
      @close="reviewing = null"
      @view="reviewing && view(reviewing)"
    />
    <SlideOver :open="viewing !== null" size="xl" :title="viewing?.title ?? 'Photo'" @close="viewing = null">
      <img v-if="viewing" :src="viewing.url" alt="The photo the driver sent" class="max-h-[80vh] w-full rounded-control object-contain ring-1 ring-edge" />
    </SlideOver>
  </section>
</template>
