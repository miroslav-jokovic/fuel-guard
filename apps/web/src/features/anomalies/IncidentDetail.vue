<script setup lang="ts">
import { computed, toRef } from "vue";
import { AppButton as BaseButton, AppDecisionForm, QueryState, type DecisionAction } from "@silvicom/ui";
import {
  ANOMALY_DISPOSITIONS, DISPOSITION_LABELS, incidentStory,
  type AnomalyDisposition, type CardFraudIncidentTransition,
} from "@silvicom/shared";
import { formatDateTime } from "@/lib/format";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import { useCardFraudIncident, useCardFraudIncidentTransition } from "./useCardFraudIncident";

/**
 * A card used where its truck was not (CF2), opened from the fuel queue (F02-F04 chunk 8c3).
 *
 * What happened first, in plain sentences (`incidentStory`); then each attempt with its time; then the
 * actions, which work exactly as a fill case's do (`AnomalyDetail`): pick a verdict, write a note, resolve
 * or dismiss; reopen a closed one. Only a person who manages fuel sees the actions (Q-F11 (a)), the same
 * rule the API enforces.
 */
const props = defineProps<{ id: string }>();
const emit = defineEmits<{ changed: [] }>();

const session = useSessionStore();
const toast = useToastStore();
const { data: incident, isLoading, isError, error, isFetching, refetch } = useCardFraudIncident(toRef(props, "id"));
const transition = useCardFraudIncidentTransition();

const story = computed(() => (incident.value ? incidentStory(incident.value) : []));
const isOpen = computed(() => incident.value?.status === "open" || incident.value?.status === "investigating");
const canAct = computed(() => session.can("fuel"));

const verdicts = ANOMALY_DISPOSITIONS.map((d) => ({ value: d, label: DISPOSITION_LABELS[d] }));

const STEP_WORDS = { opened: "First try", escalated: "Got worse", new_place: "New place" } as const;
const SOURCE_WORDS = { decline: "Declined", fill: "Fuel taken" } as const;

type Move = CardFraudIncidentTransition["status"];
/** As a fill case's (AppDecisionForm): closing needs a verdict and a note, investigating neither. */
const CLOSE_NOTE = "Write what you found — it is needed to close an incident.";
const actions = computed<DecisionAction<Move>[]>(() => [
  ...(incident.value?.status === "open" ? [{ value: "investigating" as const, label: "Start investigating" }] : []),
  { value: "resolved", label: "Resolve", needsOutcome: true, noteRequired: CLOSE_NOTE },
  { value: "dismissed", label: "Dismiss", needsOutcome: true, noteRequired: CLOSE_NOTE },
]);

async function move(status: Move, decision?: { outcome: AnomalyDisposition | null; note: string }): Promise<boolean> {
  const d = incident.value;
  if (!d) return false;
  const closing = status !== "investigating";
  try {
    await transition.mutateAsync({
      id: d.id,
      status,
      version: d.version,
      note: decision?.note || undefined,
      disposition: closing ? decision?.outcome ?? undefined : undefined,
    });
    toast.success(status === "investigating" ? "Incident is being investigated" : "Incident closed");
    emit("changed");
    return true;
  } catch (e) {
    toast.error("Could not update the incident", e instanceof Error ? e.message : undefined);
    return false;
  }
}
const decide = ({ action, outcome, note }: { action: Move; outcome: AnomalyDisposition | null; note: string }) => move(action, { outcome, note });
</script>

<template>
  <div class="space-y-6">
    <!-- The incident is the whole drawer body, so its failure is the block form with a Retry (D-US5). -->
    <QueryState
      :loading="isLoading"
      :error="isError ? error : null"
      :retrying="isFetching"
      loading-text="Loading the incident…"
      error-text="Could not load the incident."
      @retry="refetch()"
    >
    <template v-if="incident">
      <div class="space-y-1.5">
        <span :class="[BADGE_BASE, toneClass(incident.level === 'escalated' ? 'danger' : 'warning')]">
          {{ incident.level === "escalated" ? "Escalated" : "Alert" }}
        </span>
        <p v-for="line in story" :key="line" class="text-sm text-ink">{{ line }}</p>
      </div>

      <div class="space-y-2">
        <p class="text-xs font-medium text-ink-muted">Attempts</p>
        <ul class="divide-y divide-edge rounded-surface ring-1 ring-edge">
          <li v-for="a in incident.attempts" :key="a.attemptedAt + a.source" class="flex items-center justify-between gap-3 px-3 py-2 text-sm">
            <span class="text-ink-secondary">{{ formatDateTime(a.attemptedAt) }}</span>
            <span class="text-ink">{{ SOURCE_WORDS[a.source] }}<span v-if="a.step" class="text-ink-muted"> · {{ STEP_WORDS[a.step] }}</span></span>
          </li>
        </ul>
      </div>

      <section v-if="isOpen && canAct" aria-labelledby="incident-decide" class="space-y-3 border-t border-edge pt-5">
        <h3 id="incident-decide" class="text-sm font-semibold text-ink">Decide</h3>
        <AppDecisionForm
          :key="incident.id"
          :actions="actions"
          :outcomes="verdicts"
          :save="decide"
          :busy="transition.isPending.value"
          outcome-label="Verdict"
          note-placeholder="What you found"
        />
      </section>

      <div v-else-if="!isOpen" class="space-y-2 border-t border-edge pt-4 text-sm text-ink-muted">
        <p>
          Closed<span v-if="incident.disposition">: {{ DISPOSITION_LABELS[incident.disposition] }}</span>
          <span v-if="incident.resolutionNote"> — {{ incident.resolutionNote }}</span>
        </p>
        <BaseButton v-if="canAct" size="sm" variant="secondary" :disabled="transition.isPending.value" @click="move('investigating')">
          Reopen
        </BaseButton>
      </div>
      <!-- What the page puts under the incident (Fuel problems: its Chat card, CH11), handed the incident it
           read, so the page needs no second read and no feature reaches into another. -->
      <slot :incident="incident" />
    </template>
    </QueryState>
  </div>
</template>
