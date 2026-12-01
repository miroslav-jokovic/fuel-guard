<script setup lang="ts">
import { computed, reactive, ref } from "vue";
import ApplyDate from "@/features/apply/ApplyDate.vue";
import {
  AppButton as BaseButton,
  AppCombobox as ComboSelect,
  AppFormField as FormField,
  AppInput as BaseInput,
  AppRadioGroup,
} from "@silvicom/ui";
import { LICENCE_KINDS, jurisdictionName, jurisdictionOptions } from "@silvicom/shared";
import YesNoField from "@/features/apply/YesNoField.vue";
import { validateOtherLicence, type OtherLicence, type PartOneAnswers, type ScreenErrors } from "./partOneScreens";
import { APPLY_COPY } from "@/features/apply/strings";

/**
 * Screen 6 (§6.2): every other licence held in three years — a yes/no gate first, then an add-another
 * loop, one licence at a time. The MVR is ordered per jurisdiction from this list (D-AW3, AW7), so a
 * "Yes" with nothing added is refused rather than read as "No".
 *
 * The entry being typed lives here until "Add this licence" checks it (state, number and expiry date
 * required — Q-AW35 (a) — a duplicate refused in words before 0376's unique index could answer 23505);
 * only then does it join the answers `usePartOne` posts.
 *
 * P3 (F2c part 2): each licence's TYPE, as the paper's licence grid asks it (STATE | LICENSE NO. | TYPE
 * | EXPIRATION DATE), between the number and the date in the paper's own order. Four answers
 * (`LICENCE_KINDS`), so every packet prints the same words whatever language this page was read in.
 */
const props = defineProps<{ errors: ScreenErrors }>();
const answers = defineModel<PartOneAnswers>("answers", { required: true });
const copy = APPLY_COPY.partOne.otherLicences;
const JURISDICTIONS = jurisdictionOptions();
const KIND_OPTIONS = LICENCE_KINDS.map((k) => ({ value: k, label: copy.kindOptions[k] }));

const blankEntry = (): OtherLicence => ({ state_code: "", agency: "", licence_number: "", expires_on: "", kind: "" });
const entry = reactive(blankEntry());
const adding = ref(false);
const entryErrors = ref<ScreenErrors>({});

function add(): boolean {
  const found = validateOtherLicence(entry, answers.value);
  entryErrors.value = found;
  if (Object.keys(found).length > 0) return false;
  answers.value.others.push({ ...entry });
  Object.assign(entry, blankEntry());
  adding.value = false;
  return true;
}

/**
 * Continue with a licence typed in and not yet added (phone audit, 2026-12-01): a driver who filled every
 * box and pressed Continue was held by "Add the license, or answer No." with the only way on a secondary
 * button. The flow asks this first; a complete entry is added as "Add this license" would add it, an
 * incomplete one shows its own errors, and an untouched form is left to the screen's own check.
 */
function commitPending(): boolean {
  if (!adding.value) return true;
  const touched = Object.values(entry).some((v) => String(v).trim() !== "");
  return touched ? add() : true;
}
defineExpose({ commitPending });

/**
 * The screen's refusal, until it is answered: "Add the license, or answer No." stayed under a list that
 * already held the licence (phone audit, 2026-12-01), because the error is the flow's from the last
 * Continue. A Yes with a licence listed has answered it.
 */
const heldError = computed(() =>
  answers.value.otherHeld && answers.value.others.length > 0 ? undefined : props.errors.otherHeld,
);

function remove(i: number): void {
  answers.value.others.splice(i, 1);
}

function cancel(): void {
  Object.assign(entry, blankEntry());
  [entryErrors.value, adding.value] = [{}, false];
}
</script>

<template>
  <div class="space-y-4">
    <YesNoField v-model="answers.otherHeld" :legend="copy.question" :hint="copy.hint" :error="heldError" />

    <template v-if="answers.otherHeld">
      <div v-if="answers.others.length > 0">
        <h2 class="text-sm font-semibold text-ink">{{ copy.listHeading }}</h2>
        <ul class="mt-2 space-y-2">
          <li
            v-for="(l, i) in answers.others"
            :key="`${l.state_code}-${l.licence_number}`"
            class="flex items-center justify-between gap-3 rounded-surface bg-surface-muted p-3"
          >
            <span class="text-sm text-ink">{{ copy.entry(jurisdictionName(l.state_code) ?? l.state_code, l.licence_number, l.kind ? copy.kindOptions[l.kind] : "") }}</span>
            <BaseButton variant="ghost" @click="remove(i)">{{ copy.remove }}</BaseButton>
          </li>
        </ul>
      </div>

      <div v-if="adding" class="space-y-4 rounded-surface bg-surface-muted p-4">
        <FormField id="p1-other-state" :label="copy.state" :error="entryErrors.state_code">
          <template #default="f"><ComboSelect v-bind="f" v-model="entry.state_code" :placeholder="APPLY_COPY.placeholders.choose" :options="JURISDICTIONS" /></template>
        </FormField>
        <FormField id="p1-other-agency" :label="copy.agency" :error="entryErrors.agency">
          <template #default="f"><BaseInput v-bind="f" v-model="entry.agency" /></template>
        </FormField>
        <FormField id="p1-other-number" :label="copy.number" :error="entryErrors.licence_number">
          <template #default="f"><BaseInput v-bind="f" v-model="entry.licence_number" autocomplete="off" /></template>
        </FormField>
        <div>
          <AppRadioGroup v-model="entry.kind" :legend="copy.kind" :options="KIND_OPTIONS" />
          <p v-if="entryErrors.kind" class="mt-1 text-sm text-danger-700" role="alert">{{ entryErrors.kind }}</p>
        </div>
        <FormField id="p1-other-expires" :label="copy.expiresOn" :hint="copy.expiresOnHint" :error="entryErrors.expires_on">
          <template #default="f"><ApplyDate v-bind="f" v-model="entry.expires_on" kind="any" /></template>
        </FormField>
        <div class="flex gap-2">
          <BaseButton variant="secondary" @click="add">{{ copy.save }}</BaseButton>
          <BaseButton variant="ghost" @click="cancel">{{ copy.cancel }}</BaseButton>
        </div>
      </div>
      <BaseButton v-else variant="secondary" @click="adding = true">
        {{ answers.others.length > 0 ? copy.addAnother : copy.add }}
      </BaseButton>
    </template>
  </div>
</template>
