<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { MedstopSite } from "@silvicom/shared";
import { AppBadge, AppButton as BaseButton, AppIcon, BaseModal, FactList, TablePagination, type Fact } from "@silvicom/ui";
import { CheckCircleIcon, ChevronRightIcon } from "@silvicom/ui/icons";

/**
 * The collection sites a Med-Stop search found, a page at a time, each one opened before it is chosen
 * (office review 2026-11-30: "details of the location in a modal when we click on it, before we select
 * one", and pagination). A search answers up to 30 sites (measured 2026-10-13), which as one radio list
 * ran past the drawer's fold; ten a page keeps the first screen to the nearest.
 *
 * The list keeps Med-Stop's own order — its sites first, then distance, then rating (the spec's
 * ranking). It is NOT re-sorted by distance here: the row carries no distance (measured 2026-11-19),
 * and an order made up on our side would be a second, quieter ranking beside Med-Stop's. Phone, hours,
 * a radius and a strictly nearest-first order all wait on Med-Stop's API (MEDSTOP-PLAN.md Q-MSO5);
 * the details say so rather than leave the office to wonder where the phone went.
 */
const props = defineProps<{ sites: MedstopSite[]; modelValue: string; disabled?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [id: string] }>();

const PAGE_SIZE = 10;
const page = ref(1);
// A new search starts at its first page; a picked site already on a later page (Order again) opens there.
watch(
  () => props.sites,
  () => {
    const at = props.sites.findIndex((s) => s.id === props.modelValue);
    page.value = at < 0 ? 1 : Math.floor(at / PAGE_SIZE) + 1;
  },
  { immediate: true },
);
const shown = computed(() => props.sites.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));
// The row's position in Med-Stop's ranking, so "3 of 30" reads the same on every page.
const rank = (s: MedstopSite) => props.sites.indexOf(s) + 1;

const opened = ref<MedstopSite | null>(null);
const place = (s: MedstopSite) => [s.city, [s.state, s.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");

const facts = computed((): Fact[] => {
  const s = opened.value;
  if (!s) return [];
  return [
    { label: "Address", value: [s.address, place(s)].filter(Boolean).join(", ") || "Med-Stop sent no address" },
    { label: "Ranked by Med-Stop", value: `${rank(s)} of ${props.sites.length}${s.preferred ? " · a Med-Stop preferred site" : ""}` },
    { label: "Rating", value: s.rating === null ? "Not rated" : String(s.rating), numeric: s.rating !== null },
    { label: "Booked at that time", value: s.booked === null ? "Not given" : `${s.booked} ${s.booked === 1 ? "test" : "tests"}`, numeric: s.booked !== null },
  ];
});

function choose(): void {
  if (!opened.value) return;
  emit("update:modelValue", opened.value.id);
  opened.value = null;
}
</script>

<template>
  <div class="space-y-2">
    <ul class="divide-y divide-edge rounded-surface border border-edge" aria-label="Collection sites">
      <li v-for="s in shown" :key="s.id">
        <button
          type="button"
          class="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-focus-ring disabled:cursor-not-allowed disabled:opacity-60"
          :class="s.id === modelValue ? 'bg-surface-muted' : ''"
          :aria-current="s.id === modelValue ? 'true' : undefined"
          :disabled="disabled"
          :data-site="s.id"
          @click="opened = s"
        >
          <span class="w-6 shrink-0 text-xs tabular-nums text-ink-muted">{{ rank(s) }}</span>
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-2">
              <span class="truncate font-medium text-ink">{{ s.name }}</span>
              <AppBadge v-if="s.preferred" tone="info">Med-Stop</AppBadge>
            </span>
            <span class="block truncate text-xs text-ink-muted">{{ [s.address, place(s)].filter(Boolean).join(", ") }}</span>
          </span>
          <span v-if="s.id === modelValue" class="flex shrink-0 items-center gap-1 text-xs font-medium text-ink">
            <AppIcon :icon="CheckCircleIcon" class="size-4" aria-hidden="true" />Selected
          </span>
          <AppIcon v-else :icon="ChevronRightIcon" class="size-4 shrink-0 text-ink-tertiary" aria-hidden="true" />
        </button>
      </li>
    </ul>
    <TablePagination v-if="sites.length > PAGE_SIZE" :page="page" :page-size="PAGE_SIZE" :total="sites.length" :jumpable="false" @update:page="page = $event" />

    <BaseModal :open="opened !== null" :title="opened?.name ?? ''" description="A Med-Stop collection site" @close="opened = null">
      <div class="space-y-4 text-sm">
        <FactList :facts="facts" layout="rows" />
        <p class="text-xs text-ink-muted">
          Med-Stop's site search does not send the phone number or opening hours. Once the order is placed, its phone
          is read from the order and copied into the appointment.
        </p>
      </div>
      <template #footer>
        <BaseButton @click="opened = null">Back to the list</BaseButton>
        <BaseButton variant="primary" :disabled="disabled" @click="choose">
          {{ opened?.id === modelValue ? "Keep this site" : "Select this site" }}
        </BaseButton>
      </template>
    </BaseModal>
  </div>
</template>
