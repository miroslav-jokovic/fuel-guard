<script setup lang="ts">
import { computed } from "vue";
import { AppCallout, QueryState, useQueryState } from "@silvicom/ui";
import PageHeader from "@/components/ui/PageHeader.vue";
import OpsLimitsCard from "@/features/operations/OpsLimitsCard.vue";
import OpsModeCard from "@/features/operations/OpsModeCard.vue";
import OpsPromotionCard from "@/features/operations/OpsPromotionCard.vue";
import OpsVehicleListsCard from "@/features/operations/OpsVehicleListsCard.vue";
import { playbookName } from "@/features/operations/opsWords";
import { useOpsPlaybookSettings } from "@/features/operations/useOpsSettings";

/**
 * Settings › Automatic checks (OPERATIONS-ORCHESTRATOR-PLAN D-ORC28, D-ORC31–D-ORC34; ORC-R2b). One playbook's
 * mode, pilot and holdout, limits and escalation minutes, the company cap and the platform switch, and its
 * promotion with the evidence shown. The admin's alone (Q-ORC7; the API's `ops.playbooks` grant, the
 * catalogue's ADMIN gate), and every change is audited by the API.
 *
 * Which playbook is in the URL (`?playbook=`), so a link to one check's settings is a link.
 *
 * ⚠ BLOCKED, labelled (CLAUDE.md "No workarounds"): nothing tells the page WHICH playbooks exist. The API's
 * list is the runner's own (`orchestration/opsRegistry.ts`), and `/api/ops` has no route that lists it; the
 * only other list is lane P's declarations in shared, which is not the runner's and would be a second one.
 * So without `?playbook=` the page says it cannot list them rather than guessing a key. Removed by: lane K's
 * `GET /api/ops/playbooks` (ORC-R2b log, finding for lane K), read here in place of the notice.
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
          ? `${playbookName(playbook)}: how far it may go on its own, on which trucks, and the evidence for its next step.`
          : 'How far each automatic check may go on its own, on which trucks, and the evidence for its next step.'
      "
    />

    <AppCallout v-if="!playbook" tone="caution" data-test="ops-no-playbook">
      Open a check's settings from its link. This page cannot list the automatic checks yet.
    </AppCallout>

    <!-- ui-adoption: not-a-record — the playbook is a query parameter on a settings page, not a record route. -->
    <QueryState
      v-else
      :loading="view.isLoading.value"
      :error="view.error.value"
      :error-text="notFound ? 'There is no automatic check by that name.' : 'Could not load this check\'s settings.'"
      loading-text="Loading the check's settings…"
      :retrying="view.isFetching.value"
      @retry="view.refetch()"
    >
      <div v-if="view.data.value" class="space-y-6">
        <OpsModeCard :view="view.data.value" />
        <OpsPromotionCard :view="view.data.value" />
        <OpsVehicleListsCard :view="view.data.value" />
        <OpsLimitsCard :view="view.data.value" />
      </div>
    </QueryState>
  </div>
</template>
