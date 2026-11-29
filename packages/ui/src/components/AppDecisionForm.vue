<script setup lang="ts" generic="A extends string, V extends string">
import { computed, ref, shallowRef } from "vue";
import type { SelectValue } from "./AppSelect.vue";
import AppButton from "./AppButton.vue";
import AppFormField from "./AppFormField.vue";
import AppSelect from "./AppSelect.vue";
import AppTextarea from "./AppTextarea.vue";

/**
 * What a person decided about a record, in a drawer: one choice of what they did, the outcome when
 * that choice closes the record, a note, and ONE Save (small-screen page audit, 2026-11-28).
 *
 * ── WHY A FORM AND NOT A ROW OF BUTTONS ───────────────────────────────────────────────────────────
 * The follow-up drawer carried five action buttons plus "Save note only"; the fuel alert drawer a
 * hand-coloured "Mark as false alarm", four outcome pills and three more buttons; the card incident
 * drawer four pills and three buttons. In a 390 px drawer each wrapped into a ragged block of
 * unequal buttons, the one that mattered no larger than the rest, and the owner's audit named them
 * "looking bad". Worse, a button that both picks the action and SAVES it reads as two things: a
 * person who tapped "Close — not a problem" before writing the note got an error, not a choice.
 * A select names the choice, the outcome appears only when the choice needs one, and Save is the one
 * act — the same shape on every drawer that records a decision.
 *
 * The parent owns the write: `save` gets the choice and resolves true when it landed, which clears
 * the form. A refused save leaves everything as typed.
 */
export interface DecisionAction<T extends string = string> {
  value: T;
  label: string;
  /** Closing choices need an outcome (a verdict on the record, e.g. "Confirmed issue"). */
  needsOutcome?: boolean;
  /** The sentence shown when the note is empty and this choice needs one. Absent: the note is optional. */
  noteRequired?: string;
  /**
   * This choice's OWN second list, in place of the form's `outcomes` (WARNING-DESK-V2-PLAN C2): a close
   * asks what was done, "No answer" when to call back, "Give it to…" whom. Implies `needsOutcome`.
   */
  outcomes?: { value: string; label: string }[];
  /** The second list's label for this choice ("Call back", "Give it to", "What was done"). */
  outcomeLabel?: string;
  /** The sentence shown when this choice's second list is left empty. */
  outcomeRequired?: string;
}

const props = withDefaults(
  defineProps<{
    actions: DecisionAction<A>[];
    outcomes?: { value: V; label: string }[];
    /**
     * Saves the decision; resolves true when it landed, which clears the form. A field the parent draws in
     * `#fields` (a time it picks, a length) is the parent's to read and refuse — answer false and say why
     * beside that field.
     */
    save: (decision: { action: A; outcome: V | null; note: string }) => Promise<boolean>;
    busy?: boolean;
    actionLabel?: string;
    outcomeLabel?: string;
    outcomeHint?: string;
    notePlaceholder?: string;
    submitLabel?: string;
    /**
     * The choice the form opens on — the record's NEXT step (WARNING-DESK-V2-PLAN D-WD33): a follow-up
     * nobody has called opens on "Called the driver", one that looks fixed on "Closed — fixed", so the key
     * act is one tap on Save. Still a choice: the person can pick anything else. Re-key the form when
     * the record moves on, so it opens on the new next step.
     */
    initialAction?: A | null;
    /** Rows of the note box: 3 in a body, fewer in a pinned footer, where every line is screen. */
    noteRows?: number;
  }>(),
  {
    outcomes: () => [],
    busy: false,
    actionLabel: "What did you do?",
    outcomeLabel: "Outcome",
    outcomeHint: undefined,
    notePlaceholder: "",
    submitLabel: "Save",
    initialAction: null,
    noteRows: 3,
  },
);

/** The choice as it changes — a parent that loads something only one choice needs (a list of people) asks then. */
const emit = defineEmits<{ choose: [action: A | null] }>();

// shallowRef: a plain `ref` of a generic type unwraps it, which vue-tsc cannot check against `A`.
const action = shallowRef<A | null>(props.actions.some((a) => a.value === props.initialAction) ? props.initialAction : null);
const outcome = shallowRef<V | null>(null);
const note = ref("");
const errors = ref<{ action?: string; outcome?: string; note?: string }>({});

function setAction(v: SelectValue) {
  action.value = (v as A | null) ?? null;
  outcome.value = null;
  errors.value = {};
  emit("choose", action.value);
}
function setOutcome(v: SelectValue) {
  outcome.value = (v as V | null) ?? null;
}

const chosen = computed(() => props.actions.find((a) => a.value === action.value) ?? null);
const choiceOutcomes = computed(() => (chosen.value?.outcomes as { value: V; label: string }[] | undefined) ?? props.outcomes);
const showOutcome = computed(() => Boolean(chosen.value?.outcomes?.length || chosen.value?.needsOutcome) && choiceOutcomes.value.length > 0);

async function submit() {
  const a = chosen.value;
  const next: typeof errors.value = {};
  if (!a) next.action = "Choose what you did.";
  else {
    if (showOutcome.value && !outcome.value) next.outcome = a.outcomeRequired ?? "Choose the outcome — it is what the record is closed with.";
    if (a.noteRequired && !note.value.trim()) next.note = a.noteRequired;
  }
  errors.value = next;
  if (!a || next.outcome || next.note) return;
  const ok = await props.save({ action: a.value, outcome: showOutcome.value ? outcome.value : null, note: note.value.trim() });
  if (ok) {
    action.value = null;
    outcome.value = null;
    note.value = "";
  }
}
</script>

<template>
  <form class="space-y-3" data-decision-form novalidate @submit.prevent="submit">
    <AppFormField v-slot="field" :label="actionLabel" :error="errors.action" required>
      <AppSelect
        v-bind="field"
        :model-value="action"
        :options="actions.map((a) => ({ value: a.value, label: a.label }))"
        placeholder="Choose…"
        :invalid="Boolean(errors.action)"
        data-decision-action
        @update:model-value="setAction"
      />
    </AppFormField>
    <AppFormField v-if="showOutcome" v-slot="field" :label="chosen?.outcomeLabel ?? outcomeLabel" :hint="outcomeHint" :error="errors.outcome" required>
      <AppSelect
        v-bind="field"
        :model-value="outcome"
        :options="choiceOutcomes"
        placeholder="Choose…"
        :invalid="Boolean(errors.outcome)"
        data-decision-outcome
        @update:model-value="setOutcome"
      />
    </AppFormField>
    <!-- A field only one choice needs (a picked time, how long), drawn and checked by the parent. -->
    <slot name="fields" :action="chosen?.value ?? null" :outcome="outcome" />
    <AppFormField v-slot="field" label="Note" :error="errors.note" :required="Boolean(chosen?.noteRequired)">
      <AppTextarea v-bind="field" v-model="note" :rows="noteRows" maxlength="2000" :invalid="Boolean(errors.note)" :placeholder="notePlaceholder" />
    </AppFormField>
    <AppButton type="submit" variant="primary" class="w-full sm:w-auto" :disabled="busy" data-decision-submit>
      {{ busy ? "Saving…" : submitLabel }}
    </AppButton>
    <slot name="after" />
  </form>
</template>
