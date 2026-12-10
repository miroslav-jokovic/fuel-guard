<script setup lang="ts">
import { ref } from "vue";
import { formatDisplayDateTime, type FollowUpCaseBill } from "@silvicom/shared";
import { AppButton, useTouchTargets } from "@silvicom/ui";
import { openPdf } from "@/lib/documentDownload";
import { useToastStore } from "@/stores/toast";

/**
 * The shop bills handed to a `play:repair_bills` case (lane B audit B#3, MAIN ruling 2026-12-10 Q1, migration 0770):
 * one card per bill, because a second bill on the same truck that day joins the same case (D-ORC8) and must not hide
 * the first. Each says why the bills worker gave it to a person, what the reader read off it (shop, invoice number and
 * total, as printed), and opens its file. The file sits behind sign-in, so it is fetched with the session and handed to
 * the browser as a blob (`openPdf`, lib/documentDownload.ts) — a plain link would answer 401.
 */
const props = defineProps<{ followUpId: string; bills: readonly FollowUpCaseBill[] }>();

const touch = useTouchTargets();
const toast = useToastStore();
const opening = ref<string | null>(null);

function printed(b: FollowUpCaseBill): string {
  const parts = [b.vendorName, b.invoiceNumber ? `#${b.invoiceNumber}` : null, b.total].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : "Nothing read off this bill";
}

async function open(b: FollowUpCaseBill) {
  opening.value = b.id;
  try {
    await openPdf(`/api/follow-ups/${props.followUpId}/bills/${b.id}/file`);
  } catch {
    toast.error("Could not open the bill", "Try again in a moment.");
  } finally {
    opening.value = null;
  }
}
</script>

<template>
  <section v-if="bills.length" aria-labelledby="fu-bills" class="space-y-2" data-test="case-bills">
    <h3 id="fu-bills" class="text-sm font-semibold text-ink">{{ bills.length === 1 ? "The bill" : `The bills (${bills.length})` }}</h3>
    <ul class="space-y-2">
      <li v-for="b in bills" :key="b.id" class="rounded-detail ring-1 ring-edge p-3 space-y-1" data-test="case-bill">
        <p class="text-sm font-medium text-ink">{{ printed(b) }}</p>
        <p v-if="b.reason" class="text-sm text-ink-secondary" data-test="case-bill-reason">{{ b.reason }}</p>
        <p class="text-xs text-ink-tertiary">
          {{ b.fileName ?? "Unnamed file" }} · came to {{ b.mailbox }} · <span class="whitespace-nowrap">{{ formatDisplayDateTime(b.receivedAt) }}</span>
        </p>
        <AppButton
          v-if="b.hasFile"
          variant="secondary"
          size="sm"
          :class="{ 'min-h-12': touch }"
          :disabled="opening === b.id"
          data-test="case-bill-open"
          @click="open(b)"
        >{{ opening === b.id ? "Opening…" : "Open the bill" }}</AppButton>
        <p v-else class="text-xs text-ink-tertiary" data-test="case-bill-no-file">No file to open: it was not kept.</p>
      </li>
    </ul>
  </section>
</template>
