<script setup lang="ts">
import { computed, reactive, ref, watch } from "vue";
import {
  AppButton,
  AppCallout,
  AppDateTimeField,
  AppFormField as FormField,
  AppInput,
  AppSelect,
  AppTextarea,
  FactList,
  useConfirm,
} from "@silvicom/ui";
import {
  fieldValueToInstant,
  instantToFieldValue,
  repairWorkOrderAskedAmount,
  repairWorkOrderGaps,
  repairWorkOrderMissingFleetpalFields,
  usd2 as money,
  type RepairPriorityClass,
  type RepairVendorPlaceDto,
  type RepairWorkOrderDto,
  type RepairWorkOrderEdit,
  type RepairWorkPlace,
  type RepairWorkOrderPriority,
} from "@silvicom/shared";
import { useOrgTimezone } from "@/composables/useOrgTimezone";
import SlideOver from "@/components/SlideOver.vue";
import { useToastStore } from "@/stores/toast";
import { formatDate, formatDateTime } from "@/lib/format";
import {
  useApproveRepairWorkOrder,
  useCanApproveWorkOrders,
  useCancelRepairWorkOrder,
  useEditRepairWorkOrder,
  useNoteRepairWorkOrder,
  useRejectRepairWorkOrder,
  useSubmitRepairWorkOrder,
} from "@/features/maintenance/useRepairWorkOrders";
import RepairStorePicker from "@/features/maintenance/RepairStorePicker.vue";
import RepairComponentPicker from "@/features/maintenance/RepairComponentPicker.vue";
import {
  REPAIR_CLASS_WORDS,
  REPAIR_PRIORITY_WORDS,
  repairClassOptions,
  repairGapWords,
  repairMissingWords,
  repairPlaceLabel,
  repairPriorityOptions,
  repairSourceLabel,
  repairUnitLabel,
} from "@/features/maintenance/repairWorkOrderWords";

/**
 * One 360 repair work order waiting for approval (REPAIR-WORKER-PLAN D-RW24, RW-W2): what it is, where, for how
 * much, and who drafted it — then Approve, Edit or Reject for a holder of `maintenance.approve_work_orders`.
 *
 * ── THE FIGURE APPROVED IS THE ONE SHOWN ──────────────────────────────────────────────────────────────
 * Approving approves the larger of the estimate and the bill (0737 `approved_amount`), so that is the figure the
 * button's question names. A bill that came in above an earlier approval sends the order back (Q-RW13, 0%
 * tolerance); the callout shows both amounts so the approver sees why it is here again.
 *
 * ── EDIT IS WHERE, THE LINES AND THE ESTIMATE ─────────────────────────────────────────────────────────
 * An approver corrects what the worker read: where the work is done (our shop, or a FleetPal repair shop searched
 * through `RepairStorePicker`, W#7), a line's words or amount, a line that should not be there, the estimate. A
 * line's VMRS component is chosen in `RepairComponentPicker` (W#6, board orders-v 13): FleetPal's catalogue, searched
 * live through lane F's route and never stored (D-FP8).
 *
 * ── A DRAFT IS FINISHED HERE TOO (audit W#7, "Needs details") ──────────────────────────────────────────
 * A worker drafts with `submit: true` when its order is whole, so a draft left as a draft lacks something 0737
 * checks (`repairWorkOrderGaps`). Its drawer names what, offers Edit, and "Send for approval" once nothing is
 * missing; otherwise Cancel (the reason is optional, 0737) or a Note. When only a part is missing the callout points
 * at Edit, where each repair's part is picked.
 *
 * ── FLEETPAL'S THREE FIELDS ARE THE APPROVER'S TO CONFIRM (D-RW33, 0742) ───────────────────────────────
 * Priority, repair class and when the work began: FleetPal will not open a work order without them, and 0742
 * refuses approval while any is empty. A worker may have proposed one (a breakdown proposes Emergency), but
 * nothing defaults — so Approve stays disabled, and the callout names what is missing, until the approver has
 * set all three in Edit. The start time is typed on the carrier's clock and sent as an instant
 * (`fieldValueToInstant`, D-PREC5), because 0742 refuses a time without its offset.
 */
const props = defineProps<{ order: RepairWorkOrderDto | null }>();
const emit = defineEmits<{ close: [] }>();

const toast = useToastStore();
const ask = useConfirm();
const canApprove = useCanApproveWorkOrders();
const approve = useApproveRepairWorkOrder();
const reject = useRejectRepairWorkOrder();
const edit = useEditRepairWorkOrder();
const submit = useSubmitRepairWorkOrder();
const cancel = useCancelRepairWorkOrder();
const note = useNoteRepairWorkOrder();
const { zone } = useOrgTimezone();

type Mode = "review" | "edit" | "reject" | "cancel" | "note";
const mode = ref<Mode>("review");
const reason = ref("");
const draft = reactive({
  workPlace: null as RepairWorkPlace | null,
  store: null as RepairVendorPlaceDto | null,
  estimate: "",
  lines: [] as { componentFleetpalId: string | null; description: string; amount: string }[],
  priority: null as RepairWorkOrderPriority | null,
  repairPriorityClass: null as RepairPriorityClass | null,
  started: "",
});
const busy = ref(false);

watch(
  () => props.order?.id,
  () => {
    mode.value = "review";
    reason.value = "";
  },
);

// Reject, Cancel and Note share one text box; each starts empty.
watch(mode, () => (reason.value = ""));

const asked = computed(() => (props.order ? repairWorkOrderAskedAmount(props.order) : null));
const returned = computed(
  () => !!props.order && props.order.approvedAmount != null && props.order.bill != null && props.order.bill.amount > props.order.approvedAmount,
);

const missing = computed(() => (props.order ? repairWorkOrderMissingFleetpalFields(props.order) : []));
const isDraft = computed(() => props.order?.status === "draft");
const gaps = computed(() => (props.order && isDraft.value ? repairWorkOrderGaps(props.order) : []));
const onlyParts = computed(() => gaps.value.length > 0 && gaps.value.every((g) => g.kind === "components"));
const placeOptions = [
  { value: "vendor", label: "A FleetPal repair shop" },
  { value: "own_shop", label: "Our shop" },
];

const facts = computed(() => {
  const o = props.order;
  if (!o) return [];
  return [
    { label: "Unit", value: repairUnitLabel(o) },
    { label: "Where", value: repairPlaceLabel(o) },
    { label: "Estimate", value: money(o.estimate), numeric: true },
    { label: "Bill", value: o.bill ? `${money(o.bill.amount)} · invoice ${o.bill.invoiceNumber} · ${formatDate(o.bill.invoiceDate)}` : null },
    { label: "Priority", value: o.priority ? REPAIR_PRIORITY_WORDS[o.priority] : null },
    { label: "Repair class", value: o.repairPriorityClass ? REPAIR_CLASS_WORDS[o.repairPriorityClass] : null },
    { label: "Work began", value: o.started ? formatDateTime(o.started, undefined, zone.value) : null },
    { label: "From", value: repairSourceLabel(o) },
    { label: "Drafted", value: formatDateTime(o.createdAt) },
  ];
});

function startEdit() {
  const o = props.order;
  if (!o) return;
  draft.workPlace = o.workPlace;
  draft.store = o.vendorPlace;
  draft.estimate = o.estimate == null ? "" : String(o.estimate);
  draft.priority = o.priority;
  draft.repairPriorityClass = o.repairPriorityClass;
  draft.started = o.started ? instantToFieldValue(o.started, zone.value) : "";
  draft.lines = o.jobLines.map((l) => ({ componentFleetpalId: l.componentFleetpalId, description: l.description, amount: l.amount == null ? "" : String(l.amount) }));
  mode.value = "edit";
}

const toAmount = (s: string): number | null => (s.trim() === "" ? null : Number(s));
const startedInstant = computed(() => (draft.started.trim() === "" ? null : fieldValueToInstant(draft.started, zone.value)));
const editReady = computed(
  () =>
    draft.lines.length > 0 &&
    (draft.workPlace !== "vendor" || draft.store !== null) &&
    draft.lines.every((l) => l.description.trim() && (l.amount.trim() === "" || Number.isFinite(Number(l.amount)))) &&
    (draft.estimate.trim() === "" || Number.isFinite(Number(draft.estimate))) &&
    (draft.started.trim() === "" || startedInstant.value !== null),
);

async function run(what: () => Promise<unknown>, done: string, failed: string, close = true) {
  if (busy.value) return;
  busy.value = true;
  try {
    await what();
    toast.success(done);
    if (close) emit("close");
    else mode.value = "review";
  } catch (e) {
    toast.error(failed, e instanceof Error ? e.message : undefined);
  } finally {
    busy.value = false;
  }
}

async function onApprove() {
  const o = props.order;
  if (!o || missing.value.length > 0) return;
  const ok = await ask({
    title: `Approve ${money(asked.value)} for ${repairUnitLabel(o)}?`,
    message: "The work order is then opened in FleetPal as approved. A bill above this amount comes back to you.",
    confirmLabel: "Approve",
    tone: "primary",
  });
  if (!ok) return;
  await run(() => approve.mutateAsync({ id: o.id, version: o.version }), "Work order approved", "Could not approve the work order");
}

async function onReject() {
  const o = props.order;
  if (!o || !reason.value.trim()) return;
  await run(() => reject.mutateAsync({ id: o.id, version: o.version, reason: reason.value.trim() }), "Work order rejected", "Could not reject the work order");
}

/** Where, sent only when it changed: an unchanged place is not an edit of it. */
function placeEdit(o: RepairWorkOrderDto): Pick<RepairWorkOrderEdit, "workPlace" | "fleetpalVendorLocationId"> {
  const store = draft.workPlace === "vendor" ? (draft.store?.fleetpalId ?? null) : null;
  if (draft.workPlace === o.workPlace && store === (o.workPlace === "vendor" ? o.fleetpalVendorLocationId : null)) return {};
  return { workPlace: draft.workPlace, fleetpalVendorLocationId: store };
}

async function onSubmit() {
  const o = props.order;
  if (!o || gaps.value.length > 0) return;
  await run(() => submit.mutateAsync({ id: o.id, version: o.version }), "Sent for approval", "Could not send the work order for approval");
}

async function onCancel() {
  const o = props.order;
  if (!o) return;
  const why = reason.value.trim();
  await run(() => cancel.mutateAsync({ id: o.id, version: o.version, ...(why ? { reason: why } : {}) }), "Work order cancelled", "Could not cancel the work order");
}

async function onNote() {
  const o = props.order;
  if (!o || !reason.value.trim()) return;
  await run(() => note.mutateAsync({ id: o.id, version: o.version, note: reason.value.trim() }), "Note saved", "Could not save the note", false);
}

async function onSave() {
  const o = props.order;
  if (!o || !editReady.value) return;
  await run(
    () =>
      edit.mutateAsync({
        id: o.id,
        edit: {
          version: o.version,
          ...placeEdit(o),
          estimate: toAmount(draft.estimate),
          priority: draft.priority,
          repairPriorityClass: draft.repairPriorityClass,
          started: startedInstant.value,
          jobLines: draft.lines.map((l) => ({ componentFleetpalId: l.componentFleetpalId, description: l.description.trim(), amount: toAmount(l.amount) })),
        },
      }),
    "Work order saved",
    "Could not save the work order",
    false,
  );
}
</script>

<template>
  <SlideOver :open="!!order" size="lg" :title="order ? `Work order for ${repairUnitLabel(order)}` : 'Work order'" @close="emit('close')">
    <div v-if="order" class="space-y-6">
      <AppCallout v-if="returned" tone="warning">
        The bill of {{ money(order.bill!.amount) }} is above the {{ money(order.approvedAmount) }} approved earlier, so it needs approving again.
      </AppCallout>

      <AppCallout v-if="isDraft && gaps.length > 0" tone="info">
        To send it for approval, it still needs {{ repairGapWords(gaps) }}.
        <template v-if="onlyParts"> Pick each repair's part in Edit.</template>
      </AppCallout>

      <AppCallout v-else-if="canApprove && mode === 'review' && missing.length > 0" tone="info">
        Before approving, set the {{ repairMissingWords(missing) }} in Edit. FleetPal needs them to open the work order.
      </AppCallout>

      <section aria-labelledby="rwo-what">
        <h3 id="rwo-what" class="text-sm font-semibold text-ink">The order</h3>
        <div class="mt-3"><FactList :facts="facts" :columns="2" /></div>
      </section>

      <section v-if="mode !== 'edit'" aria-labelledby="rwo-lines">
        <h3 id="rwo-lines" class="text-sm font-semibold text-ink">Repairs</h3>
        <ul class="mt-3 divide-y divide-edge-subtle">
          <li v-for="(l, i) in order.jobLines" :key="i" class="flex items-start justify-between gap-4 py-2 text-sm">
            <span class="text-ink">{{ l.description }}</span>
            <span class="shrink-0 tabular-nums text-ink-secondary">{{ money(l.amount) }}</span>
          </li>
        </ul>
      </section>

      <form v-else id="rwo-edit" aria-labelledby="rwo-edit-heading" @submit.prevent="onSave">
        <h3 id="rwo-where" class="text-sm font-semibold text-ink">Where</h3>
        <div role="group" aria-labelledby="rwo-where" class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField v-slot="field" label="Done at">
            <AppSelect v-bind="field" v-model="draft.workPlace" :options="placeOptions" placeholder="Choose…" />
          </FormField>
          <FormField v-if="draft.workPlace === 'vendor'" v-slot="{ id }" class="sm:col-span-2" label="Repair shop" required>
            <RepairStorePicker :id="id" v-model="draft.store" />
          </FormField>
        </div>
        <h3 id="rwo-edit-heading" class="mt-6 text-sm font-semibold text-ink">Repairs</h3>
        <p class="mt-1 text-sm text-ink-muted">Correct what was read, and pick the part each repair is filed under in FleetPal.</p>
        <div class="mt-4 space-y-4">
          <div v-for="(l, i) in draft.lines" :key="i" class="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_8rem_auto] sm:items-end">
            <FormField v-slot="{ id }" :label="`Repair ${i + 1}`">
              <AppInput :id="id" v-model="l.description" />
            </FormField>
            <FormField v-slot="{ id }" label="Amount">
              <AppInput :id="id" v-model="l.amount" inputmode="decimal" />
            </FormField>
            <AppButton variant="ghost" :disabled="draft.lines.length === 1" @click="draft.lines.splice(i, 1)">Remove</AppButton>
            <FormField v-slot="{ id }" class="sm:col-span-3" :label="`Part for repair ${i + 1}`">
              <RepairComponentPicker :id="id" v-model="l.componentFleetpalId" />
            </FormField>
          </div>
          <FormField v-slot="{ id }" label="Estimate" hint="The whole order, in dollars.">
            <AppInput :id="id" v-model="draft.estimate" inputmode="decimal" />
          </FormField>
        </div>
        <h3 id="rwo-fleetpal" class="mt-6 text-sm font-semibold text-ink">For FleetPal</h3>
        <p class="mt-1 text-sm text-ink-muted">All three are needed before the order can be approved.</p>
        <div role="group" aria-labelledby="rwo-fleetpal" class="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
          <FormField v-slot="field" label="Priority" required>
            <AppSelect v-bind="field" v-model="draft.priority" :options="repairPriorityOptions()" placeholder="Choose…" />
          </FormField>
          <FormField v-slot="field" label="Repair class" required>
            <AppSelect v-bind="field" v-model="draft.repairPriorityClass" :options="repairClassOptions()" placeholder="Choose…" />
          </FormField>
          <FormField
            v-slot="field"
            class="sm:col-span-2"
            label="Work began"
            required
            :error="draft.started.trim() !== '' && startedInstant === null ? 'Not a real date and time' : undefined"
            hint="On the company's clock. A bill's work date if it prints one."
          >
            <AppDateTimeField v-bind="field" v-model="draft.started" :invalid="draft.started.trim() !== '' && startedInstant === null" />
          </FormField>
        </div>
      </form>

      <section v-if="mode === 'reject'" aria-labelledby="rwo-reject">
        <h3 id="rwo-reject" class="text-sm font-semibold text-ink">Why reject it</h3>
        <p class="mt-1 text-sm text-ink-muted">Whoever drafted it reads this. Nothing is sent to FleetPal.</p>
        <div class="mt-4">
          <FormField v-slot="{ id }" label="Reason">
            <AppTextarea :id="id" v-model="reason" :rows="3" />
          </FormField>
        </div>
      </section>

      <!-- Three actions fit a phone's footer on one line; a fourth wrapped it (design check, 390 px), so the note is
           asked for here, under what it is about. -->
      <p v-if="canApprove && isDraft && mode === 'review'" class="text-sm">
        <AppButton variant="link" :disabled="busy" @click="mode = 'note'">Leave a note</AppButton>
      </p>

      <section v-if="mode === 'cancel' || mode === 'note'" aria-labelledby="rwo-words">
        <h3 id="rwo-words" class="text-sm font-semibold text-ink">{{ mode === "cancel" ? "Cancel this draft" : "Leave a note" }}</h3>
        <p class="mt-1 text-sm text-ink-muted">
          {{ mode === "cancel" ? "Nothing is sent to FleetPal. A reason is kept with the order if you give one." : "Kept on the order's history. The order stays as it is." }}
        </p>
        <div class="mt-4">
          <FormField v-slot="{ id }" :label="mode === 'cancel' ? 'Reason (optional)' : 'Note'">
            <AppTextarea :id="id" v-model="reason" :rows="3" />
          </FormField>
        </div>
      </section>

      <p v-if="!canApprove" class="text-sm text-ink-muted">Only a person who may approve repair work orders can approve, edit or reject this one.</p>
    </div>

    <template #footer>
      <template v-if="!canApprove || !order">
        <AppButton variant="ghost" @click="emit('close')">Close</AppButton>
      </template>
      <template v-else-if="mode === 'edit'">
        <AppButton variant="ghost" :disabled="busy" @click="mode = 'review'">Cancel</AppButton>
        <AppButton form="rwo-edit" type="submit" variant="primary" :disabled="busy || !editReady">{{ busy ? "Saving…" : "Save" }}</AppButton>
      </template>
      <template v-else-if="mode === 'cancel'">
        <AppButton variant="ghost" :disabled="busy" @click="mode = 'review'">Back</AppButton>
        <AppButton variant="danger" :disabled="busy" @click="onCancel">{{ busy ? "Cancelling…" : "Cancel work order" }}</AppButton>
      </template>
      <template v-else-if="mode === 'note'">
        <AppButton variant="ghost" :disabled="busy" @click="mode = 'review'">Back</AppButton>
        <AppButton variant="primary" :disabled="busy || !reason.trim()" @click="onNote">{{ busy ? "Saving…" : "Save note" }}</AppButton>
      </template>
      <template v-else-if="isDraft">
        <AppButton variant="ghost" :disabled="busy" @click="mode = 'cancel'">Cancel order</AppButton>
        <AppButton :disabled="busy" @click="startEdit">Edit</AppButton>
        <AppButton variant="primary" :disabled="busy || gaps.length > 0" @click="onSubmit">{{ busy ? "Sending…" : "Send for approval" }}</AppButton>
      </template>
      <template v-else-if="mode === 'reject'">
        <AppButton variant="ghost" :disabled="busy" @click="mode = 'review'">Cancel</AppButton>
        <AppButton variant="danger" :disabled="busy || !reason.trim()" @click="onReject">{{ busy ? "Rejecting…" : "Reject" }}</AppButton>
      </template>
      <template v-else>
        <AppButton variant="ghost" :disabled="busy" @click="mode = 'reject'">Reject</AppButton>
        <AppButton :disabled="busy" @click="startEdit">Edit</AppButton>
        <AppButton variant="primary" :disabled="busy || missing.length > 0" @click="onApprove">{{ busy ? "Approving…" : "Approve" }}</AppButton>
      </template>
    </template>
  </SlideOver>
</template>
