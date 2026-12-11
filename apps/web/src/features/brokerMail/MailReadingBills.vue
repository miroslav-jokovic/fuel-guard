<script setup lang="ts">
import { BILL_NOT_READ_LABELS, formatDisplayDateTime, type MailReadingBills } from "@silvicom/shared";
import { AppCallout, DataTable, type DataTableColumn } from "@silvicom/ui";

/**
 * Settings › Mail reading's repair-bill lines (lane M step (4); 0771, MAIN's Q1/Q2 rulings 2026-12-09). The waiting
 * count says the bills worker is behind or off; the list is every bill that will NOT be read unless a person opens it
 * in Outlook — given up by the mover after ten failures, or skipped by the gateway after three timed-out stores. It
 * lives here, beside the mailbox it came from, and not on Follow-ups: there is no unit or bill to act on yet. Each
 * line stays until the 30-day retention purge.
 */
const props = defineProps<{ bills: MailReadingBills }>();

// `card:` marks (SMALL-SCREENS-PLAN D-SM2): the file is the card's title, the reason its sentence.
const columns: DataTableColumn[] = [
  { key: "fileName", label: "File", card: "title" },
  { key: "mailbox", label: "Mailbox", card: "meta" },
  { key: "receivedAt", label: "Received", card: "meta" },
  { key: "reason", label: "Why it was not read", card: "sentence" },
];
type Row = MailReadingBills["notRead"][number];
const rowOf = (r: unknown) => r as Row;
</script>

<template>
  <section v-if="props.bills.waiting > 0 || props.bills.notRead.length > 0" aria-labelledby="mr-bills" class="space-y-3" data-test="mr-bills">
    <div>
      <h2 id="mr-bills" class="text-lg font-semibold text-ink">Repair bills</h2>
      <p class="text-sm text-ink-muted" data-test="mr-bills-waiting">
        {{ props.bills.waiting === 1 ? "1 bill is" : `${props.bills.waiting} bills are` }} waiting to be read.
      </p>
    </div>
    <template v-if="props.bills.notRead.length">
      <AppCallout tone="warning" data-test="mr-bills-not-read">
        {{ props.bills.notRead.length === 1 ? "1 bill" : `${props.bills.notRead.length} bills` }} could not be read. Open each in Outlook and enter it by hand.
      </AppCallout>
      <!-- ui-adoption: unpaged — at most 50 (the API's cap), each kept 30 days. -->
      <DataTable :columns="columns" :rows="props.bills.notRead" :row-key="(r) => `${rowOf(r).mailbox}|${rowOf(r).receivedAt}|${rowOf(r).fileName}`" empty-text="">
        <template #cell-fileName="{ row }"><span class="font-medium text-ink">{{ rowOf(row).fileName ?? "A file with no name" }}</span></template>
        <template #cell-mailbox="{ row }"><span class="text-ink-secondary">{{ rowOf(row).mailbox }}</span></template>
        <template #cell-receivedAt="{ row }"><span class="text-ink-secondary">{{ formatDisplayDateTime(rowOf(row).receivedAt) }}</span></template>
        <template #cell-reason="{ row }"><span class="text-ink-secondary">{{ BILL_NOT_READ_LABELS[rowOf(row).reason] }}</span></template>
      </DataTable>
    </template>
  </section>
</template>
