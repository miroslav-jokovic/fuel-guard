<script setup lang="ts">
import { computed } from "vue";
import { QueryState, useQueryState } from "@silvicom/ui";
import PageHeader from "@/components/ui/PageHeader.vue";
import AutomationsTable from "@/features/operations/AutomationsTable.vue";
import OpsLimitsCard from "@/features/operations/OpsLimitsCard.vue";
import OpsModeCard from "@/features/operations/OpsModeCard.vue";
import OpsVehicleListsCard from "@/features/operations/OpsVehicleListsCard.vue";
import OpsWeekSection from "@/features/operations/OpsWeekSection.vue";
import { playbookName } from "@/features/operations/opsWords";
import { useOpsPlaybookSettings } from "@/features/operations/useOpsSettings";

/**
 * Settings › Automations (OPERATIONS-ORCHESTRATOR-PLAN D-ORC50, D-ORC57, Q-ORC36; ORC-R2b, ORC-R5b, ORC-I2). Laid out to
 * the Settings standard (owner 12-05; McLeod fleets' `SettingsSection` headings, Follow-up rules' table): without
 * `?playbook=`, the AI workers table — one row of short values per worker the runner loads. With it: that worker's
 * switch (Off · Shadow · On, D-ORC50) and its Shadow days first, then its last seven days, its truck lists, limits and
 * escalation minutes, the company cap and the platform switch. The admin's alone (Q-ORC7; the API's `ops.playbooks`
 * grant, the catalogue's ADMIN gate), and every change is audited by the API.
 *
 * Which worker is in the URL (`?playbook=`), so a link to one worker's settings is a link. The list the card shows is
 * the runner's own (`GET /api/ops/playbooks`, ORC-K6), which removed the "cannot list them" block ORC-R2b recorded.
 */
const qs = useQueryState();
const playbook = qs.param("playbook");
const view = useOpsPlaybookSettings(playbook);
const notFound = computed(() => (view.error.value as { code?: string } | null)?.code === "not_found");
</script>

<template>
  <div class="space-y-6">
    <PageHeader
      :description="
        playbook
          ? `${playbookName(playbook)}: whether it is off, in Shadow or on, and on which trucks.`
          : 'Each AI worker the company runs: whether it is off, in Shadow or on, how many Shadow days it has, and what it did this week.'
      "
    />

    <AutomationsTable v-if="!playbook" />

    <!-- ui-adoption: not-a-record — the playbook is a query parameter on a settings page, not a record route. -->
    <QueryState
      v-else
      :loading="view.isLoading.value"
      :error="view.error.value"
      :error-text="notFound ? 'There is no automation by that name.' : 'Could not load this automation\'s settings.'"
      loading-text="Loading the check's settings…"
      :retrying="view.isFetching.value"
      @retry="view.refetch()"
    >
      <div v-if="view.data.value" class="space-y-6">
        <OpsModeCard :view="view.data.value" />
        <OpsWeekSection :view="view.data.value" />
        <OpsVehicleListsCard :view="view.data.value" />
        <OpsLimitsCard :view="view.data.value" />
      </div>
    </QueryState>
  </div>
</template>
