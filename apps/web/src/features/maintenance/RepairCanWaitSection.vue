<script setup lang="ts">
import { computed } from "vue";
import { AppButton, AppCard, QueryState, useQueryState } from "@silvicom/ui";
import { formatDate } from "@/lib/format";
import { useRepairCanWaitQuery } from "@/features/maintenance/useRepairWorkOrders";
import { repairIssuePriorityWords, repairUnitLabel } from "@/features/maintenance/repairWorkOrderWords";
import RepairIssueDrawer from "@/features/maintenance/RepairIssueDrawer.vue";

/**
 * "Can wait — FleetPal issue" on Open work orders (REPAIR-WORKER-PLAN D-RW56). When the road worker finds a breakdown
 * that can wait for the shop, it proposes a FleetPal issue — the words FleetPal will get, exactly — and nothing goes
 * to FleetPal until a person approves it (D-RW55). Approvers keep one list (D-RW24), so it sits here, under the work
 * orders waiting in 360, not on a page of its own (owner ruling: no new pages).
 *
 * The same rules as the section above (`RepairApprovalsSection`): shown only when something waits, a failed read
 * said in one line, rows that read the same on a phone, and the drawer in the URL (`?rwi=`) so one issue can be sent
 * to whoever approves.
 */
const qs = useQueryState();
const openId = qs.param("rwi");
const issues = useRepairCanWaitQuery();
const rows = computed(() => (issues.data.value ?? []).map((i) => ({ ...i, unitLabel: repairUnitLabel(i) })));
const open = computed(() => rows.value.find((i) => i.breakdownId === openId.value) ?? null);
</script>

<template>
  <div v-if="issues.isError.value || rows.length > 0" class="space-y-3">
    <QueryState
      v-if="issues.isError.value"
      compact
      :loading="false"
      :error="issues.error.value"
      error-text="Could not load the FleetPal issues waiting for approval."
      @retry="() => issues.refetch()"
    />
    <section v-if="rows.length > 0" aria-labelledby="repair-can-wait-heading" class="space-y-3">
      <div>
        <h2 id="repair-can-wait-heading" class="text-sm font-semibold text-ink">Can wait — FleetPal issue</h2>
        <p class="mt-1 text-sm text-ink-muted">Breakdowns the road worker found can wait for the shop. Each one is logged in FleetPal as an issue only after it is approved.</p>
      </div>
      <AppCard padding="none">
        <ul class="divide-y divide-edge-subtle text-sm">
          <li v-for="i in rows" :key="i.breakdownId">
            <AppButton variant="ghost" size="row" class="flex-col items-stretch rounded-none px-5 py-3 text-left sm:flex-row sm:items-center sm:gap-4" @click="openId = i.breakdownId">
              <span class="w-28 shrink-0 font-medium text-ink">{{ i.unitLabel }}</span>
              <span class="min-w-0 flex-1">
                <span class="line-clamp-2 text-ink">{{ i.name }}</span>
                <span class="block text-ink-muted">Proposed {{ formatDate(i.proposedAt) }}</span>
              </span>
              <span class="shrink-0 font-medium text-ink-secondary">{{ repairIssuePriorityWords(i.priority) }}</span>
              <span class="shrink-0 font-medium text-brand-700">Review</span>
            </AppButton>
          </li>
        </ul>
      </AppCard>
    </section>
    <RepairIssueDrawer :issue="open" @close="openId = ''" />
  </div>
</template>
