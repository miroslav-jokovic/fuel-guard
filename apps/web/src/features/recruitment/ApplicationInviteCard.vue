<script setup lang="ts">
import { computed, ref } from "vue";
import {
  AppButton as BaseButton,
  AppCard as BaseCard,
  AppInput as BaseInput,
  AppFormField as FormField,
  DataTable,
  type DataTableColumn,
} from "@silvicom/ui";
import { canResendApplicationLink } from "@silvicom/shared";
import KebabMenu from "@/components/KebabMenu.vue";
import ApplicationLinkOnce from "@/features/recruitment/ApplicationLinkOnce.vue";
import SendPartsPanel from "@/features/recruitment/SendPartsPanel.vue";
import PaperApplicationPanel from "@/features/recruitment/PaperApplicationPanel.vue";
import { BADGE_BASE, toneClass } from "@/lib/badges";
import { applicationInviteBadge } from "@/lib/badges.recruiting";
import { useSessionStore } from "@/stores/session";
import { useToastStore } from "@/stores/toast";
import {
  inviteState,
  liveApplicationInvitation,
  useApplicationInvitesQuery,
  useSendApplicationLinkAgain,
  useCreateApplicationInvite,
  type ApplicationInviteDelivery,
  useRevokeApplicationInvite,
  type ApplicationInvitation,
  useDriverApplicationQuery,
} from "@/features/recruitment/useApplicationInvites";
import { formatDate } from "@/lib/format";

/**
 * Inviting an applicant to fill in their own §391.21 application (H5b).
 *
 * ── THE LINK IS SHOWN ONCE, AND THE CARD SAYS SO ───────────────────────────────────────────────
 * The server keeps only a SHA-256, so this is the single moment the token exists anywhere but the
 * applicant's inbox. The card holds it in memory until the page is left and states plainly that it
 * cannot be shown again — a UI that quietly dropped it would leave a recruiter clicking "resend" on
 * something that has no resend.
 *
 * ⚠ That saying-so is `ApplicationLinkOnce.vue` since U1, because the applicant board now mints
 * invitations too and the promise has to be identical in both places. Do not re-inline it here.
 *
 * ── ONE LINK AT A TIME (C2e: Q-AX5, Q-AX6) ─────────────────────────────────────────────────────
 * While the applicant's current invitation can still be used, the card offers "Send the link again"
 * and NOT "Create an application link": a second invitation opens a second, EMPTY application beside
 * the one they have been filling in, which is how a lost link used to strand a finished draft. The
 * re-send replaces the current link on the same invitation. Only when the current one is revoked or
 * finished (`canResendApplicationLink`, the rule the API refuses by) does the card offer a new one.
 */
const props = defineProps<{ driverId: string; driverStatus: string }>();
/**
 * Opening one invitation's application for review (F4).
 *
 * ⚠ An EVENT rather than the drawer itself, and that is `lint:boundaries` working rather than being
 * dodged: the review drawer belongs to `features/apply` — it renders an application, in the
 * application's own vocabulary — and one feature may not import another's internals. The recruiter's
 * PAGE mounts it, and a page may import any feature. So the row says which invitation, and the page
 * says what to open.
 */
const emit = defineEmits<{ review: [invitationId: string] }>();
const driverId = computed(() => props.driverId);

const session = useSessionStore();
const toast = useToastStore();
const invitesQ = useApplicationInvitesQuery(driverId);
const create = useCreateApplicationInvite();
const again = useSendApplicationLinkAgain();
const revoke = useRevokeApplicationInvite();

/** The invitation the applicant is on now — the newest unrevoked — if its link may be sent again. */
const resendable = computed(() => {
  const current = liveApplicationInvitation(invitesQ.data.value ?? []);
  return current && canResendApplicationLink(current) ? current : null;
});

/** AS-4: the live link was made by "Add" and nothing has been sent on it yet. */
const addedOnly = computed(() => (resendable.value?.requested_parts ?? null)?.length === 0);

// SP5: the ORG'S answer (the `sections` claim), the one `requireSection("recruitment")` reads — not
// the shipped matrix, which an org's grant or narrowing of the section never reached.
const canInvite = computed(() => session.can("recruitment"));

const email = ref("");
const link = ref<string | null>(null);
const delivery = ref<ApplicationInviteDelivery | null>(null);

async function invite(): Promise<void> {
  try {
    const result = await create.mutateAsync({ driverId: driverId.value, email: email.value.trim() || null });
    link.value = result.link;
    delivery.value = result.delivery;
    email.value = "";
  } catch (e) {
    toast.error("Could not create the invitation", e instanceof Error ? e.message : undefined);
  }
}

async function sendAgain(): Promise<void> {
  try {
    const result = await again.mutateAsync({ driverId: driverId.value });
    link.value = result.link;
    delivery.value = result.delivery;
  } catch (e) {
    toast.error("Could not send the link again", e instanceof Error ? e.message : undefined);
  }
}

/** A short-lived signed URL: the bytes are somebody's §391.21 application, so the link is not one
 *  to keep. Opened rather than navigated to, so the recruiter does not lose the page they are on. */
function openApplication(): void {
  const url = applicationQ.data.value?.documentUrl;
  if (url) globalThis.open(url, "_blank", "noopener");
}

async function revokeInvite(row: ApplicationInvitation): Promise<void> {
  try {
    await revoke.mutateAsync({ id: row.id, driverId: driverId.value });
    toast.success("Invitation revoked");
  } catch (e) {
    toast.error("Could not revoke it", e instanceof Error ? e.message : undefined);
  }
}

const stateOf = (row: ApplicationInvitation) => inviteState(row, new Date());

/**
 * The submitted application, offered where the recruiter is already looking (A6).
 *
 * PSP's §0.2 lesson: a document filed only where somebody would have to go looking is a document
 * nobody reads. This is the screen where the application is asked about, so this is where the PDF is.
 */
const applicationQ = useDriverApplicationQuery(driverId);
const stateBadge = (row: ApplicationInvitation) => applicationInviteBadge(stateOf(row));

const columns: DataTableColumn[] = [
  { key: "created_at", label: "Sent", card: "meta" },
  { key: "email", label: "To", card: "title" },
  { key: "expires_at", label: "Expires", card: "figure" },
  { key: "state", label: "State", card: "status" },
];
</script>

<template>
  <div class="space-y-6">
    <BaseCard>
      <div class="flex items-start justify-between gap-4">
        <div>
          <h3 class="text-sm font-semibold text-ink">Application</h3>
          <p class="mt-1 text-sm text-ink-muted">
            The driver application is a form the applicant fills in and certifies themselves. Send them
            a link and their answers become the employment history and the record this file is built
            from.
          </p>
        </div>
      </div>

      <!-- AS-4 (D-AS1): an applicant added at the desk has a link nobody has received — "Lost the link?" would
           be false, so only the choice of what to send is offered. -->
      <SendPartsPanel v-if="canInvite && driverStatus === 'applicant' && resendable" class="mt-4" :invitation="resendable" />
      <!-- AS-5 (D-AS6): or the whole application was done in the office, on paper. -->
      <PaperApplicationPanel v-if="canInvite && driverStatus === 'applicant' && resendable" class="mt-4 border-t border-edge pt-4" :invitation="resendable" />
      <div v-if="canInvite && driverStatus === 'applicant' && resendable && !addedOnly" class="mt-4 space-y-2">
        <p class="text-sm text-ink-muted">
          Lost the link? Sending it again replaces the one sent before — that one stops working — and keeps
          everything they have done.
          <span v-if="resendable.email">It is emailed to {{ resendable.email }}.</span>
        </p>
        <BaseButton variant="primary" :disabled="again.isPending.value" @click="sendAgain">
          {{ again.isPending.value ? "Sending…" : "Send the link again" }}
        </BaseButton>
      </div>
      <!-- Not while the invitations load: "Create" flashing first is a press that opens a second link. -->
      <div v-else-if="canInvite && driverStatus === 'applicant' && !resendable && !invitesQ.isLoading.value" class="mt-4 flex flex-wrap items-end gap-3">
        <FormField v-slot="{ id }" label="Their email" hint="Optional — the link is emailed to this address. Leave it blank and you send the link yourself.">
          <BaseInput :id="id" v-model="email" type="email" placeholder="Optional" />
        </FormField>
        <BaseButton variant="primary" :disabled="create.isPending.value" @click="invite">
          {{ create.isPending.value ? "Creating…" : "Create an application link" }}
        </BaseButton>
      </div>
      <!-- ⚠ `driverStatus &&` — the sentence renders before the driver query resolves otherwise, and
           says "This driver is ." for a moment. Caught in the browser, not by a test. -->
      <p v-else-if="driverStatus && driverStatus !== 'applicant'" class="mt-4 text-sm text-ink-muted">
        This driver is {{ driverStatus }}. An application is something somebody submits before they
        are hired.
      </p>

      <ApplicationLinkOnce v-if="link" class="mt-4" :link="link" :delivery="delivery" />
    </BaseCard>

    <BaseCard v-if="applicationQ.data.value?.application">
      <div class="flex items-start justify-between gap-4">
        <div>
          <h3 class="text-sm font-semibold text-ink">Application received</h3>
          <p class="mt-1 text-sm text-ink-muted">
            Certified by {{ applicationQ.data.value.application.signed_name }} on
            {{ formatDate(applicationQ.data.value.application.certified_at) }}. The PDF carries every
            answer and every signature, with the dates this system recorded them.
          </p>
        </div>
        <BaseButton
          v-if="applicationQ.data.value.documentUrl"
          size="sm"
          @click="openApplication"
        >
          Open the application
        </BaseButton>
      </div>
    </BaseCard>

    <BaseCard padding="none">
      <!-- `cards`: this card is opened inside a step drawer, a narrow pane whose 400–450 px held a
           943 px table, Review and Revoke off the right edge (Applicants audit, 2026-12-01; D-WD31's rule). -->
      <DataTable
        embedded
        cards
        :columns="columns"
        :rows="invitesQ.data.value ?? []"
        row-key="id"
        :loading="invitesQ.isLoading.value"
        :error="invitesQ.isError.value ? 'Could not load the invitations.' : null"
        :retrying="invitesQ.isFetching.value"
        empty-text="No application link has been sent yet."
      >
        <template #cell-created_at="{ row }">{{ formatDate(row.created_at) }}</template>
        <template #cell-email="{ row }">
          <span v-if="row.email">{{ row.email }}</span>
          <span v-else class="text-ink-muted">—</span>
        </template>
        <template #cell-expires_at="{ row }">{{ formatDate(row.expires_at) }}</template>
        <template #cell-state="{ row }">
          <span :class="[BADGE_BASE, toneClass(stateBadge(row).tone)]">
            {{ stateBadge(row).label }}
          </span>
        </template>
        <template #actions="{ row }">
          <!-- Every invitation that has not been revoked, whatever state it is in. The drawer says
               what state it is in — an application still being filled in is a thing a recruiter is
               entitled to look at, and a button that appears only once it is finished is a button
               nobody finds the first time they want it. -->
          <KebabMenu v-if="!row.revoked_at" :trigger-label="`Actions for the invitation sent ${formatDate(row.created_at)}`">
            <BaseButton class="kebab-item" @click="emit('review', row.id)">Review</BaseButton>
            <BaseButton
              v-if="canInvite && stateOf(row) === 'open'"
              class="kebab-item kebab-item-danger"
              :disabled="revoke.isPending.value"
              @click="revokeInvite(row)"
            >
              Revoke
            </BaseButton>
          </KebabMenu>
        </template>
      </DataTable>
    </BaseCard>
  </div>
</template>
