<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { MAIL_GATEWAY_PURPOSES, MAIL_GATEWAY_PURPOSE_LABELS, mailReadingSetSchema, type MailGatewayPurpose, type MailReadingAdded } from "@silvicom/shared";
import { AppButton, AppCheckbox, AppFormField, AppInput, AppSelect, type SelectOption } from "@silvicom/ui";
import SlideOver from "@/components/SlideOver.vue";
import { useToastStore } from "@/stores/toast";
import { useSetListedMailbox } from "./useBrokerMail";

/**
 * Add a mailbox to mail reading, or change an added one (REPAIR-WORKER-PLAN RW-M2, D-RW22). The address must be a
 * company address and broker mail needs the person whose mailbox it is — the form says so first, and the database
 * repeats both (`mail_gateway_set_mailbox`, 0738), so its sentence is what the toast shows when it refuses.
 */
const props = defineProps<{ open: boolean; editing: MailReadingAdded | null; members: readonly { userId: string; name: string }[]; mailDomains: readonly string[] }>();
const emit = defineEmits<{ close: [] }>();
const save = useSetListedMailbox();
const toast = useToastStore();

const HINTS: Record<MailGatewayPurpose, string> = {
  broker_mail: "Broker emails in this mailbox show on Broker mail for the person below.",
  repair_bills: "PDF and photo attachments of new Inbox emails are read as repair bills.",
};

const mailbox = ref("");
const purposes = ref<Set<MailGatewayPurpose>>(new Set(["repair_bills"]));
const owner = ref<string | null>(null);
const errors = ref<{ mailbox?: string; purposes?: string; ownerUserId?: string }>({});
watch(() => [props.open, props.editing] as const, ([open, e]) => {
  if (!open) return;
  mailbox.value = e?.mailbox ?? "";
  purposes.value = new Set(e?.purposes ?? ["repair_bills"]);
  owner.value = e?.ownerUserId ?? null;
  errors.value = {};
}, { immediate: true });

const ownerOptions = computed<SelectOption[]>(() => [{ value: null, label: "Nobody" }, ...props.members.map((m) => ({ value: m.userId, label: m.name }))]);
function toggle(p: MailGatewayPurpose, on: boolean) {
  const next = new Set(purposes.value);
  if (on) next.add(p);
  else next.delete(p);
  purposes.value = next;
}

async function onSave() {
  const parsed = mailReadingSetSchema.safeParse({ mailbox: mailbox.value, purposes: [...purposes.value], ownerUserId: owner.value });
  errors.value = {};
  if (!parsed.success) {
    for (const i of parsed.error.issues) errors.value = { ...errors.value, [String(i.path[0])]: i.message };
    return;
  }
  try {
    await save.mutateAsync(parsed.data);
    toast.success(props.editing ? `${parsed.data.mailbox} saved` : `${parsed.data.mailbox} added to mail reading`);
    emit("close");
  } catch (e) {
    toast.error("Could not save the mailbox", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <SlideOver
    :open="open"
    :title="editing ? `Change ${editing.mailbox}` : 'Add a mailbox'"
    description="A company mailbox the mail gateway reads besides the dispatchers' own. IT must also add it to the mail group before Microsoft lets it be read."
    @close="emit('close')"
  >
    <form id="mr-add-form" class="space-y-5" @submit.prevent="onSave">
      <AppFormField v-slot="{ id }" label="Mailbox" :error="errors.mailbox" :hint="mailDomains.length ? `An address at ${mailDomains.join(' or ')}` : undefined">
        <AppInput :id="id" v-model="mailbox" type="email" autocomplete="off" :disabled="editing !== null" :invalid="Boolean(errors.mailbox)" data-test="mr-mailbox" />
      </AppFormField>
      <fieldset>
        <legend class="text-sm font-medium text-ink">Read for</legend>
        <div class="mt-2 space-y-3">
          <div v-for="p in MAIL_GATEWAY_PURPOSES" :key="p">
            <AppCheckbox :model-value="purposes.has(p)" :data-test="`mr-purpose-${p}`" @update:model-value="(v: boolean) => toggle(p, v)">
              {{ MAIL_GATEWAY_PURPOSE_LABELS[p] }}
            </AppCheckbox>
            <p class="ml-7 text-xs text-ink-tertiary">{{ HINTS[p] }}</p>
          </div>
        </div>
        <p v-if="errors.purposes" class="mt-1 text-sm text-danger-700" role="alert">{{ errors.purposes }}</p>
      </fieldset>
      <AppFormField v-slot="{ id }" label="Whose mailbox" :error="errors.ownerUserId" hint="Needed for broker mail; optional for repair bills.">
        <AppSelect :id="id" v-model="owner" :options="ownerOptions" placeholder="Nobody" :invalid="Boolean(errors.ownerUserId)" data-test="mr-owner" />
      </AppFormField>
    </form>
    <template #footer>
      <div class="flex justify-end gap-3">
        <AppButton variant="secondary" @click="emit('close')">Cancel</AppButton>
        <AppButton variant="primary" type="submit" form="mr-add-form" :disabled="save.isPending.value" data-test="mr-save">
          {{ save.isPending.value ? "Saving…" : editing ? "Save" : "Add mailbox" }}
        </AppButton>
      </div>
    </template>
  </SlideOver>
</template>
