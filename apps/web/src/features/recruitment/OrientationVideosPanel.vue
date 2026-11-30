<script setup lang="ts">
import { computed, ref, toRef, watch } from "vue";
import { formatDisplayDate, formatDisplayDateTime } from "@silvicom/shared";
import { AppButton as BaseButton, AppCallout, AppCheckbox, QueryState } from "@silvicom/ui";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import {
  useApplicantOrientationVideos,
  useRecordVideosInOffice,
  useSendOrientationVideos,
} from "@/features/recruitment/useOrientationVideos";

/**
 * The orientation videos step's drawer (HW8a, 0539; HIRING-WORKFLOW-AUDIT-2026-10-31 §4.8) — it was
 * "unbuilt". The carrier's videos, each with what the applicant did with it, and "Send the videos".
 *
 * ── HONEST WORDS ──────────────────────────────────────────────────────────────────────────────
 * "Opened" means the link was pressed on the applicant's page — all a link list can know (§8.2). "Said
 * they watched" is the applicant's tick, with the name they typed. Nothing here says "watched" as a
 * measured fact.
 *
 * ── THE SEND ──────────────────────────────────────────────────────────────────────────────────
 * The application link, sent again and pointed at the videos page, by email and by text where the
 * applicant agreed to texts (`orientationVideosApplicant.ts`). The earlier link stops working, as with
 * "send the link again", and the button says that before it is pressed.
 *
 * An empty list is the state this ships in (Q-WF8 is the owner's): it says where to add the videos.
 *
 * ── WATCHED IN THE OFFICE (AS-5, D-AS3) ──────────────────────────────────────────────────────
 * Or they watched them at the desk: the office ticks which, and the row is signed in the office user's name
 * (`recorded_by`), so the line under the list says who recorded it rather than "ticked I watched these".
 */
const props = defineProps<{ driverId: string }>();
const session = useSessionStore();
const toast = useToastStore();
const canManage = computed(() => session.can("recruitment"));
const q = useApplicantOrientationVideos(toRef(props, "driverId"));
const send = useSendOrientationVideos();

const view = computed(() => q.data.value ?? null);
const statusOf = (v: { openedAt: string | null; attestedAt: string | null }): string => {
  if (v.attestedAt) return `Said they watched it · ${formatDisplayDate(v.attestedAt)}`;
  if (v.openedAt) return `Opened ${formatDisplayDate(v.openedAt)} · not ticked yet`;
  return "Not opened";
};

const TEXT_WORDS: Record<string, string> = {
  sent: "and by text",
  queued: "and by text in their morning",
  held: "— not by text: they have not agreed to texts",
  failed: "— the text could not be sent",
};

// AS-5: the videos not yet covered by any tick, preselected; the office unticks any they did not watch.
const record = useRecordVideosInOffice();
const watched = ref<string[]>([]);
const unwatched = computed(() => (view.value?.videos ?? []).filter((v) => !v.attestedAt));
watch(unwatched, (list) => (watched.value = list.map((v) => v.id)), { immediate: true });
const toggle = (id: string, on: boolean): void => {
  watched.value = on ? [...new Set([...watched.value, id])] : watched.value.filter((w) => w !== id);
};

async function recordInOffice(): Promise<void> {
  try {
    await record.mutateAsync({ driverId: props.driverId, videoIds: watched.value });
    toast.success("Videos recorded", "Recorded as watched in the office.");
  } catch (e) {
    toast.error("Could not record the videos", e instanceof Error ? e.message : undefined);
  }
}

async function sendVideos(): Promise<void> {
  try {
    const r = await send.mutateAsync(props.driverId);
    const where = r.email.sent ? `By email to ${r.email.email}` : "Not by email — there is no address to send to";
    toast.success("Videos sent", `${where} ${TEXT_WORDS[r.text.state] ?? ""}.`.replace(" .", "."));
  } catch (e) {
    toast.error("Could not send the videos", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <QueryState
    :loading="q.isPending.value"
    :error="q.isError.value ? q.error.value : null"
    error-text="Could not load the applicant's videos."
    :retrying="q.isFetching.value"
    loading-text="Loading the videos…"
    compact
    @retry="q.refetch()"
  >
    <div v-if="view" class="space-y-4" data-testid="orientation-videos-panel">
      <AppCallout v-if="view.videos.length === 0" tone="info" data-testid="no-videos">
        No orientation videos yet. Add your videos in Settings → Recruiting, then send them from here.
        <BaseButton v-if="canManage" variant="link" size="sm" to="/settings/recruiting">Open Settings → Recruiting</BaseButton>
      </AppCallout>

      <template v-else>
        <h3 class="text-sm font-semibold text-ink">Videos</h3>
        <ul class="divide-y divide-edge">
          <li v-for="v in view.videos" :key="v.id" class="flex items-start justify-between gap-4 py-2">
            <div class="min-w-0">
              <a :href="v.url" target="_blank" rel="noopener noreferrer" class="text-sm text-link hover:text-link-hover">{{ v.title }}</a>
              <p class="text-xs text-ink-muted">{{ v.required ? "Required" : "Optional" }}{{ v.minutes ? ` · ${v.minutes} min` : "" }}</p>
            </div>
            <span class="shrink-0 text-xs text-ink-secondary" :data-testid="`video-status-${v.id}`">{{ statusOf(v) }}</span>
          </li>
        </ul>

        <p v-if="view.lastAttestation" class="text-xs text-ink-secondary" data-testid="last-attestation">
          <template v-if="view.lastAttestation.inOffice">
            {{ view.lastAttestation.signerName }} recorded them as watched in the office on {{ formatDisplayDateTime(view.lastAttestation.attestedAt) }}.
          </template>
          <template v-else>
            {{ view.lastAttestation.signerName }} ticked “I watched these” on {{ formatDisplayDateTime(view.lastAttestation.attestedAt) }}.
          </template>
        </p>
        <p class="text-xs text-ink-muted" data-testid="sent-at">
          {{ view.sentAt ? `Last sent ${formatDisplayDateTime(view.sentAt)}.` : "Not sent yet." }}
        </p>

        <template v-if="canManage">
          <p v-if="!view.canSend" class="text-xs text-ink-secondary" data-testid="cannot-send">
            Send the invitation first — the videos go out on the same link.
          </p>
          <div v-else class="space-y-1">
            <BaseButton size="sm" :disabled="send.isPending.value" data-testid="send-videos" @click="sendVideos">
              {{ send.isPending.value ? "Sending…" : view.sentAt ? "Send the videos again" : "Send the videos" }}
            </BaseButton>
            <p class="text-xs text-ink-muted">
              Goes by email, and by text if they agreed to texts. It replaces their application link; the old one stops working.
            </p>
          </div>

          <div v-if="unwatched.length > 0" class="space-y-2 border-t border-edge pt-4" data-testid="watched-in-office">
            <h4 class="text-sm font-semibold text-ink">Done in the office</h4>
            <p class="text-xs text-ink-muted">Did they watch them here? Tick the ones they watched. It is recorded in your name.</p>
            <ul class="space-y-1">
              <li v-for="v in unwatched" :key="v.id">
                <AppCheckbox
                  :model-value="watched.includes(v.id)"
                  :label="v.title"
                  :disabled="record.isPending.value"
                  @update:model-value="(on: boolean) => toggle(v.id, on)"
                />
              </li>
            </ul>
            <BaseButton size="sm" :disabled="watched.length === 0 || record.isPending.value" data-testid="record-in-office" @click="recordInOffice">
              {{ record.isPending.value ? "Recording…" : "Record as watched" }}
            </BaseButton>
          </div>
        </template>
      </template>
    </div>
  </QueryState>
</template>
