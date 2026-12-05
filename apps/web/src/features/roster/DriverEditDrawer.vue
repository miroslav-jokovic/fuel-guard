<script setup lang="ts">
import { ref } from "vue";
import type { DriverDetail, DriverInput, DriverUpdateRequest } from "@silvicom/shared";
import { AppButton as BaseButton } from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import { useUpdateDriverProfile } from "@/composables/useDrivers";
import { describeDriverEdit } from "@/lib/format";
import { useToastStore } from "@/stores/toast";
import DriverForm from "./DriverForm.vue";

/**
 * The driver page's ONE place to edit a driver (DRIVER-PAGE-REDESIGN-PLAN D-DP6, DP5).
 *
 * The page used to edit in two places that each looked like the whole answer: an inline "Contact &
 * identifiers" form on the Overview, and a date-of-birth form inside the screening card on the file —
 * while name, phone and status were editable only from the roster's list. Three editors for one
 * record, and the owner's "confusing" (2026-12-04). Now every card on the Overview is read-only and
 * every edit is this drawer: the roster's own `DriverForm`, with its claim warning (R6a), plus the
 * contact fields and the date of birth the retired editors held.
 *
 * ── WHY IT SENDS ONLY WHAT CHANGED ──────────────────────────────────────────────────────────────
 * The PATCH refuses `status` to a reader without roster `manage` even when its value is unchanged
 * (drivers.ts — refused on the FIELD, so un-terminating is closed too). A recruiter fixing an alternate
 * phone must not trip that, and an audit row per untouched field is noise that stops an audit log
 * being read. A save that changed nothing closes the drawer without a request.
 */
const props = defineProps<{ open: boolean; driver: DriverDetail; lifecycle: boolean }>();
const emit = defineEmits<{ close: [] }>();

const toast = useToastStore();
const save = useUpdateDriverProfile();
const saving = ref(false);

const IDENTITY = ["full_name", "employee_id", "phone", "status"] as const;

async function onSubmit(input: DriverInput, more: DriverUpdateRequest | null): Promise<void> {
  const patch: Record<string, unknown> = { ...(more ?? {}) };
  for (const f of IDENTITY) {
    if (String(input[f] ?? "") !== String(props.driver[f] ?? "")) patch[f] = input[f];
  }
  if (!Object.keys(patch).length) {
    emit("close");
    return;
  }
  saving.value = true;
  try {
    const result = await save.mutateAsync({ id: props.driver.id, input: patch as DriverUpdateRequest });
    emit("close");
    // Say what the edit DID (R6a): a claim from telematics or a status change changes what the row means.
    toast.success("Driver updated", describeDriverEdit(result) ?? undefined);
  } catch (e) {
    toast.error("Could not save the driver", e instanceof Error ? e.message : undefined);
  } finally {
    saving.value = false;
  }
}
</script>

<template>
  <SlideOver :open="open" title="Edit driver" @close="emit('close')">
    <!-- Remounted per opening (`v-if`), so a cancelled draft never comes back as the next edit. -->
    <DriverForm v-if="open" :driver="driver" :detail="driver" :lifecycle="lifecycle" @submit="onSubmit" />
    <template #footer>
      <BaseButton @click="emit('close')">Cancel</BaseButton>
      <BaseButton form="driver-form" type="submit" variant="primary" :disabled="saving">
        {{ saving ? "Saving…" : "Save driver" }}
      </BaseButton>
    </template>
  </SlideOver>
</template>
