<script setup lang="ts">
import { computed } from "vue";
import { FOLLOW_UP_ACTION_LABELS, FOLLOW_UP_NOTE_REQUIRED, type FollowUpAction, type FollowUpLine } from "@silvicom/shared";
import { AppDecisionForm, type DecisionAction } from "@silvicom/ui";
import { useToastStore } from "@/stores/toast";
import { useFollowUpAction } from "./useFollowUps";
import { nextStep } from "./followUpRows";

/**
 * "Record what you did", the pinned footer of a follow-up (WARNING-DESK-V2-PLAN D-WD33, §6a). PR 2721's
 * one choice and one Save, kept — and now opened on the line's NEXT step (`nextStep`), so the usual act
 * is one tap on Save. Re-keyed on the line's version, so after a save it opens on the step after.
 *
 * In a footer, every line is screen: the note box is two rows, not three, and the sentence that closing
 * changes nothing in Samsara is the body's (`FollowUpDetailBody`), under the call script.
 */
const props = defineProps<{ line: FollowUpLine }>();
const emit = defineEmits<{ closed: [] }>();
const toast = useToastStore();
const act = useFollowUpAction();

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

const initial = computed(() => nextStep(props.line));

async function save({ action, note }: { action: FollowUpAction; note: string }): Promise<boolean> {
  const l = props.line;
  try {
    await act.mutateAsync({ id: l.id, action, note: note || null, version: l.version });
    toast.success(FOLLOW_UP_ACTION_LABELS[action]);
    if (action.startsWith("closed_")) emit("closed");
    return true;
  } catch (e) {
    toast.error("Could not save that", e instanceof Error ? e.message : undefined);
    return false;
  }
}
</script>

<template>
  <div class="w-full" data-test="decision">
    <AppDecisionForm
      :key="`${line.id}:${line.version}`"
      :actions="ACTIONS"
      :initial-action="initial"
      :save="save"
      :busy="act.isPending.value"
      :note-rows="2"
      note-placeholder="What the driver said, what the shop will do…"
    />
  </div>
</template>
