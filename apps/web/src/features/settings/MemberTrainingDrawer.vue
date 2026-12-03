<script setup lang="ts">
/**
 * "Hazmat training…" on the Users page (LOAD-WIZARD-PLAN Q-LW6 (b), owner 2026-12-03).
 *
 * A dispatcher approves the placards a driver's BOL proposed (D-LW15) only with current §172.704 training on file,
 * so the office files it here, per type, like a driver's: the same requirement items (`OFFICE_TRAINING_ITEMS`, read
 * from the driver catalogue), the same drawer (`RequirementDrawer`, subject `user`), the same three-year rule
 * (`hazmatTrainingGoodThrough`). The person's row says which types are current and until when.
 */
import { computed, ref } from "vue";
import { hazmatTrainingGoodThrough, OFFICE_TRAINING_ITEMS, type OrgMember } from "@silvicom/shared";
import { AppButton as BaseButton, QueryState } from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import RequirementDrawer from "@/components/files/RequirementDrawer.vue";
import { useCertificationsQuery } from "@/composables/useCompliance";
import { formatDate } from "@/lib/format";

const props = defineProps<{ member: OrgMember | null }>();
const emit = defineEmits<{ close: [] }>();

const userId = computed(() => props.member?.userId ?? null);
const certs = useCertificationsQuery(ref("user"), userId);
const filing = ref<string | null>(null);
const today = new Date().toISOString().slice(0, 10);

const rows = computed(() => OFFICE_TRAINING_ITEMS.map((item) => {
  const issued = (certs.data.value ?? [])
    .filter((c) => c.kind === "hazmat_training" && c.training_type === item.trainingType && c.issued_at)
    .map((c) => c.issued_at!)
    .sort()
    .at(-1);
  const through = issued ? hazmatTrainingGoodThrough(issued) : null;
  const status = !through ? "Not on file" : through >= today ? `Current until ${formatDate(through)}` : `Expired ${formatDate(through)}`;
  return { key: item.key, label: item.label.replace(/^Hazmat training — /, ""), status, current: through !== null && through >= today };
}));

function close(): void {
  filing.value = null;
  emit("close");
}
</script>

<template>
  <SlideOver
    :open="member !== null && filing === null"
    title="Hazmat training"
    :description="member?.fullName ?? member?.email ?? undefined"
    @close="close"
  >
    <p class="text-sm text-ink-secondary">
      A dispatcher approves the placards for their own loads only with every type current (49 CFR §172.704).
      Each type is good for three years from the day it was completed.
    </p>
    <QueryState
      :loading="certs.isLoading.value"
      :error="certs.isError.value ? certs.error.value : null"
      :retrying="certs.isFetching.value"
      loading-text="Loading their training…"
      error-text="Could not load their training."
      @retry="certs.refetch()"
    >
      <ul class="mt-4 divide-y divide-edge">
        <li v-for="row in rows" :key="row.key" class="flex items-center justify-between gap-3 py-3">
          <div>
            <p class="text-sm font-medium text-ink">{{ row.label }}</p>
            <p class="text-xs" :class="row.current ? 'text-ink-muted' : 'text-danger-600'">{{ row.status }}</p>
          </div>
          <BaseButton size="sm" variant="soft" @click="filing = row.key">{{ row.current ? "Renew" : "File" }}</BaseButton>
        </li>
      </ul>
    </QueryState>
  </SlideOver>
  <RequirementDrawer
    v-if="userId"
    :open="filing !== null"
    :subject="{ type: 'user', id: userId }"
    :specs="OFFICE_TRAINING_ITEMS"
    :item-key="filing"
    @close="filing = null"
  />
</template>
