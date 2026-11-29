<script setup lang="ts">
import { computed, ref } from "vue";
import {
  FOLLOW_UP_ACTION_LABELS,
  FOLLOW_UP_NOTE_REQUIRED,
  FOLLOW_UP_OUTCOME_CODE_LABELS,
  FOLLOW_UP_OUTCOME_CODES,
  FOLLOW_UP_SNOOZE_REASON_LABELS,
  FOLLOW_UP_SNOOZE_REASONS,
  fieldValueToInstant,
  type FollowUpAction,
  type FollowUpBulkActionRequest,
  type FollowUpLine,
  type FollowUpOutcomeCode,
  type FollowUpSnoozeReason,
} from "@silvicom/shared";
import { AppDateTimeField, AppDecisionForm, AppFormField, AppSelect, type DecisionAction } from "@silvicom/ui";
import { useOrgTimezone } from "@/composables/useOrgTimezone";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import { useFollowUpAction, useFollowUpAssigneesQuery, useFollowUpBulkAction } from "./useFollowUps";
import { callBackAt, CALL_BACK_OPTIONS, snoozeUntil, SNOOZE_FOR, type CallBackOption, type SnoozeFor } from "./deskViews";
import { nextStep } from "./followUpRows";

/**
 * "Record what you did" — for one line (the drawer's and the pane's pinned footer, D-WD33) or several at
 * once (a driver's lines, D-WD26; the bulk bar, D-WD30). PR 2721's one choice and one Save, opened on
 * one line's NEXT step (`nextStep`), and now carrying every act the desk records (C2):
 * - **No answer** asks when to call back (D-WD23): in 1 h, in 3 h, tomorrow 8:00 on the carrier's clock,
 *   or a picked time.
 * - **Take it** gives the line to the person saving; **Give it to…** lists who holds its screen (D-WD22).
 * - **Closed — fixed / not a problem** asks what was done, from the close's own family (D-WD24).
 * - **Snooze** asks why and for how long, at most 30 days (D-WD25); a set-aside line offers
 *   **Back on the desk** instead.
 * Several lines are one request, all saved or none, each at the version the person saw.
 */
const props = defineProps<{ lines: readonly FollowUpLine[] }>();
const emit = defineEmits<{ closed: [] }>();
const toast = useToastStore();
const session = useSessionStore();
const { zone } = useOrgTimezone();
const one = useFollowUpAction();
const many = useFollowUpBulkAction();

/** The form's choices; "take" and "give" are both `assigned`, told apart by whom. */
type Choice = Exclude<FollowUpAction, "assigned"> | "take" | "give";

const single = computed(() => (props.lines.length === 1 ? props.lines[0]! : null));
const categories = computed(() => [...new Set(props.lines.map((l) => l.category))]);
/** "Give it to…" lists ONE category's holders; lines of two categories could need two lists, so only Take it. */
const giveCategory = computed(() => (categories.value.length === 1 ? categories.value[0]! : null));
const giving = ref(false);
const assignees = useFollowUpAssigneesQuery(giveCategory, giving);
const allSnoozed = computed(() => props.lines.length > 0 && props.lines.every((l) => l.snoozed));

const codes = (family: keyof typeof FOLLOW_UP_OUTCOME_CODES) =>
  FOLLOW_UP_OUTCOME_CODES[family].map((c) => ({ value: c, label: FOLLOW_UP_OUTCOME_CODE_LABELS[c] }));

const ACTIONS = computed<DecisionAction<Choice>[]>(() => {
  const list: DecisionAction<Choice>[] = [
    { value: "called", label: FOLLOW_UP_ACTION_LABELS.called },
    { value: "no_answer", label: FOLLOW_UP_ACTION_LABELS.no_answer, outcomes: [...CALL_BACK_OPTIONS], outcomeLabel: "Call back", outcomeRequired: "Choose when to call back." },
    { value: "sent_to_shop", label: FOLLOW_UP_ACTION_LABELS.sent_to_shop },
    { value: "take", label: "Take it — it is mine" },
  ];
  if (giveCategory.value) {
    const people = (assignees.data.value?.people ?? []).map((p) => ({ value: p.id, label: p.name }));
    list.push({
      value: "give", label: "Give it to…", outcomeLabel: "Give it to", outcomeRequired: "Choose who takes it.",
      outcomes: people.length ? people : [{ value: "", label: assignees.isError.value ? "Could not load who can take it" : "Loading who can take it…" }],
    });
  }
  list.push(
    { value: "closed_fixed", label: FOLLOW_UP_ACTION_LABELS.closed_fixed, outcomes: codes("fixed"), outcomeLabel: "What was done", outcomeRequired: "Choose what was done." },
    {
      value: "closed_not_a_problem", label: FOLLOW_UP_ACTION_LABELS.closed_not_a_problem, outcomes: codes("not_a_problem"), outcomeLabel: "Why it is not a problem",
      outcomeRequired: "Choose why it is not a problem.", noteRequired: "Say why it is not a problem — the next person reads this.",
    },
    allSnoozed.value
      ? { value: "unsnoozed", label: FOLLOW_UP_ACTION_LABELS.unsnoozed }
      : {
          value: "snoozed", label: "Snooze — set it aside", outcomeLabel: "Why", outcomeRequired: "Choose why it is set aside.",
          outcomes: FOLLOW_UP_SNOOZE_REASONS.map((r) => ({ value: r, label: FOLLOW_UP_SNOOZE_REASON_LABELS[r] })),
        },
    { value: "note", label: "Only add a note", noteRequired: "Write the note first." },
  );
  // The contract's note rule is the one the API enforces; a choice it names that has no sentence gets one.
  return list.map((a) => (FOLLOW_UP_NOTE_REQUIRED.includes(a.value as FollowUpAction) && !a.noteRequired ? { ...a, noteRequired: "Write a note." } : a));
});

/** One line's next step; `nextStep` never answers `assigned`, but the type says it could — Take it is its form. */
const initial = computed<Choice | null>(() => {
  const step = single.value ? nextStep(single.value) : null;
  return step === "assigned" ? "take" : step;
});

// The fields only one choice needs.
const pickedTime = ref("");
const snoozeFor = ref<SnoozeFor>("1");
const fieldError = ref<string | null>(null);
function onChoose(action: Choice | null) {
  giving.value = action === "give";
  fieldError.value = null;
}

function request(action: Choice, outcome: string | null, note: string): Omit<FollowUpBulkActionRequest, "items"> | null {
  const base = { note: note || null };
  const now = Date.now();
  switch (action) {
    case "take":
      return session.userId ? { ...base, action: "assigned", assigneeId: session.userId } : null;
    case "give":
      return outcome ? { ...base, action: "assigned", assigneeId: outcome } : null;
    case "no_answer": {
      if (outcome !== "pick") return { ...base, action, dueAt: callBackAt(outcome as Exclude<CallBackOption, "pick">, now, zone.value) };
      const at = fieldValueToInstant(pickedTime.value, zone.value);
      if (!at || Date.parse(at) <= now) {
        fieldError.value = "Pick a time later than now.";
        return null;
      }
      return { ...base, action, dueAt: at };
    }
    case "closed_fixed":
    case "closed_not_a_problem":
      return { ...base, action, outcomeCode: outcome as FollowUpOutcomeCode };
    case "snoozed":
      return { ...base, action, snoozeReason: outcome as FollowUpSnoozeReason, snoozedUntil: snoozeUntil(snoozeFor.value, now, zone.value) };
    default:
      return { ...base, action };
  }
}

async function save({ action, outcome, note }: { action: Choice; outcome: string | null; note: string }): Promise<boolean> {
  fieldError.value = null;
  if (action === "snoozed" && outcome === "other" && !note) {
    fieldError.value = "Say why it is set aside, in the note.";
    return false;
  }
  const body = request(action, outcome, note);
  if (!body) return false;
  try {
    if (single.value) await one.mutateAsync({ id: single.value.id, version: single.value.version, ...body });
    else await many.mutateAsync({ ...body, items: props.lines.map((l) => ({ id: l.id, version: l.version })) });
    const what = action === "take" ? "Taken — it is yours" : action === "give" ? "Given" : FOLLOW_UP_ACTION_LABELS[body.action];
    toast.success(props.lines.length > 1 ? `${what} — ${props.lines.length} follow-ups` : what);
    if (body.action.startsWith("closed_") || body.action === "snoozed") emit("closed");
    return true;
  } catch (e) {
    toast.error("Could not save that", e instanceof Error ? e.message : undefined);
    return false;
  }
}

const busy = computed(() => one.isPending.value || many.isPending.value);
const formKey = computed(() => props.lines.map((l) => `${l.id}:${l.version}`).join(","));
</script>

<template>
  <div class="w-full" data-test="decision">
    <AppDecisionForm
      :key="formKey"
      :actions="ACTIONS"
      :initial-action="initial"
      :save="save"
      :busy="busy"
      :note-rows="2"
      :submit-label="lines.length > 1 ? `Save for ${lines.length}` : 'Save'"
      note-placeholder="What the driver said, what the shop will do…"
      @choose="onChoose"
    >
      <template #fields="{ action, outcome }">
        <AppFormField v-if="action === 'no_answer' && outcome === 'pick'" v-slot="field" label="Call back at" :error="fieldError ?? undefined" required>
          <AppDateTimeField v-bind="field" v-model="pickedTime" :invalid="Boolean(fieldError)" data-test="call-back-at" />
        </AppFormField>
        <AppFormField v-else-if="action === 'snoozed'" v-slot="field" label="For how long" :error="fieldError ?? undefined" required>
          <AppSelect v-bind="field" v-model="snoozeFor" :options="[...SNOOZE_FOR]" data-test="snooze-for" />
        </AppFormField>
        <p v-else-if="fieldError" class="text-sm text-danger-700">{{ fieldError }}</p>
      </template>
    </AppDecisionForm>
  </div>
</template>
