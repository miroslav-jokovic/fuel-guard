<script setup lang="ts">
import { ref } from "vue";
import { AppSwitch } from "@silvicom/ui";
import type { DriverDetail } from "@silvicom/shared";
import { useUpdateDriverProfile } from "@/composables/useDrivers";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";

/**
 * "This is a shared login, not a person" (WARNING-DESK-V2-PLAN Q-WD17, 0667). Shop staff drive on one
 * Samsara login ("Mechanic On The Road"); its warnings would otherwise put a call to nobody on the
 * follow-up desk. The roster answers which record is not a person, so the desk never keeps a name list.
 *
 * Shown to a roster manager only — the API refuses anybody else (it silences the desk for the record,
 * so it is the fleet's call, not a recruiter's), and the change is audited like the lifecycle fields.
 * A switch rather than a form field: it saves on its own, so it cannot ride along unnoticed with an
 * edit to the alternate phone.
 */
const props = defineProps<{ driver: DriverDetail }>();

const session = useSessionStore();
const toast = useToastStore();
const save = useUpdateDriverProfile();
const saving = ref(false);

async function onToggle(next: boolean): Promise<void> {
  saving.value = true;
  try {
    await save.mutateAsync({ id: props.driver.id, input: { is_shared_login: next } });
    toast.success(next ? "Marked as a shared login" : "Marked as a person", next ? "The follow-up desk opens no new line for it." : undefined);
  } catch (e) {
    toast.error("Could not save", e instanceof Error ? e.message : undefined);
  }
  saving.value = false;
}
</script>

<template>
  <div v-if="session.can('roster')" class="flex items-start justify-between gap-4 border-t border-edge-subtle pt-4" data-test="shared-login">
    <div>
      <p id="shared-login-label" class="text-sm font-medium text-ink">Shared login, not a person</p>
      <p class="text-xs text-ink-tertiary">For a login several people drive on, like "Mechanic On The Road". Follow-ups opens no new line for it.</p>
    </div>
    <AppSwitch
      :model-value="props.driver.is_shared_login"
      :disabled="saving"
      label="Shared login, not a person"
      @update:model-value="onToggle"
    />
  </div>
</template>
