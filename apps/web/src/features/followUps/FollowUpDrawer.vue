<script setup lang="ts">
import { computed, ref, toRef, watch } from "vue";
import {
  FOLLOW_UP_ACTION_LABELS,
  FOLLOW_UP_CATEGORY_LABELS,
  FOLLOW_UP_NOTE_REQUIRED,
  followUpHasTruckCodes,
  formatDisplayDateTime,
  type FollowUpAction,
  type FollowUpVideo,
  type FollowUpWarning,
} from "@silvicom/shared";
import { AppBadge, AppButton, AppCallout, AppDecisionForm, AppLinkArrow, QueryState, type DecisionAction } from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import { phoneDialString, formatPhone } from "@/lib/format";
import { useToastStore } from "@/stores/toast";
import { useFollowUpAction, useFollowUpDetailQuery, useFollowUpVideo } from "./useFollowUps";
import FollowUpRouteMap from "./FollowUpRouteMap.vue";
import FollowUpTruckCodes from "./FollowUpTruckCodes.vue";
import { coachingLabel, driverLabel, problemDetail, SEVERITY_BADGE, stateBadge, unitLabel, warningsByDay } from "./followUpRows";

/**
 * One follow-up (WARNING-DESK-PLAN §4, D-WD7–D-WD9, D-WD16, D-WD18): what Samsara said, newest first and
 * grouped by day, the first ten shown and the rest one click away (a line can carry 70 warnings); the
 * video of a safety event, fetched fresh on the click and never stored; the five things a person does
 * — called, no answer, sent to shop, close fixed, close not a problem — and every one of them, by whom.
 *
 * Calls only, no texts (D-WD16, until Q-TR9). Closing here changes nothing in Samsara (D-WD8).
 */
const props = defineProps<{ id: string | null }>();
const emit = defineEmits<{ close: [] }>();
const toast = useToastStore();

const { data, isLoading, isError, error, isFetching, refetch } = useFollowUpDetailQuery(toRef(props, "id"));
const act = useFollowUpAction();
const video = useFollowUpVideo();

const videos = ref<Record<string, FollowUpVideo>>({});
/** A clip the browser could not play (an expired link, a blocked host): say so and point to Samsara. */
const failed = ref<Record<string, boolean>>({});
/** Warnings drawn before "Show all" — enough for the last day or two of a busy line. */
const FIRST_WARNINGS = 10;
const showAll = ref(false);
watch(
  () => props.id,
  () => {
    videos.value = {};
    failed.value = {};
    showAll.value = false;
  },
);

const line = computed(() => data.value?.line ?? null);
const open = computed(() => line.value !== null && line.value.status !== "closed");
const dial = computed(() => phoneDialString(line.value?.driver?.phone));
const title = computed(() => line.value?.ruleLabel ?? "Follow-up");
const warningCount = computed(() => data.value?.warnings.length ?? 0);
const warningDays = computed(() => warningsByDay((data.value?.warnings ?? []).slice(0, showAll.value ? undefined : FIRST_WARNINGS)));

/**
 * What a person did, as one choice and one Save (AppDecisionForm, small-screen audit 2026-11-28): six
 * buttons wrapped into a ragged block on a phone. The notes rule is the contract's
 * (`FOLLOW_UP_NOTE_REQUIRED`), so the form and the API cannot disagree on which choice needs one.
 */
const NOTE_SENTENCE: Partial<Record<FollowUpAction, string>> = {
  closed_not_a_problem: "Say why it is not a problem — the next person reads this.",
  note: "Write the note first.",
};
const ACTIONS: DecisionAction<FollowUpAction>[] = (
  ["called", "no_answer", "sent_to_shop", "closed_fixed", "closed_not_a_problem", "note"] as const
).map((a) => ({
  value: a,
  label: a === "note" ? "Only add a note" : FOLLOW_UP_ACTION_LABELS[a],
  noteRequired: FOLLOW_UP_NOTE_REQUIRED.includes(a) ? (NOTE_SENTENCE[a] ?? "Write a note.") : undefined,
}));

async function save({ action, note }: { action: FollowUpAction; note: string }): Promise<boolean> {
  const l = line.value;
  if (!l) return false;
  try {
    await act.mutateAsync({ id: l.id, action, note: note || null, version: l.version });
    toast.success(FOLLOW_UP_ACTION_LABELS[action]);
    if (action.startsWith("closed_")) emit("close");
    return true;
  } catch (e) {
    toast.error("Could not save that", e instanceof Error ? e.message : undefined);
    return false;
  }
}

async function copyPhone() {
  const phone = line.value?.driver?.phone;
  if (!phone) return;
  try {
    await navigator.clipboard.writeText(formatPhone(phone));
    toast.success("Phone number copied");
  } catch {
    toast.error("Could not copy", "Select the number and copy it by hand.");
  }
}

async function playVideo(w: FollowUpWarning) {
  if (!line.value || !w.videoEventId) return;
  try {
    videos.value = { ...videos.value, [w.id]: await video.mutateAsync({ id: line.value.id, eventId: w.videoEventId }) };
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

</script>

<template>
  <SlideOver :open="id !== null" :title="title" size="lg" @close="emit('close')">
    <QueryState
      :loading="isLoading"
      :error="isError ? error : null"
      :retrying="isFetching"
      loading-text="Loading the follow-up…"
      error-text="Could not load this follow-up."
      @retry="refetch()"
    >
      <div v-if="data && line" class="space-y-6">
        <section aria-labelledby="fu-who" class="space-y-2">
          <div class="flex flex-wrap items-center gap-2">
            <AppBadge :tone="stateBadge(line).tone">{{ stateBadge(line).text }}</AppBadge>
            <AppBadge v-if="SEVERITY_BADGE[line.severity]" :tone="SEVERITY_BADGE[line.severity]!.tone">{{ SEVERITY_BADGE[line.severity]!.text }}</AppBadge>
            <span class="text-xs text-ink-tertiary">{{ FOLLOW_UP_CATEGORY_LABELS[line.category] }} · {{ problemDetail(line) }}</span>
          </div>
          <h3 id="fu-who" class="text-sm font-semibold text-ink">{{ unitLabel(line) || line.subjectName }}</h3>
          <p v-if="line.driver" class="text-sm text-ink-secondary">{{ driverLabel(line) }}</p>
          <div v-if="line.driver?.phone" class="flex flex-wrap items-center gap-3">
            <a v-if="dial" :href="`tel:${dial}`" class="inline-flex min-h-12 items-center text-sm font-medium text-link hover:text-link-hover" data-test="tel">{{ formatPhone(line.driver.phone) }}</a>
            <span v-else class="text-sm text-ink-secondary">{{ line.driver.phone }}</span>
            <AppButton size="sm" variant="secondary" @click="copyPhone">Copy</AppButton>
          </div>
          <p v-else-if="line.driver" class="text-xs text-ink-tertiary">No phone number on the driver's record.</p>
          <p v-else class="text-xs text-ink-tertiary">Nobody is on this unit in Samsara right now.</p>
        </section>

        <!-- The call script (D-WD28): what to tell the driver and what to ask, read from the rule's catalogue. -->
        <section v-if="open && data.script" aria-labelledby="fu-script" class="space-y-1" data-test="script">
          <h3 id="fu-script" class="text-sm font-semibold text-ink">On the call</h3>
          <dl class="space-y-1 text-sm">
            <div><dt class="inline font-medium text-ink">Say: </dt><dd class="inline text-ink-secondary">{{ data.script.say }}</dd></div>
            <div><dt class="inline font-medium text-ink">Ask: </dt><dd class="inline text-ink-secondary">{{ data.script.ask }}</dd></div>
          </dl>
        </section>

        <section v-if="open && data.canAct" aria-labelledby="fu-act" class="space-y-3">
          <h3 id="fu-act" class="text-sm font-semibold text-ink">Record what you did</h3>
          <AppDecisionForm
            :key="line.id"
            :actions="ACTIONS"
            :save="save"
            :busy="act.isPending.value"
            note-placeholder="What the driver said, what the shop will do…"
          >
            <template #after>
              <p class="text-xs text-ink-tertiary">
                Closing here does not change Samsara: a safety event stays in Samsara's coaching list until it is coached there.
              </p>
            </template>
          </AppDecisionForm>
        </section>
        <p v-else-if="open" class="text-sm text-ink-muted">You can read this follow-up but not change it.</p>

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
                  <a v-if="w.samsaraUrl" :href="w.samsaraUrl" target="_blank" rel="noopener noreferrer" class="inline-flex min-h-12 items-center gap-1 text-sm text-link hover:text-link-hover">Open in Samsara <AppLinkArrow external /></a>
                  <AppButton v-if="w.videoEventId && !videos[w.id]" variant="secondary" size="sm" :disabled="video.isPending.value" @click="playVideo(w)">Play video</AppButton>
                </div>
                <FollowUpRouteMap v-if="w.routeMap" :follow-up-id="line.id" :warning-id="w.id" />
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

        <FollowUpTruckCodes v-if="followUpHasTruckCodes(line)" :follow-up-id="line.id" />

        <section aria-labelledby="fu-history">
          <h3 id="fu-history" class="text-sm font-semibold text-ink">History</h3>
          <p v-if="data.actions.length" class="mt-1 text-sm text-ink-muted">Who did what, newest first.</p>
          <ul v-if="data.actions.length" class="mt-3 space-y-2">
            <li v-for="a in data.actions" :key="a.id" class="text-sm">
              <span class="font-medium text-ink">{{ FOLLOW_UP_ACTION_LABELS[a.action] }}</span>
              <span class="text-ink-tertiary"> · {{ a.actorName }} · {{ formatDisplayDateTime(a.at) }}</span>
              <p v-if="a.note" class="text-ink-secondary whitespace-pre-line">{{ a.note }}</p>
            </li>
          </ul>
          <p v-else class="mt-1 text-sm text-ink-muted">Nobody has acted on this yet. First warning {{ formatDisplayDateTime(line.firstAt) }}.</p>
        </section>
      </div>
    </QueryState>
  </SlideOver>
</template>
