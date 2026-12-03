<script setup lang="ts">
import { computed, ref, toRef, watch } from "vue";
import { AppButton as BaseButton, AppCallout, AppCard as BaseCard, AppFormField as FormField, AppInput as BaseInput } from "@silvicom/ui";
import { USER_ROLE_LABELS, type OpsPlaybookSettingsView, type OpsSettingsPatch } from "@silvicom/shared";
import { useToastStore } from "@/stores/toast";
import { useSaveOpsSettings } from "./useOpsSettings";

/**
 * Limits and escalation minutes (D-ORC11, Q-ORC8). A field left empty keeps the check's declared number, which
 * is shown as the placeholder, so an owner who changes nothing changes nothing. The minutes per rung are the
 * owner's to set (Q-ORC8); WHO each rung reaches is derived from the roles and is not a setting here (D-ORC22).
 *
 * The page checks only that a field is a whole number; whether the minutes fit the ladder is the API's
 * (`escalationMinutesProblem`), and its refusal is shown as said.
 */
const props = defineProps<{ view: OpsPlaybookSettingsView }>();
const save = useSaveOpsSettings(toRef(() => props.view.playbook.key));
const toast = useToastStore();

const declared = computed(() => props.view.playbook.declared);
const perDriver = ref("");
const perOrg = ref("");
const minutes = ref<string[]>([]);
function reset(): void {
  const s = props.view.settings;
  perDriver.value = s.limits?.perDriverPerDay?.toString() ?? "";
  perOrg.value = s.limits?.perOrgPerDay?.toString() ?? "";
  minutes.value = declared.value.escalation.map((r, i) => (s.escalationMinutes?.[i] ?? r.afterMin).toString());
}
watch(() => props.view.settings, reset, { immediate: true });

const whole = (s: string) => /^\d+$/.test(s.trim()) && Number(s) >= 1;
const invalid = computed(() => [perDriver.value, perOrg.value].some((v) => v.trim() !== "" && !whole(v)) || minutes.value.some((m) => !whole(m)));

function patch(): OpsSettingsPatch {
  const limits = {
    ...(perDriver.value.trim() ? { perDriverPerDay: Number(perDriver.value) } : {}),
    ...(perOrg.value.trim() ? { perOrgPerDay: Number(perOrg.value) } : {}),
  };
  const asDeclared = minutes.value.every((m, i) => Number(m) === declared.value.escalation[i]?.afterMin);
  return {
    limits: Object.keys(limits).length ? limits : null,
    ...(declared.value.escalation.length ? { escalationMinutes: asDeclared ? null : minutes.value.map(Number) } : {}),
  };
}

async function onSave(p: OpsSettingsPatch = patch(), done = "Limits and minutes saved"): Promise<void> {
  try {
    await save.mutateAsync(p);
    toast.success(done);
  } catch (e) {
    toast.error("Could not save the limits", e instanceof Error ? e.message : undefined);
  }
}
const backToDeclared = () =>
  onSave({ limits: null, ...(declared.value.escalation.length ? { escalationMinutes: null } : {}) }, "Back to the check's own limits and minutes");
</script>

<template>
  <BaseCard as="section" aria-labelledby="ops-limits-heading" data-test="ops-limits">
    <h2 id="ops-limits-heading" class="text-sm font-semibold text-ink">Limits and escalation</h2>
    <p class="mt-1 text-sm text-ink-muted">Leave a field empty to keep the check's own number, shown in it.</p>
    <form id="ops-limits-form" class="mt-4 space-y-6" @submit.prevent="onSave()">
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <FormField v-slot="field" label="Most actions per driver a day" :hint="`Now ${view.effective.limits.perDriverPerDay}.`">
          <BaseInput v-bind="field" v-model="perDriver" inputmode="numeric" :placeholder="String(declared.limits.perDriverPerDay)" data-test="ops-limit-driver" />
        </FormField>
        <FormField v-slot="field" label="Most actions for the company a day" :hint="`Now ${view.effective.limits.perOrgPerDay}.`">
          <BaseInput v-bind="field" v-model="perOrg" inputmode="numeric" :placeholder="String(declared.limits.perOrgPerDay)" data-test="ops-limit-org" />
        </FormField>
      </div>
      <div>
        <h3 class="text-sm font-semibold text-ink">Escalation</h3>
        <p v-if="!declared.escalation.length" class="mt-1 text-sm text-ink-muted">This check has no escalation ladder.</p>
        <template v-else>
          <p class="mt-1 text-sm text-ink-muted">How long an open case waits before each step reaches the next person.</p>
          <AppCallout v-if="view.effective.escalation.ignored" tone="caution" class="mt-3" data-test="ops-minutes-ignored">
            The saved minutes no longer fit this check's ladder, so its own minutes are used. Save new ones to replace them.
          </AppCallout>
          <div class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField v-for="(rung, i) in declared.escalation" :key="i" v-slot="field" :label="`Step ${i + 1}: ${USER_ROLE_LABELS[rung.toRole]}, after (minutes)`">
              <BaseInput v-bind="field" v-model="minutes[i]" inputmode="numeric" :placeholder="String(rung.afterMin)" />
            </FormField>
          </div>
        </template>
      </div>
    </form>
    <div class="mt-4 flex flex-wrap gap-2">
      <BaseButton variant="primary" type="submit" form="ops-limits-form" :disabled="invalid || save.isPending.value" data-test="ops-limits-save">
        {{ save.isPending.value ? "Saving…" : "Save limits" }}
      </BaseButton>
      <BaseButton :disabled="save.isPending.value || (view.settings.limits === null && view.settings.escalationMinutes === null)" @click="backToDeclared">
        Use the check's own
      </BaseButton>
    </div>
  </BaseCard>
</template>
