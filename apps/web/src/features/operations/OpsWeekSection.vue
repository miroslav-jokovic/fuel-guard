<script setup lang="ts">
import { computed } from "vue";
import { AppCard as BaseCard, FactList, type Fact } from "@silvicom/ui";
import { formatDisplayDate, type OpsPlaybookSettingsView } from "@silvicom/shared";
import SettingsSection from "@/components/ui/SettingsSection.vue";
import { aiBudgetShared, aiTodayOwn, usd } from "./opsWords";

/**
 * A worker's last seven carrier days (D-ORC58, `readWorkerWeeks` — the briefing email's reader, so the page and the
 * email count alike) and today's AI spend against the budget every worker shares (Q-ORC36, D-ORC53): one short value
 * per fact, as the API read them. Never recounted here.
 */
const props = defineProps<{ view: OpsPlaybookSettingsView }>();

const facts = computed<Fact[]>(() => {
  const w = props.view.week;
  const a = props.view.aiToday;
  return [
    ...(w
      ? [
          { key: "closedAlone", label: "Closed on its own", value: w.closedAlone, numeric: true },
          { key: "closedLegit", label: "Needed no action", value: w.closedLegit, numeric: true },
          { key: "escalated", label: "Escalated to a person", value: w.escalated, numeric: true },
          { key: "reopened", label: "Reopened within 24 hours", value: w.reopened, numeric: true },
          { key: "fallbackTurns", label: "Turns by the fixed rule", value: w.fallbackTurns, numeric: true },
          { key: "aiWeek", label: "AI cost, 7 days", value: usd(w.aiCostMicroUsd), numeric: true },
        ]
      : []),
    ...(a
      ? [
          { key: "aiToday", label: "AI today", value: aiTodayOwn(a), numeric: true },
          { key: "budget", label: "Shared budget today", value: aiBudgetShared(a), numeric: true },
        ]
      : []),
  ];
});
const range = computed(() => (props.view.week ? `${formatDisplayDate(props.view.week.from)} – ${formatDisplayDate(props.view.week.to)}, today so far.` : undefined));
</script>

<template>
  <SettingsSection v-if="facts.length" title="Last 7 days" :description="range" data-test="ops-week">
    <BaseCard as="div">
      <FactList :facts="facts" :columns="4" />
    </BaseCard>
  </SettingsSection>
</template>
