<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { MedstopSite } from "@silvicom/shared";
import { AppBadge, AppButton as BaseButton, AppIcon, AppSegmentedControl, AppSelect, BaseModal, FactList, TablePagination, type Fact } from "@silvicom/ui";
import { CheckCircleIcon, ChevronRightIcon } from "@silvicom/ui/icons";
import { formatPhone, phoneDialString } from "@/lib/format";

/**
 * The collection sites a Med-Stop search found, a page at a time, each one opened before it is chosen
 * (office review 2026-11-30: "details of the location in a modal when we click on it, before we select
 * one", pagination, the phone shown, closest to farthest, a radius).
 *
 * Phone, hours and miles are not Med-Stop's — its search sends none (live 5.0.1, 2026-11-30). The api adds
 * them from HERE's listing at the site's address (`siteDetails.ts`, the owner-ruled workaround for
 * MEDSTOP-PLAN.md Q-MSO5), so a site HERE cannot match certainly shows no phone, never a guessed one; its
 * details then open the address in Google Maps. "Closest first" sorts on those miles; "Med-Stop's order" is
 * the search's own ranking (its sites first, then distance and rating).
 */
const props = defineProps<{ sites: MedstopSite[]; modelValue: string; disabled?: boolean }>();
const emit = defineEmits<{ "update:modelValue": [id: string] }>();

const PAGE_SIZE = 10;
const page = ref(1);
const sort = ref<"closest" | "medstop">("closest");
const within = ref<number | null>(null);
const sortOptions = [{ value: "closest", label: "Closest first" }, { value: "medstop", label: "Med-Stop's order" }];
const withinOptions = [
  { value: null, label: "Any distance" },
  ...[5, 10, 25, 50].map((m) => ({ value: m, label: `Within ${m} miles` })),
];

const hasMiles = computed(() => props.sites.some((s) => s.miles != null));
// Sites with no miles (HERE did not find the address) go last when sorted, and stay in under "Any distance" only.
const visible = computed(() => {
  const inRange = within.value === null ? props.sites : props.sites.filter((s) => s.miles != null && s.miles <= within.value!);
  return sort.value === "closest" && hasMiles.value ? [...inRange].sort((a, b) => (a.miles ?? Infinity) - (b.miles ?? Infinity)) : inRange;
});
// A new search, sort or radius starts at its first page; a picked site already in the list (Order again) opens on its page.
watch(
  [() => props.sites, sort, within],
  () => {
    const at = visible.value.findIndex((s) => s.id === props.modelValue);
    page.value = at < 0 ? 1 : Math.floor(at / PAGE_SIZE) + 1;
  },
  { immediate: true },
);
const shown = computed(() => visible.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));
// Med-Stop's own rank, so "3 of 30" means the same thing whatever the sort.
const rank = (s: MedstopSite) => props.sites.indexOf(s) + 1;

const opened = ref<MedstopSite | null>(null);
const place = (s: MedstopSite) => [s.city, [s.state, s.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
const fullAddress = (s: MedstopSite) => [s.address, place(s)].filter(Boolean).join(", ");
const miles = (s: MedstopSite) => (s.miles == null ? null : `${s.miles < 10 ? s.miles.toFixed(1) : Math.round(s.miles)} mi`);
const mapsHref = (s: MedstopSite) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${s.name} ${fullAddress(s)}`)}`;

const facts = computed((): Fact[] => {
  const s = opened.value;
  if (!s) return [];
  return [
    { label: "Address", value: fullAddress(s) || "Med-Stop sent no address" },
    { label: "Distance", value: miles(s) ? `${miles(s)} in a straight line` : "Not known", numeric: s.miles != null },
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
  <div class="space-y-3">
    <div class="flex flex-wrap items-center gap-2">
      <AppSegmentedControl v-if="hasMiles" v-model="sort" :options="sortOptions" label="Sort the sites" :disabled="disabled" />
      <div v-if="hasMiles" class="w-44">
        <AppSelect v-model="within" :options="withinOptions" :disabled="disabled" aria-label="How far" />
      </div>
    </div>

    <p v-if="!visible.length" class="text-xs text-ink-muted">No site within {{ within }} miles. Choose a wider distance.</p>
    <ul v-else class="divide-y divide-edge rounded-surface border border-edge" aria-label="Collection sites">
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
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-2">
              <span class="truncate font-medium text-ink">{{ s.name }}</span>
              <AppBadge v-if="s.preferred" tone="info">Med-Stop</AppBadge>
            </span>
            <span class="block truncate text-xs text-ink-muted">{{ fullAddress(s) }}</span>
            <span v-if="s.phone" class="block text-xs tabular-nums text-ink-muted">{{ formatPhone(s.phone) }}</span>
          </span>
          <span v-if="miles(s)" class="shrink-0 text-xs tabular-nums text-ink-muted">{{ miles(s) }}</span>
          <span v-if="s.id === modelValue" class="flex shrink-0 items-center gap-1 text-xs font-medium text-ink">
            <AppIcon :icon="CheckCircleIcon" class="size-4" aria-hidden="true" />Selected
          </span>
          <AppIcon v-else :icon="ChevronRightIcon" class="size-4 shrink-0 text-ink-tertiary" aria-hidden="true" />
        </button>
      </li>
    </ul>
    <TablePagination v-if="visible.length > PAGE_SIZE" :page="page" :page-size="PAGE_SIZE" :total="visible.length" :jumpable="false" @update:page="page = $event" />

    <BaseModal :open="opened !== null" :title="opened?.name ?? ''" description="A Med-Stop collection site" @close="opened = null">
      <div v-if="opened" class="space-y-4 text-sm">
        <div class="space-y-1">
          <p class="text-xs text-ink-muted">Phone</p>
          <a v-if="opened.phone && phoneDialString(opened.phone)" :href="`tel:${phoneDialString(opened.phone)}`" class="text-base font-semibold tabular-nums text-ink underline-offset-2 hover:underline">
            {{ formatPhone(opened.phone) }}
          </a>
          <p v-else class="text-ink-muted">Not listed for this address.</p>
        </div>
        <div v-if="opened.hours?.length" class="space-y-1">
          <p class="text-xs text-ink-muted">Hours</p>
          <p v-for="line in opened.hours" :key="line" class="tabular-nums text-ink">{{ line }}</p>
        </div>
        <FactList :facts="facts" layout="rows" />
        <p class="text-xs text-ink-muted">
          Phone and hours come from the map listing at this address, not from Med-Stop. Call to confirm before sending the
          driver.
          <a :href="mapsHref(opened)" target="_blank" rel="noopener noreferrer" class="text-ink underline underline-offset-2">Open in Google Maps</a>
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
