<script setup lang="ts">
import { computed, ref } from "vue";
import { AppBadge, AppButton, AppCallout, AppFormField, AppInput } from "@silvicom/ui";
import { driverEmailProblem, driverEmailProblemText, type DriverDetail } from "@silvicom/shared";
import { useUpdateDriverProfile } from "@/composables/useDrivers";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import { describeDriverEdit } from "@/lib/format";
import EmailText from "./EmailText.vue";

/**
 * The driver's email: what it is, who wrote it, and whether it can be trusted to arrive (D-ORC114/115).
 *
 * The carrier keeps emails in McLeod's Spouse Name field, which holds 28 characters, so some arrive cut
 * off ("…@gmail.co"). The consent form and a unit's papers go by email, so the office has to see the
 * address and be able to fix it here. Until 0724 an email edit was overwritten by the next McLeod sweep;
 * now it claims THIS FIELD only (`email_source = 'manual'`), and McLeod keeps the rest of the row.
 *
 * Not one of `DRIVER_INLINE_EDITABLE`: McLeod writes this field, so saving it is an edit that claims
 * something. Like the roster drawer for name and phone, it says so before the Save and afterwards.
 * Clearing the address hands it back to McLeod.
 */
const props = defineProps<{ driver: DriverDetail }>();

const session = useSessionStore();
const toast = useToastStore();
const save = useUpdateDriverProfile();

const problem = computed(() => driverEmailProblem(props.driver.email, props.driver.email_source));
const cutOff = computed(() => problem.value !== null && problem.value.kind !== "missing");
const SOURCE: Record<"mcleod" | "manual", string> = { mcleod: "From McLeod", manual: "Typed in 360" };

const editing = ref(false);
const typed = ref("");
const saving = ref(false);
const typedProblem = computed(() => {
  const p = typed.value.trim() ? driverEmailProblem(typed.value, "manual") : null;
  return p ? driverEmailProblemText(p) : null;
});

function start(): void {
  typed.value = props.driver.email ?? "";
  editing.value = true;
}

async function onSave(): Promise<void> {
  saving.value = true;
  try {
    const result = await save.mutateAsync({ id: props.driver.id, input: { email: typed.value.trim() || null } });
    toast.success("Email saved", describeDriverEdit(result) ?? undefined);
    editing.value = false;
  } catch (e) {
    toast.error("Could not save", e instanceof Error ? e.message : undefined);
  }
  saving.value = false;
}
</script>

<!-- A row like the card's others (title, value, its action on the right), divided from the fields below it. In
     edit mode the field takes the row's place, so the address and the "Email" label each appear once. The
     warning says "Looks cut off" itself, so no badge repeats it. -->
<template>
  <div class="mb-4 space-y-3 border-b border-edge-subtle pb-4" data-test="driver-email">
    <div v-if="!editing" class="flex items-start justify-between gap-4">
      <div class="min-w-0">
        <p class="text-sm font-medium text-ink">Email</p>
        <p class="mt-1 flex flex-wrap items-center gap-2 text-sm">
          <EmailText v-if="props.driver.email" :email="props.driver.email" class="text-ink" data-test="driver-email-value" />
          <span v-else class="text-ink-tertiary">No email on file</span>
          <AppBadge v-if="props.driver.email && props.driver.email_source" tone="neutral" data-test="driver-email-source">
            {{ SOURCE[props.driver.email_source] }}
          </AppBadge>
        </p>
      </div>
      <AppButton v-if="session.can('roster')" variant="secondary" data-test="driver-email-edit" @click="start">
        {{ props.driver.email ? "Correct" : "Add email" }}
      </AppButton>
    </div>

    <AppCallout v-if="!editing && cutOff && problem" tone="warning" data-test="driver-email-problem">
      {{ driverEmailProblemText(problem) }} Fix it before a consent form or papers go to it.
    </AppCallout>

    <div v-if="editing" class="space-y-2">
      <AppFormField v-slot="{ id }" label="Email" :error="typedProblem ?? undefined">
        <AppInput :id="id" v-model="typed" type="email" autocomplete="off" data-test="driver-email-input" />
      </AppFormField>
      <p class="text-xs text-ink-muted">Saved here, McLeod stops changing it. Clear it to let McLeod fill it again.</p>
      <div class="flex justify-end gap-2">
        <AppButton variant="ghost" @click="editing = false">Cancel</AppButton>
        <AppButton variant="primary" :disabled="saving || Boolean(typedProblem)" data-test="driver-email-save" @click="onSave">
          {{ saving ? "Saving…" : "Save email" }}
        </AppButton>
      </div>
    </div>
  </div>
</template>
