<script setup lang="ts">
import { computed, ref } from "vue";
import { AppButton as BaseButton, AppTabs, useQueryState, type TabItem } from "@silvicom/ui";
import type { OrgMember } from "@silvicom/shared";
import PageHeader from "@/components/ui/PageHeader.vue";
import { useSessionStore } from "@/stores/session";
import { useMembersQuery } from "@/features/permissions/usePermissions";
import ActivityTab from "@/features/apiAccess/ActivityTab.vue";
import CreateTokenDrawer from "@/features/apiAccess/CreateTokenDrawer.vue";
import RequestAccessDrawer from "@/features/apiAccess/RequestAccessDrawer.vue";
import RequestsTab from "@/features/apiAccess/RequestsTab.vue";
import TokensTab from "@/features/apiAccess/TokensTab.vue";
import { useTokenRequestsQuery } from "@/features/apiAccess/useApiAccess";

/**
 * Settings › API access (INTEGRATION-API-PLAN §2c, D-API17–D-API20; API-3) — Samsara's API Tokens screen,
 * in our sections. Reached only where Silvicom switched `api_access` on (the catalogue's module).
 *
 * ── TWO READERS, ONE PAGE ───────────────────────────────────────────────────────────────────────
 * An ADMIN sees Tokens, Requests (with the number waiting) and Activity, and creates tokens. Anyone
 * else in the office sees only Requests — their own asks — and "Request API access" (D-API19). The
 * split is `session.admin` because the API's line is `requireAdminOnly("api.tokens")`, an ADMIN_ONLY
 * capability: the role IS the rule there, not a stand-in for a section (contrast `session.canManage`
 * in CLAUDE.md). A non-admin who forged the view would still be refused by every route behind it.
 *
 * No Webhooks tab until API-6 delivers webhooks — a tab with nothing behind it is a dead end (D-API20).
 */
const session = useSessionStore();
const admin = computed(() => session.admin);

/** Only an admin picks a member for a personal token, and only an admin may list members. */
const membersQuery = session.admin ? useMembersQuery() : null;
const members = computed<OrgMember[]>(() => membersQuery?.data.value ?? []);

const requests = useTokenRequestsQuery();
const waiting = computed(() => (requests.data.value ?? []).filter((r) => r.status === "pending").length);

const tabs = computed<TabItem[]>(() =>
  admin.value
    ? [
        { value: "tokens", label: "Tokens" },
        { value: "requests", label: "Requests", badge: waiting.value > 0 ? waiting.value : undefined },
        { value: "activity", label: "Activity" },
      ]
    : [{ value: "requests", label: "My requests" }],
);

/** The tab is in the URL (D-US2), so a link to "the requests waiting" opens them. */
const qs = useQueryState();
const tabParam = qs.param("tab", ["tokens", "requests", "activity"], "tokens");
const tab = computed<string>({
  get: () => (admin.value ? tabParam.value : "requests"),
  set: (v) => (tabParam.value = v),
});

const creating = ref(false);
const asking = ref(false);
</script>

<template>
  <div class="space-y-6">
    <PageHeader
      :description="
        admin
          ? 'Tokens for the systems and companies you approve: what each may read and change, requests for access, and every token’s calls.'
          : 'Ask for an API token for an integration. An administrator approves or declines it here.'
      "
    >
      <!-- API-5: the public portal is where the partner on the other end of a token reads how to use it. -->
      <template #more>
        <BaseButton variant="soft" to="/developers">Developer guide</BaseButton>
      </template>
      <template #actions>
        <BaseButton v-if="admin" variant="primary" @click="creating = true">Create token</BaseButton>
        <BaseButton v-else variant="primary" @click="asking = true">Request API access</BaseButton>
      </template>
    </PageHeader>

    <AppTabs v-model="tab" :tabs="tabs" label="API access views" id-prefix="api" />

    <div v-if="tab === 'tokens'" id="api-panel-tokens" role="tabpanel" aria-labelledby="api-tab-tokens">
      <TokensTab />
    </div>
    <div v-else-if="tab === 'requests'" id="api-panel-requests" role="tabpanel" aria-labelledby="api-tab-requests">
      <RequestsTab :admin="admin" :members="members" />
    </div>
    <div v-else id="api-panel-activity" role="tabpanel" aria-labelledby="api-tab-activity">
      <ActivityTab />
    </div>

    <CreateTokenDrawer v-if="admin" :open="creating" :members="members" @close="creating = false" />
    <RequestAccessDrawer :open="asking" @close="asking = false" />
  </div>
</template>
