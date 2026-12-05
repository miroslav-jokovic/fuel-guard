<script setup lang="ts">
import { computed, toRef } from "vue";
import { AppButton as BaseButton, useConfirm } from "@silvicom/ui";
import { OPS_SWITCH_MODE, OPS_SWITCH_POSITIONS, isModeRaise, type OpsMode, type OpsPlaybookSettingsView, type OpsSwitchPosition } from "@silvicom/shared";
import StepUpPrompt from "@/components/StepUpPrompt.vue";
import { useStepUpRetry } from "@/composables/useStepUpRetry";
import { useToastStore } from "@/stores/toast";
import { OPS_MODE_WORDS } from "./opsWords";
import { useSaveOpsSettings } from "./useOpsSettings";

/**
 * A worker's switch — Off · Shadow · On (D-ORC50) — the one control, used by the worker's own settings card and by its
 * row on the Automations card (Q-ORC36, ORC-R5b), so the kill switch behaves the same wherever it is pressed.
 *
 * Turning DOWN is one click and a confirm, never a form: it is the kill switch, and a kill switch that asks for
 * anything is not one. Turning UP is a confirm and the app's password prompt (the API's fresh sign-in,
 * `step_up_required`, through `useStepUpRetry`), and the API audits it. No evidence is computed or shown here: the
 * evidence for turning a worker on is the replay and Shadow report the owner reads (D-ORC59).
 */
const props = defineProps<{ view: OpsPlaybookSettingsView; name: string }>();
const save = useSaveOpsSettings(toRef(() => props.view.playbook.key));
const ask = useConfirm();
const toast = useToastStore();
const { stepUpFor, holdForStepUp, confirmed, cancel } = useStepUpRetry();

const mode = computed(() => props.view.settings.mode);
const position = computed(() => props.view.switch.position);

const SWITCH_VERB: Record<OpsSwitchPosition, string> = { off: "Turn off", shadow: "Shadow", on: "Turn on" };

async function flip(p: OpsSwitchPosition): Promise<void> {
  const to: OpsMode = OPS_SWITCH_MODE[p];
  const from = mode.value;
  if (to === from) return;
  const raise = isModeRaise(from, to);
  const ok = await ask({
    title: p === "off" ? `Turn off ${props.name}?` : p === "on" ? `Turn on ${props.name}?` : `Put ${props.name} in Shadow?`,
    message: raise ? `${OPS_MODE_WORDS[to].means} You will be asked for your password.` : OPS_MODE_WORDS[to].means,
    confirmLabel: SWITCH_VERB[p],
    tone: raise && p !== "on" ? undefined : "danger",
  });
  if (!ok) return;
  const send = async (): Promise<void> => {
    try {
      await save.mutateAsync({ mode: to, from });
      toast.success(`${props.name} is ${OPS_MODE_WORDS[to].label === "On" ? "on" : `in ${OPS_MODE_WORDS[to].label}`}`);
    } catch (e) {
      if (holdForStepUp(e, send)) return;
      toast.error("Could not change the switch", e instanceof Error ? e.message : undefined);
    }
  };
  await send();
}
</script>

<template>
  <div>
    <div role="group" :aria-label="`${name} switch`" class="flex flex-wrap gap-2">
      <BaseButton
        v-for="p in OPS_SWITCH_POSITIONS"
        :key="p"
        :variant="position === p ? 'primary' : p === 'off' ? 'danger' : 'secondary'"
        :aria-pressed="position === p"
        :disabled="save.isPending.value || stepUpFor !== null || position === p"
        :data-test="`ops-switch-${p}`"
        @click="flip(p)"
      >
        {{ OPS_MODE_WORDS[OPS_SWITCH_MODE[p]].label }}
      </BaseButton>
    </div>
    <div v-if="stepUpFor" class="mt-4">
      <StepUpPrompt :reason="stepUpFor" @confirmed="confirmed" @cancel="cancel" />
    </div>
  </div>
</template>
