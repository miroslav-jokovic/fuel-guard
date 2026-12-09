<script setup lang="ts">
import { ref } from "vue";
import { BROKER_MAIL_REASON_LABELS, MAIL_GATEWAY_PURPOSE_LABELS, formatDisplayDateTime, type MailReadingAdded } from "@silvicom/shared";
import { AppBadge, AppButton, DataTable, type DataTableColumn } from "@silvicom/ui";
import type { BadgeTone } from "@/lib/badges";
import { useToastStore } from "@/stores/toast";
import MailReadingAddDrawer from "./MailReadingAddDrawer.vue";
import { useRemoveListedMailbox } from "./useBrokerMail";

/**
 * Settings › Mail reading's second list (REPAIR-WORKER-PLAN RW-M2, D-RW22): the company mailboxes an admin added —
 * maintenance's repair-bill mailbox, or a shared address read for broker mail — with what each is read for and
 * what Microsoft last said about it. The dispatchers' own mailboxes are the list above; they are derived, never
 * added here. Adding a mailbox here is half of it: IT adds it to the mail group, or Microsoft refuses it.
 */
const props = defineProps<{ added: MailReadingAdded[]; members: readonly { userId: string; name: string }[]; mailDomains: readonly string[]; configured: boolean }>();
const remove = useRemoveListedMailbox();
const toast = useToastStore();
const drawer = ref<{ editing: MailReadingAdded | null } | null>(null);

/** One mailbox's Graph state in the words an admin acts on — the gateway's same four states as the dispatchers'. */
function status(m: MailReadingAdded): { tone: BadgeTone; text: string; hint: string | null } {
  // 0741 (D-BMR16): only the owner adds a mailbox to the approved list (`db-login.sh approve`), never this page.
  if (m.notApproved) return { tone: "caution", text: "Not read", hint: `${BROKER_MAIL_REASON_LABELS.not_approved}.` };
  if (m.readFor.length === 0) return { tone: "caution", text: "Not read", hint: "Broker mail needs its owner, who is no longer an active member." };
  if (m.state === "connected") return { tone: "success", text: "Read", hint: m.lastReadAt ? `last read ${formatDisplayDateTime(m.lastReadAt)}` : null };
  if (m.state === "not_connected") return { tone: "caution", text: "Not connected", hint: `Ask IT to add ${m.mailbox} to the mail group.` };
  if (m.state === "over_quota") return { tone: "warning", text: "Mailbox full", hint: "Outlook refuses new reads until the mailbox has room." };
  return { tone: "neutral", text: "Not read yet", hint: "Read on the next run after mail reading is switched on." };
}
const readFor = (m: MailReadingAdded) => m.purposes.map((p) => MAIL_GATEWAY_PURPOSE_LABELS[p]).join(", ");

async function onRemove(m: MailReadingAdded) {
  try {
    await remove.mutateAsync(m.mailbox);
    toast.success(`${m.mailbox} is no longer read`, "Ask IT to take it out of the mail group too.");
  } catch (e) {
    toast.error("Could not remove the mailbox", e instanceof Error ? e.message : undefined);
  }
}

// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28). Graph's word
// with its hint is the row's one sentence; on the top line it pushed Change and Remove off a 390 px card. What it is
// read for and whose it is sit behind the card's disclosure, as the dispatchers' backups do.
const columns: DataTableColumn[] = [
  { key: "mailbox", label: "Mailbox", card: "title" },
  { key: "purposes", label: "Read for", card: "detail" },
  { key: "owner", label: "Whose", card: "detail" },
  { key: "status", label: "Outlook", card: "sentence" },
  { key: "act", label: "", align: "right", card: "status" },
];
const rowOf = (r: unknown) => r as MailReadingAdded;
</script>

<template>
  <section aria-labelledby="mr-added" class="space-y-3">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h2 id="mr-added" class="text-lg font-semibold text-ink">Other mailboxes</h2>
        <p class="text-sm text-ink-muted">Company mailboxes read besides the dispatchers' own, such as maintenance's mailbox for repair bills.</p>
      </div>
      <AppButton variant="secondary" :disabled="!props.configured" data-test="mr-add" @click="drawer = { editing: null }">Add a mailbox</AppButton>
    </div>
    <!-- ui-adoption: unpaged — the mailboxes an admin added, a handful at most (one planned on 2026-12-07). -->
    <DataTable :columns="columns" :rows="props.added" :row-key="(r) => rowOf(r).mailbox" empty-text="No other mailbox is read.">
      <template #cell-mailbox="{ row }"><span class="font-medium text-ink">{{ rowOf(row).mailbox }}</span></template>
      <template #cell-purposes="{ row }"><span class="text-ink-secondary">{{ readFor(rowOf(row)) }}</span></template>
      <template #cell-owner="{ row }"><span class="text-ink-secondary">{{ rowOf(row).ownerName ?? "—" }}</span></template>
      <template #cell-status="{ row }">
        <AppBadge :tone="status(rowOf(row)).tone">{{ status(rowOf(row)).text }}</AppBadge>
        <span v-if="status(rowOf(row)).hint" class="block text-xs text-ink-tertiary" data-test="mr-hint">{{ status(rowOf(row)).hint }}</span>
      </template>
      <template #cell-act="{ row }">
        <div class="flex flex-col items-end gap-1">
          <AppButton variant="link" @click="drawer = { editing: rowOf(row) }">Change</AppButton>
          <AppButton variant="link" :disabled="remove.isPending.value" @click="onRemove(rowOf(row))">Remove</AppButton>
        </div>
      </template>
    </DataTable>
    <MailReadingAddDrawer :open="drawer !== null" :editing="drawer?.editing ?? null" :members="props.members" :mail-domains="props.mailDomains" @close="drawer = null" />
  </section>
</template>
