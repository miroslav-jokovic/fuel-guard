<script setup lang="ts">
/**
 * What the driver saw, beside the record proposed from it (LOAD-WIZARD-PLAN D-LW7: "approve or correct in 360 with
 * the images beside it", then "the driver photographs the placarded truck on all four sides → the office sees it").
 *
 * The BOL pages are the reader's own (`GET /api/documents/reads/:id`, five-minute signed working copies) — the same
 * pages the proposal was read from, in the driver's order. The placard photos come with the record's detail. Shown
 * only for a record a driver's scan proposed; an office-made record has no driver paper to show.
 */
import { computed } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { PLACARD_PHOTO_SLOTS, photoSlotLabel, type HazmatLoadRow, type ReadResponse } from "@silvicom/shared";
import { AppCard as BaseCard, QueryState, recordOrThrow } from "@silvicom/ui";
import { apiFetch } from "@/lib/api";

const props = defineProps<{ load: HazmatLoadRow }>();

const readId = computed(() => props.load.source_read_id ?? null);
const read = useQuery({
  queryKey: computed(() => ["documents", "read", readId.value] as const),
  enabled: computed(() => readId.value !== null),
  // The page URLs live five minutes; refetch before they go stale rather than show a broken image.
  staleTime: 4 * 60_000,
  refetchInterval: 4 * 60_000,
  queryFn: async (): Promise<ReadResponse> =>
    recordOrThrow(await apiFetch<ReadResponse>(`/api/documents/reads/${readId.value}`), "Could not load the driver's BOL."),
});

const photoOf = computed(() => new Map((props.load.placard_photos ?? []).map((p) => [p.slot, p])));
const sides = computed(() => PLACARD_PHOTO_SLOTS.map((slot) => ({ slot, label: photoSlotLabel(slot), photo: photoOf.value.get(slot) ?? null })));
const anyPhoto = computed(() => photoOf.value.size > 0);
</script>

<template>
  <BaseCard v-if="readId">
    <h2 class="text-sm font-semibold text-ink">From the driver</h2>

    <section class="mt-3">
      <h3 class="text-sm font-semibold text-ink">BOL as scanned</h3>
      <QueryState
        :loading="read.isLoading.value"
        :error="read.isError.value ? read.error.value : null"
        :retrying="read.isFetching.value"
        loading-text="Loading the driver's BOL…"
        error-text="Could not load the driver's BOL."
        compact
        @retry="read.refetch()"
      >
      <div class="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <a
          v-for="page in read.data.value?.pages ?? []"
          :key="page.page"
          :href="page.url"
          target="_blank"
          rel="noopener"
          class="block overflow-hidden rounded-control border border-edge"
        >
          <img :src="page.url" :alt="`BOL page ${page.page}`" class="w-full" loading="lazy" />
          <span class="block px-2 py-1 text-xs text-ink-muted">Page {{ page.page }}</span>
        </a>
      </div>
      </QueryState>
    </section>

    <section v-if="load.status === 'cleared'" class="mt-4">
      <h3 class="text-sm font-semibold text-ink">Placarded truck</h3>
      <p v-if="!anyPhoto" class="mt-2 text-sm text-ink-secondary">The driver hasn't sent the four-side photos yet.</p>
      <div v-else class="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div v-for="side in sides" :key="side.slot" class="overflow-hidden rounded-control border border-edge">
          <a v-if="side.photo?.url" :href="side.photo.url" target="_blank" rel="noopener">
            <img :src="side.photo.url" :alt="side.label" class="w-full" loading="lazy" />
          </a>
          <p v-else class="px-2 py-6 text-center text-xs text-ink-muted">{{ side.photo ? "Couldn't load" : "Not sent" }}</p>
          <span class="block px-2 py-1 text-xs text-ink-muted">{{ side.label }}</span>
        </div>
      </div>
    </section>
  </BaseCard>
</template>
