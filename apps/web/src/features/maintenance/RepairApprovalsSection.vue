<script setup lang="ts">
import { computed } from "vue";
import { AppButton, AppCard, QueryState, useQueryState } from "@silvicom/ui";
import { isRepairWorkOrderStuck, repairWorkOrderAskedAmount, repairWorkOrderGaps, usd2 as money, type RepairWorkOrderDto } from "@silvicom/shared";
import { formatDate } from "@/lib/format";
import { useRepairWorkOrdersQuery } from "@/features/maintenance/useRepairWorkOrders";
import { repairGapWords, repairPlaceLabel, repairRunWords, repairUnitLabel } from "@/features/maintenance/repairWorkOrderWords";
import RepairWorkOrderDrawer from "@/features/maintenance/RepairWorkOrderDrawer.vue";
import RepairRunDrawer from "@/features/maintenance/RepairRunDrawer.vue";

/**
 * Work orders drafted in 360 that wait on a person (REPAIR-WORKER-PLAN D-RW24, RW-W2), on top of the Open work
 * orders page — the owner's "first create the WO on 360, and after Maintenance approves, the WO will be open on
 * FleetPal". It is the same page, not a new one (owner ruling: no new pages): these are the repairs about to become
 * FleetPal's open list below. Three groups, each shown only when it holds something:
 *
 * - **Stuck — not in FleetPal** (D-RW66; MAIN's answer Q5 of 2026-12-10): an approved order whose worker run ended
 *   without carrying it (`isRepairWorkOrderStuck`: held, failed or cancelled). The row says why in words and opens the
 *   run's steps (`RepairRunDrawer`, `?rwr=`). A failure must be visible before any worker is switched on, and an
 *   approved order otherwise leaves this section and never reaches FleetPal's list below — it would vanish.
 * - **Needs details** (audit W#7; MAIN's answer Q6 of 2026-12-10): drafts a worker could not finish. A worker sends
 *   a whole order for approval itself (`submit: true`), so a draft here lacks something 0737 checks, and the row
 *   names what (`repairWorkOrderGaps`). Its drawer finishes it, cancels it or takes a note.
 * - **Waiting for approval**: the approver's decisions.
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
const runId = qs.param("rwr");
const orders = useRepairWorkOrdersQuery();

type Row = RepairWorkOrderDto & { unitLabel: string; place: string; repairs: string; figure: string; action: string };
const row = (o: RepairWorkOrderDto, figure: string, action: string): Row => ({
  ...o,
  unitLabel: repairUnitLabel(o),
  place: repairPlaceLabel(o),
  repairs:
    o.jobLines.length > 1 ? `${o.jobLines[0]!.description} and ${o.jobLines.length - 1} more` : (o.jobLines[0]?.description ?? "No repair named yet"),
  figure,
  action,
});
const list = computed(() => orders.data.value ?? []);
const groups = computed(() =>
  [
    {
      key: "stuck",
      title: "Stuck — not in FleetPal",
      blurb: "Approved, but the worker that opens them in FleetPal stopped. See what happened, then fix it or open it in FleetPal by hand.",
      rows: list.value.filter(isRepairWorkOrderStuck).map((o) => row(o, repairRunWords(o.fleetpalRun!), "See what happened")),
    },
    {
      key: "draft",
      title: "Needs details",
      blurb: "Drafted by a worker that could not fill in everything. Finish one and send it for approval, or cancel it.",
      rows: list.value.filter((o) => o.status === "draft").map((o) => row(o, `Needs ${repairGapWords(repairWorkOrderGaps(o))}`, "Finish")),
    },
    {
      key: "waiting",
      title: "Waiting for approval",
      blurb: "Repairs drafted in 360. Each one is opened in FleetPal only after it is approved.",
      rows: list.value.filter((o) => o.status === "awaiting_approval").map((o) => row(o, money(repairWorkOrderAskedAmount(o)), "Review")),
    },
  ].filter((g) => g.rows.length > 0),
);
// Only an order waiting on a person opens here: an approved one has nothing left to decide on this page.
const open = computed(() => groups.value.filter((g) => g.key !== "stuck").flatMap((g) => g.rows).find((o) => o.id === openId.value) ?? null);
const openRun = computed(() => groups.value.find((g) => g.key === "stuck")?.rows.find((o) => o.id === runId.value) ?? null);
</script>

<template>
  <div v-if="orders.isError.value || groups.length > 0" class="space-y-6">
    <QueryState
      v-if="orders.isError.value"
      compact
      :loading="false"
      :error="orders.error.value"
      error-text="Could not load the work orders waiting in 360."
      @retry="() => orders.refetch()"
    />
    <section v-for="g in groups" :key="g.key" :aria-labelledby="`repair-${g.key}-heading`" class="space-y-3">
      <div>
        <h2 :id="`repair-${g.key}-heading`" class="text-sm font-semibold text-ink">{{ g.title }}</h2>
        <p class="mt-1 text-sm text-ink-muted">{{ g.blurb }}</p>
      </div>
      <AppCard padding="none">
        <ul class="divide-y divide-edge-subtle text-sm">
          <li v-for="o in g.rows" :key="o.id">
            <AppButton variant="ghost" size="row" class="flex-col items-stretch rounded-none px-5 py-3 text-left sm:flex-row sm:items-center sm:gap-4" @click="g.key === 'stuck' ? (runId = o.id) : (openId = o.id)">
              <span class="w-28 shrink-0 font-medium text-ink">{{ o.unitLabel }}</span>
              <span class="min-w-0 flex-1">
                <span class="line-clamp-2 text-ink">{{ o.repairs }}</span>
                <span class="block text-ink-muted">{{ o.place }} · drafted {{ formatDate(o.createdAt) }}</span>
              </span>
              <span class="shrink-0 font-medium sm:max-w-64" :class="g.key === 'waiting' ? 'tabular-nums text-ink' : g.key === 'stuck' ? 'text-danger-700' : 'text-ink-secondary'">{{ o.figure }}</span>
              <span class="shrink-0 font-medium text-brand-700">{{ o.action }}</span>
            </AppButton>
          </li>
        </ul>
      </AppCard>
    </section>
    <RepairWorkOrderDrawer :order="open" @close="openId = ''" />
    <RepairRunDrawer :order="openRun" @close="runId = ''" />
  </div>
</template>
