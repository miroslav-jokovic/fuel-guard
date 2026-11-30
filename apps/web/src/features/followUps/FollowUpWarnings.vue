<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { formatDisplayDateTime, type FollowUpVideo, type FollowUpWarning } from "@silvicom/shared";
import { AppBadge, AppButton, AppCallout, AppLinkArrow, useTouchTargets } from "@silvicom/ui";
import { useToastStore } from "@/stores/toast";
import { useFollowUpVideo } from "./useFollowUps";
import FollowUpRouteMap from "./FollowUpRouteMap.vue";
import { coachingLabel, warningsByDay } from "./followUpRows";

/**
 * "What Samsara said" (WARNING-DESK-PLAN D-WD7, D-WD18): a line's warnings newest first and grouped by
 * day, the first ten drawn and the rest one click away (a line can carry 70); the video of a safety event
 * fetched fresh on the click and never stored. Moved out of the drawer when its body became one part of
 * two hosts — the drawer and the two-pane detail (WARNING-DESK-V2-PLAN C1).
 */
const props = defineProps<{ followUpId: string; warnings: readonly FollowUpWarning[] }>();
const toast = useToastStore();
const video = useFollowUpVideo();

const videos = ref<Record<string, FollowUpVideo>>({});
/** A clip the browser could not play (an expired link, a blocked host): say so and point to Samsara. */
const failed = ref<Record<string, boolean>>({});
/** Warnings drawn before "Show all" — enough for the last day or two of a busy line. */
const FIRST_WARNINGS = 10;
const showAll = ref(false);
watch(
  () => props.followUpId,
  () => {
    videos.value = {};
    failed.value = {};
    showAll.value = false;
  },
);

const warningCount = computed(() => props.warnings.length);
const warningDays = computed(() => warningsByDay(props.warnings.slice(0, showAll.value ? undefined : FIRST_WARNINGS)));

async function playVideo(w: FollowUpWarning) {
  if (!w.videoEventId) return;
  try {
    videos.value = { ...videos.value, [w.id]: await video.mutateAsync({ id: props.followUpId, eventId: w.videoEventId }) };
  } catch (e) {
    toast.error("Could not fetch the video", e instanceof Error ? e.message : undefined);
  }
}

/** The clips of a fetched, unrestricted video — none for a crash (restricted) or one not fetched yet. */
function clipsOf(warningId: string): { url: string; input: string | null }[] {
  const v = videos.value[warningId];
  return v && !v.restricted ? v.urls : [];
}

// Samsara's own words for the camera (measured 2026-11-27: PRIMARY is the road-facing clip, SECONDARY the
// driver-facing one, which our cameras send with an empty URL and so never reaches the panel).
const CAMERA: Record<string, string> = {
  MEDIA_INPUT_PRIMARY: "Road",
  MEDIA_INPUT_SECONDARY: "Driver",
  dashcamForwardFacing: "Road",
  dashcamDriverFacing: "Driver",
};
/**
 * Links and rows here are 48 px under the touch floor only (DESIGN-SYSTEM-CONTRACT.md §9 rule 1). They were
 * written `min-h-12` unconditionally, so at a desk with a mouse every phone number and link stood 48 px tall:
 * a desk card was 164 px and a 1419 px window showed 2½ follow-ups (owner's screenshot, 2026-11-29).
 */
const touch = useTouchTargets();
</script>

<template>
  <section aria-labelledby="fu-warnings">
    <h3 id="fu-warnings" class="text-sm font-semibold text-ink">What Samsara said</h3>
    <p v-if="warningCount > 0" class="mt-1 text-sm text-ink-muted">
      {{ warningCount === 1 ? "One warning" : `${warningCount} warnings` }}, newest first.
    </p>
    <div v-for="g in warningDays" :key="g.day" class="mt-3 space-y-2">
      <h4 class="text-xs font-semibold text-ink-tertiary">{{ g.label }}</h4>
      <ol class="space-y-3">
        <li v-for="w in g.warnings" :key="w.id" class="rounded-detail ring-1 ring-edge p-3 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span class="text-sm font-medium text-ink">{{ w.label }}</span>
            <AppBadge v-if="w.stillActive" tone="caution">Still on</AppBadge>
          </div>
          <p class="text-xs text-ink-tertiary">
            {{ formatDisplayDateTime(w.happenedAt) }}<template v-if="w.endedAt && w.endedAt !== w.happenedAt"> – {{ formatDisplayDateTime(w.endedAt) }}</template>
            <template v-if="w.unitName"> · {{ w.unitName }}</template>
            <template v-if="w.driverName"> · {{ w.driverName }}</template>
            <template v-if="w.coachingState"> · Samsara: {{ coachingLabel(w.coachingState) }}</template>
          </p>
          <div class="flex flex-wrap items-center gap-3">
            <a v-if="w.samsaraUrl" :href="w.samsaraUrl" target="_blank" rel="noopener noreferrer" :class="{ 'min-h-12': touch }" class="inline-flex items-center gap-1 text-sm text-link hover:text-link-hover">Open in Samsara <AppLinkArrow external /></a>
            <AppButton v-if="w.videoEventId && !videos[w.id]" variant="secondary" size="sm" :disabled="video.isPending.value" @click="playVideo(w)">Play video</AppButton>
          </div>
          <FollowUpRouteMap v-if="w.routeMap" :follow-up-id="followUpId" :warning-id="w.id" />
          <template v-if="videos[w.id]">
            <AppCallout v-if="videos[w.id]!.restricted" tone="info">
              Samsara keeps crash video restricted. Open it in Samsara to watch it.
            </AppCallout>
            <template v-else>
              <p v-if="clipsOf(w.id).length === 0" class="text-xs text-ink-tertiary">Samsara has no video for this event.</p>
              <figure v-for="m in clipsOf(w.id)" :key="m.url" class="space-y-1">
                <!-- Signed link, ~8 h life, never stored (D-WD7); `media-src` admits *.samsara.com. -->
                <!-- A workaround, labelled: Samsara's dashcam clips carry no sound and no caption track, and the API offers
                     none to attach; this exception comes out the day Samsara serves one (D-WD7). -->
                <!-- eslint-disable-next-line vuejs-accessibility/media-has-caption -->
                <video :src="m.url" controls playsinline preload="metadata" class="w-full rounded-detail bg-surface-subtle" @error="failed = { ...failed, [m.url]: true }" />
                <figcaption v-if="m.input && CAMERA[m.input]" class="text-2xs text-ink-tertiary">{{ CAMERA[m.input] }} camera</figcaption>
                <p v-if="failed[m.url]" class="text-xs text-danger-700" data-test="video-failed">
                  This clip would not play here. Open it in Samsara, or close this panel and play it again for a fresh link.
                </p>
              </figure>
            </template>
          </template>
        </li>
      </ol>
    </div>
    <AppButton v-if="!showAll && warningCount > FIRST_WARNINGS" class="mt-3" variant="secondary" size="sm" data-test="show-all-warnings" @click="showAll = true">
      Show all {{ warningCount }} warnings
    </AppButton>
    <p v-if="warningCount === 0" class="mt-3 text-sm text-ink-muted">Samsara's warnings for this follow-up are older than 90 days and no longer kept.</p>
  </section>
</template>
