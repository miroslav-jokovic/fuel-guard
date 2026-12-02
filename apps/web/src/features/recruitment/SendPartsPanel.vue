<script setup lang="ts">
import { computed, ref } from "vue";
import { AppButton as BaseButton, AppCheckbox } from "@silvicom/ui";
import type { OfficeSendPart } from "@silvicom/shared";
import ApplicationLinkOnce from "@/features/recruitment/ApplicationLinkOnce.vue";
import { useToastStore } from "@/stores/toast";
import type { ApplicationInvitation } from "@/features/recruitment/useApplicationInvites";
import { partChoices, sendRefusal, useSendApplicationParts, type PartsSent } from "@/features/recruitment/useSendApplicationParts";

/**
 * "Send to applicant" — choose what goes on the applicant's link (ADD-AND-SEND-PLAN.md AS-4, D-AS1, D-AS9).
 *
 * ── WHAT IT OFFERS, AND WHAT IT DOES NOT ──────────────────────────────────────────────────────
 * Part 1, the permissions, the document photos and the application form (owner 2026-12-01: "we are missing
 * in selection part an Application to select and send"). The form goes through its own act, which the API
 * calls in place of the parts' rotation, so ticking it with other parts still sends ONE link. Packet signing
 * and the orientation videos are sent from their own steps on the checklist, each with rules of its own
 * (D-AS12); they are named at the foot so nobody looks for them here.
 *
 * A part already done — on the link or in the office — cannot be ticked and says so: there is nothing to
 * ask the applicant for (D-AS7). A part already sent can be ticked again; that sends a fresh link.
 *
 * ⚠ Every send replaces the link (`resendOnInvitation`): the one sent before stops working. Said beside the
 * button, as "Send the link again" says it.
 */
const props = defineProps<{ invitation: ApplicationInvitation }>();
const toast = useToastStore();
const send = useSendApplicationParts();

const LABELS: Record<OfficeSendPart, { label: string; hint: string }> = {
  part1: { label: "Part 1", hint: "Their license, address, medical card and a selfie." },
  permissions: { label: "Permissions to read and sign", hint: "The releases for the driving record, PSP, previous employers and drug testing." },
  documents: { label: "Document photos", hint: "Photos of the papers they have: SSN card, TWIC, passport and the rest you ask for." },
  application: {
    label: "Application form",
    hint: "Their history, jobs and answers. The link also opens anything above they have not done yet.",
  },
};

const choices = computed(() => partChoices(props.invitation));
const picked = ref<OfficeSendPart[]>([]);
const result = ref<PartsSent | null>(null);
const refusal = computed(() => sendRefusal(picked.value, props.invitation));
const nothingSentYet = computed(() => (props.invitation.requested_parts ?? null)?.length === 0);

function toggle(part: OfficeSendPart, on: boolean): void {
  picked.value = on ? [...new Set([...picked.value, part])] : picked.value.filter((p) => p !== part);
}

async function submit(): Promise<void> {
  if (refusal.value) return;
  try {
    result.value = await send.mutateAsync({ driverId: props.invitation.driver_id, invitationId: props.invitation.id, parts: picked.value });
    picked.value = [];
  } catch (e) {
    toast.error("Could not send to the applicant", e instanceof Error ? e.message : undefined);
  }
}
</script>

<template>
  <div class="space-y-3" data-send-parts>
    <div>
      <h4 class="text-sm font-semibold text-ink">Send to applicant</h4>
      <p class="mt-1 text-sm text-ink-muted">
        {{ nothingSentYet ? "Nothing has been sent yet." : "Choose more to send on their link." }}
        Pick only what they still need to do — anything done in the office is left out of their link.
      </p>
    </div>
    <!-- space-y-4 and the hint pulled up: each hint sat closer to the NEXT checkbox than to its own
         (Applicants audit, 2026-12-01). -->
    <ul class="space-y-4">
      <li v-for="c in choices" :key="c.part" :data-part="c.part">
        <AppCheckbox
          :model-value="picked.includes(c.part)"
          :label="LABELS[c.part].label"
          :disabled="c.done || send.isPending.value"
          @update:model-value="(v: boolean) => toggle(c.part, v)"
        />
        <p class="-mt-1 ml-6 text-xs text-ink-muted">
          <template v-if="c.done">Done — nothing to send.</template>
          <template v-else-if="c.alreadySent">Already on their link. Sending it again sends a new link.</template>
          <template v-else>{{ LABELS[c.part].hint }}</template>
        </p>
      </li>
    </ul>
    <p v-if="picked.length > 0 && refusal" class="text-sm text-ink-secondary" role="status">{{ refusal }}</p>
    <div class="flex flex-wrap items-center gap-3">
      <BaseButton variant="primary" :disabled="Boolean(refusal) || send.isPending.value" data-send-parts-button @click="submit">
        {{ send.isPending.value ? "Sending…" : "Send" }}
      </BaseButton>
      <span class="text-xs text-ink-muted">A new link replaces the one sent before; that one stops working.</span>
    </div>
    <p class="text-xs text-ink-muted">
      Packet signing and orientation videos are sent from their own steps on the checklist.
    </p>
    <ApplicationLinkOnce v-if="result" :link="result.link" :delivery="result.delivery" open-here />
  </div>
</template>
