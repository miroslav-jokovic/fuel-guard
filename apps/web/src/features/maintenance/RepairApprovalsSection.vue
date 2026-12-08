<script setup lang="ts">
import { computed } from "vue";
import { AppButton, AppCard, QueryState, useQueryState } from "@silvicom/ui";
import { repairWorkOrderAskedAmount, usd2 as money, type RepairWorkOrderDto } from "@silvicom/shared";
import { formatDate } from "@/lib/format";
import { useRepairWorkOrdersQuery } from "@/features/maintenance/useRepairWorkOrders";
import { repairPlaceLabel, repairUnitLabel } from "@/features/maintenance/repairWorkOrderWords";
import RepairWorkOrderDrawer from "@/features/maintenance/RepairWorkOrderDrawer.vue";

/**
 * Work orders drafted in 360 and waiting for a person to approve them (REPAIR-WORKER-PLAN D-RW24, RW-W2), on top
 * of the Open work orders page — the owner's "first create the WO on 360, and after Maintenance approves, the WO
 * will be open on FleetPal". It is the same page, not a new one (owner ruling: no new pages): these are the
 * repairs about to become FleetPal's open list below.
 *
 * ── NOTHING WAITING, NOTHING SHOWN ───────────────────────────────────────────────────────────────────
 * The workers that draft these ship switched off, so on most days at most carriers there are none, and the
 * page reads exactly as it did. A failed read is said in one line rather than hidden: an approver who cannot
 * see the queue must know it is the read that failed, not the queue that is empty.
 *
 * ── A QUEUE OF DECISIONS, NOT A SECOND TABLE ──────────────────────────────────────────────────────────
 * One table per tab (DESIGN-SYSTEM-CONTRACT §9, rule 9): FleetPal's open list below is this tab's table. What
 * waits here is a handful of decisions, each read whole — unit, repairs, where, the amount — so it is a list of
 * rows in one card that reads the same on a phone, never paged because nothing waits long enough to pile up.
 *
 * The drawer is in the URL (`?rwo=`), so a link to one waiting order can be sent to whoever approves.
 */
const qs = useQueryState();
const openId = qs.param("rwo");
const orders = useRepairWorkOrdersQuery();

type Row = RepairWorkOrderDto & { unitLabel: string; place: string; asked: number | null; repairs: string };
const waiting = computed<Row[]>(() =>
  (orders.data.value ?? [])
    .filter((o) => o.status === "awaiting_approval")
    .map((o) => ({
      ...o,
      unitLabel: repairUnitLabel(o),
      place: repairPlaceLabel(o),
      asked: repairWorkOrderAskedAmount(o),
      repairs: o.jobLines.length > 1 ? `${o.jobLines[0]!.description} and ${o.jobLines.length - 1} more` : (o.jobLines[0]?.description ?? ""),
    })),
);
// Only a waiting order opens here: an approved one has nothing left to decide on this page.
const open = computed(() => waiting.value.find((o) => o.id === openId.value) ?? null);

</script>

<template>
  <section v-if="orders.isError.value || waiting.length > 0" aria-labelledby="repair-approvals-heading" class="space-y-3">
    <div>
      <h2 id="repair-approvals-heading" class="text-sm font-semibold text-ink">Waiting for approval</h2>
      <p class="mt-1 text-sm text-ink-muted">Repairs drafted in 360. Each one is opened in FleetPal only after it is approved.</p>
    </div>
    <AppCard padding="none">
      <QueryState
        compact
        :loading="false"
        :error="orders.error.value"
        error-text="Could not load the work orders waiting for approval."
        @retry="() => orders.refetch()"
      >
        <ul class="divide-y divide-edge-subtle text-sm">
          <li v-for="o in waiting" :key="o.id">
            <AppButton variant="ghost" size="row" class="flex-col items-stretch rounded-none px-5 py-3 text-left sm:flex-row sm:items-center sm:gap-4" @click="openId = o.id">
              <span class="w-28 shrink-0 font-medium text-ink">{{ o.unitLabel }}</span>
              <span class="min-w-0 flex-1">
                <span class="line-clamp-2 text-ink">{{ o.repairs }}</span>
                <span class="block text-ink-muted">{{ o.place }} · drafted {{ formatDate(o.createdAt) }}</span>
              </span>
              <span class="shrink-0 font-medium tabular-nums text-ink">{{ money(o.asked) }}</span>
              <span class="shrink-0 font-medium text-brand-700">Review</span>
            </AppButton>
          </li>
        </ul>
      </QueryState>
    </AppCard>
    <RepairWorkOrderDrawer :order="open" @close="openId = ''" />
  </section>
</template>
