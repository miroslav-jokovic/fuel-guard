<script setup lang="ts">
import { AppCallout, QueryState } from "@silvicom/ui";
import PageHeader from "@/components/ui/PageHeader.vue";
import { useOpens } from "@/composables/useOpens";
import { formatDate } from "@/lib/format";
import OpsCasesTable from "@/features/operations/OpsCasesTable.vue";
import OpsChecksTable from "@/features/operations/OpsChecksTable.vue";
import OpsFeedsTable from "@/features/operations/OpsFeedsTable.vue";
import { OPS_MODE_WORDS } from "@/features/operations/opsWords";
import { useOperationsOverview } from "@/features/operations/useOperationsOverview";

/**
 * The Operations page (OPERATIONS-ORCHESTRATOR-PLAN D-ORC28, D-ORC26, D-ORC27; ORC-R2), "Automation" in the sidebar
 * because the Dashboard already has an Operations tab. One screen: how far each automatic check may go and what it
 * did today, how the open cases stand by colour, and whether the data the checks decide on is fresh.
 *
 * Read-only by design. A case is worked on its desk, and a check is changed in Settings › Automatic checks; every
 * figure here links to the one place its work is done, shown exactly when that place opens for this reader.
 * Every figure is the API's (`GET /api/operations/overview`), read from the owners' own readers — nothing is
 * counted or coloured in this page.
 */
const overview = useOperationsOverview();
const opens = useOpens();
</script>

<template>
  <div class="space-y-6">
    <PageHeader description="How far each automatic check may go, what it did today, how the open cases stand, and whether the data the checks read is fresh.">
      <template #actions>
        <RouterLink v-if="opens('/operations/briefings')" to="/operations/briefings" class="text-sm font-medium text-link hover:text-link-hover">Briefings</RouterLink>
      </template>
    </PageHeader>

    <!-- ui-adoption: not-a-record — one org's overview, not a record route. -->
    <QueryState
      :loading="overview.isLoading.value"
      :error="overview.error.value"
      error-text="Could not load the operations overview."
      loading-text="Loading the operations overview…"
      :retrying="overview.isFetching.value"
      @retry="overview.refetch()"
    >
      <div v-if="overview.data.value" class="space-y-6">
        <AppCallout v-if="overview.data.value.global.disabled" tone="danger" data-test="ops-global-off">
          Automation is switched off for every company. {{ overview.data.value.global.reason ?? "" }}
        </AppCallout>
        <AppCallout v-else-if="overview.data.value.orgCap" tone="caution" data-test="ops-org-cap">
          Your company limits every check to {{ OPS_MODE_WORDS[overview.data.value.orgCap].label }}: {{ OPS_MODE_WORDS[overview.data.value.orgCap].means }}
        </AppCallout>

        <section aria-labelledby="ops-checks" class="space-y-3">
          <h2 id="ops-checks" class="text-lg font-semibold text-ink">Automatic checks</h2>
          <p class="text-sm text-ink-muted">Today is {{ formatDate(overview.data.value.day) }} in your company's time zone.</p>
          <OpsChecksTable :playbooks="overview.data.value.playbooks" />
        </section>

        <section aria-labelledby="ops-cases" class="space-y-3">
          <h2 id="ops-cases" class="text-lg font-semibold text-ink">Open cases</h2>
          <OpsCasesTable :cases="overview.data.value.cases" />
        </section>

        <section aria-labelledby="ops-feeds" class="space-y-3">
          <h2 id="ops-feeds" class="text-lg font-semibold text-ink">Data feeds</h2>
          <OpsFeedsTable :connectors="overview.data.value.connectors" :playbooks="overview.data.value.playbooks" />
        </section>
      </div>
    </QueryState>
  </div>
</template>
