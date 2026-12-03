<script setup lang="ts">
/**
 * Hazmat employees' training, on Settings › Carrier records (LOAD-WIZARD-PLAN Q-LW6 (b)). The carrier keeps its hazmat
 * employees' training records (§172.704(d)), and a dispatcher approves placards for their own load only while all
 * of theirs is current (D-LW15). One row per office person — the four types in one line, the lapsed ones named —
 * and each opens that person's training to file or renew. Read from `GET /api/compliance/office-training`, gated on
 * the safety section, which a dispatcher does not hold.
 */
import { computed, ref } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { officeTrainingLines, type OrgMember } from "@silvicom/shared";
import { AppButton as BaseButton, AppCard as BaseCard, QueryState, recordOrThrow } from "@silvicom/ui";
import { apiFetch } from "@/lib/api";
import MemberTrainingDrawer from "./MemberTrainingDrawer.vue";

type Row = Pick<OrgMember, "userId" | "fullName" | "email"> & { training: { training_type: string | null; issued_at: string | null }[] };

const list = useQuery({
  queryKey: ["compliance", "office-training"] as const,
  queryFn: async (): Promise<Row[]> =>
    recordOrThrow(await apiFetch<{ members: Row[] }>("/api/compliance/office-training"), "Could not load office training.").members,
});
const today = new Date().toISOString().slice(0, 10);
const rows = computed(() => (list.data.value ?? []).map((m) => {
  const lines = officeTrainingLines(m.training, today);
  const lapsed = lines.filter((l) => !l.current).map((l) => l.label.toLowerCase());
  return { member: m, name: m.fullName ?? m.email ?? "Unnamed", summary: lapsed.length === 0 ? "All current" : `Missing or expired: ${lapsed.join(", ")}`, ok: lapsed.length === 0 };
}));
const open = ref<Row | null>(null);
</script>

<template>
  <BaseCard>
    <h2 class="text-sm font-semibold text-ink">Hazmat training — office staff</h2>
    <p class="mt-1 text-sm text-ink-secondary">
      A dispatcher approves the placards for their own loads only with every type current (49 CFR §172.704).
    </p>
    <QueryState
      :loading="list.isLoading.value"
      :error="list.isError.value ? list.error.value : null"
      :retrying="list.isFetching.value"
      loading-text="Loading office training…"
      error-text="Could not load office training."
      compact
      @retry="list.refetch()"
    >
      <ul class="mt-3 divide-y divide-edge">
        <li v-for="row in rows" :key="row.member.userId" class="flex items-center justify-between gap-3 py-3">
          <div>
            <p class="text-sm font-medium text-ink">{{ row.name }}</p>
            <p class="text-xs" :class="row.ok ? 'text-ink-muted' : 'text-danger-600'">{{ row.summary }}</p>
          </div>
          <BaseButton size="sm" variant="soft" @click="open = row.member">Training</BaseButton>
        </li>
      </ul>
    </QueryState>
    <MemberTrainingDrawer :member="open" @close="open = null; list.refetch()" />
  </BaseCard>
</template>
