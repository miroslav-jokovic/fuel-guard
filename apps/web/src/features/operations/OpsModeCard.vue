<script setup lang="ts">
import { computed } from "vue";
import { AppCallout, AppCard as BaseCard, AppFormField as FormField, AppSegmentedControl, AppSelect, FactList, useConfirm, type Fact } from "@silvicom/ui";
import { OPS_MODES, OPS_SWITCH_POSITIONS, OPS_SWITCH_MODE, formatDisplayDate, type OpsMode, type OpsPlaybookSettingsView, type OpsSwitchPosition } from "@silvicom/shared";
import SettingsSection from "@/components/ui/SettingsSection.vue";
import { useToastStore } from "@/stores/toast";
import OpsSwitchHost from "./OpsSwitchHost.vue";
import { OPS_MODE_WORDS, playbookName, shadowDaysWords } from "./opsWords";
import { useSetOpsCap } from "./useOpsSettings";
import { useOpsSwitch } from "./useOpsSwitch";

/**
 * A worker's switch — Off · Shadow · On (D-ORC50) — first on its page, with its Shadow days of the 3 needed before On
 * beside it (ORC-I2, owner 12-05: "seen first"), then what it actually runs as, the org's cap and the platform switch.
 * The switch is the standard segmented control (`AppSegmentedControl`); choosing a position asks through
 * `useOpsSwitch` — the confirm, and for a raise the password — and the control shows the SAVED position until the API
 * answers, so a cancelled confirm leaves it where it was. The global switch is shown and never changed here: it is a
 * console act for every carrier at once (0700), not an org's.
 */
const props = defineProps<{ view: OpsPlaybookSettingsView }>();
const setCap = useSetOpsCap();
const ask = useConfirm();
const toast = useToastStore();
const switcher = useOpsSwitch();

const name = computed(() => playbookName(props.view.playbook.key));
const mode = computed(() => props.view.settings.mode);
const positions = OPS_SWITCH_POSITIONS.map((p) => ({ value: p, label: OPS_MODE_WORDS[OPS_SWITCH_MODE[p]].label }));

const shadowDays = computed(() => {
  const d = props.view.shadowDays;
  if (!d) return null;
  if (d.wrongFactOn) return `Restarted — wrong fact on ${formatDisplayDate(d.wrongFactOn)}`;
  return d.since === null ? shadowDaysWords(d) : `${shadowDaysWords(d)} since ${formatDisplayDate(d.since)}`;
});
const facts = computed<Fact[]>(() => [
  ...(shadowDays.value ? [{ key: "shadow", label: "Shadow days", value: shadowDays.value }] : []),
  { key: "effective", label: "Runs as", value: OPS_MODE_WORDS[props.view.effective.mode].label },
  { key: "cap", label: "Company cap", value: props.view.orgCap ? OPS_MODE_WORDS[props.view.orgCap].label : "No cap" },
  { key: "global", label: "Every company", value: props.view.global.disabled ? "Switched off" : "On" },
  { key: "version", label: "Version", value: props.view.playbook.version, numeric: true },
]);

// No cap row means `act` (0701): the first cap is recorded as a change from act.
const capFrom = computed<OpsMode>(() => props.view.orgCap ?? "act");
const capOptions = OPS_MODES.map((m) => ({ value: m, label: m === "act" ? "No cap" : `At most ${OPS_MODE_WORDS[m].label}` }));

async function changeCap(v: unknown): Promise<void> {
  const to = String(v) as OpsMode;
  if (to === capFrom.value) return;
  const ok = await ask({
    title: to === "act" ? "Remove the company cap?" : `Cap every automatic check at ${OPS_MODE_WORDS[to].label}?`,
    message:
      to === "act"
        ? "Each check then runs in its own mode again. Nothing is promoted by this."
        : "Every check above this mode runs at this mode until the cap is changed. Each check keeps its own mode.",
    confirmLabel: to === "act" ? "Remove the cap" : "Set the cap",
  });
  if (!ok) return;
  try {
    await setCap.mutateAsync({ mode: to, from: capFrom.value });
    toast.success(to === "act" ? "The company cap is removed" : `Every check is capped at ${OPS_MODE_WORDS[to].label}`);
  } catch (e) {
    toast.error("Could not change the cap", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <SettingsSection title="Switch" :description="OPS_MODE_WORDS[mode].means" data-test="ops-mode">
    <AppCallout v-if="view.global.disabled" tone="danger" data-test="ops-global-off">
      Automatic checks are switched off for every company{{ view.global.reason ? `: ${view.global.reason}` : "" }}. Nothing runs until it is switched back on.
    </AppCallout>
    <BaseCard as="div" class="space-y-4">
      <AppSegmentedControl
        :model-value="view.switch.position ?? ''"
        :options="positions"
        :label="`${name} switch`"
        :disabled="switcher.pending.value || switcher.stepUpFor.value !== null"
        data-test="ops-switch"
        @update:model-value="switcher.flip(view, name, $event as OpsSwitchPosition)"
      />
      <FactList :facts="facts" :columns="3" />
      <FormField v-slot="field" label="Company cap, over every check" class="max-w-xs">
        <AppSelect v-bind="field" :model-value="capFrom" :options="capOptions" :disabled="setCap.isPending.value" @update:model-value="changeCap" />
      </FormField>
    </BaseCard>
    <OpsSwitchHost :switcher="switcher" />
  </SettingsSection>
</template>
