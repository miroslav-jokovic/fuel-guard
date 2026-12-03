<script setup lang="ts">
import { computed, toRef } from "vue";
import { AppButton as BaseButton, AppCallout, AppCard as BaseCard, AppFormField as FormField, AppSelect, FactList, useConfirm, type Fact } from "@silvicom/ui";
import { OPS_MODES, OPS_MODE_RANK, type OpsMode, type OpsPlaybookSettingsView } from "@silvicom/shared";
import { useToastStore } from "@/stores/toast";
import { OPS_MODE_WORDS, playbookName } from "./opsWords";
import { useSaveOpsSettings, useSetOpsCap } from "./useOpsSettings";

/**
 * A playbook's mode, what it actually runs as, the org's cap and the platform switch (D-ORC11, D-ORC28).
 *
 * LOWERING is always one click and a confirm, never a form and never evidence: it is the kill switch, and a
 * kill switch that asks for numbers is not one (D-ORC11, D-ORC34 "demotion is always allowed"). Raising is the
 * promotion card's, with its evidence. The global switch is shown and never changed here: it is a console act
 * for every carrier at once (0700), not an org's.
 */
const props = defineProps<{ view: OpsPlaybookSettingsView }>();
const key = toRef(() => props.view.playbook.key);
const save = useSaveOpsSettings(key);
const setCap = useSetOpsCap();
const ask = useConfirm();
const toast = useToastStore();

const name = computed(() => playbookName(props.view.playbook.key));
const mode = computed(() => props.view.settings.mode);
const lower = computed(() => OPS_MODES.filter((m) => OPS_MODE_RANK[m] < OPS_MODE_RANK[mode.value]).reverse());

const facts = computed<Fact[]>(() => [
  { key: "mode", label: "Mode", value: OPS_MODE_WORDS[mode.value].label },
  { key: "effective", label: "Runs as", value: OPS_MODE_WORDS[props.view.effective.mode].label },
  { key: "cap", label: "Company cap", value: props.view.orgCap ? OPS_MODE_WORDS[props.view.orgCap].label : "No cap" },
  { key: "global", label: "Every company", value: props.view.global.disabled ? "Switched off" : "On" },
  { key: "version", label: "Version", value: props.view.playbook.version, numeric: true },
]);

async function lowerTo(to: OpsMode): Promise<void> {
  const ok = await ask({
    title: to === "off" ? `Turn off ${name.value}?` : `Lower ${name.value} to ${OPS_MODE_WORDS[to].label}?`,
    message: `${OPS_MODE_WORDS[to].means} Going back up needs its evidence again.`,
    confirmLabel: to === "off" ? "Turn off" : `Lower to ${OPS_MODE_WORDS[to].label}`,
    tone: "danger",
  });
  if (!ok) return;
  try {
    await save.mutateAsync({ mode: to, from: mode.value });
    toast.success(`${name.value} is in ${OPS_MODE_WORDS[to].label}`);
  } catch (e) {
    toast.error("Could not lower the mode", e instanceof Error ? e.message : undefined);
  }
}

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
  <BaseCard as="section" aria-labelledby="ops-mode-heading" data-test="ops-mode">
    <h2 id="ops-mode-heading" class="text-sm font-semibold text-ink">Mode</h2>
    <p class="mt-1 text-sm text-ink-muted">{{ OPS_MODE_WORDS[mode].means }}</p>
    <AppCallout v-if="view.global.disabled" tone="danger" class="mt-3" data-test="ops-global-off">
      Automatic checks are switched off for every company{{ view.global.reason ? `: ${view.global.reason}` : "" }}. Nothing runs until it is switched back on.
    </AppCallout>
    <div class="mt-4">
      <FactList :facts="facts" :columns="3" />
    </div>
    <div class="mt-4 flex flex-wrap items-end gap-3">
      <BaseButton
        v-for="m in lower"
        :key="m"
        :variant="m === 'off' ? 'danger' : 'secondary'"
        :disabled="save.isPending.value"
        :data-test="`ops-lower-${m}`"
        @click="lowerTo(m)"
      >
        {{ m === "off" ? "Turn off" : `Lower to ${OPS_MODE_WORDS[m].label}` }}
      </BaseButton>
      <FormField v-slot="field" label="Company cap, over every check">
        <AppSelect v-bind="field" class="w-56" :model-value="capFrom" :options="capOptions" :disabled="setCap.isPending.value" @update:model-value="changeCap" />
      </FormField>
    </div>
  </BaseCard>
</template>
