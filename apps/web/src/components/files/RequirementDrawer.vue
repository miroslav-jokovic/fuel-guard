<script setup lang="ts">
import { acceptFor, DOCUMENT_CONTENT_TYPES } from "@silvicom/shared";
import { computed, reactive, ref, watch } from "vue";
import { AppIcon } from "@silvicom/ui";
import { ClipboardDocumentCheckIcon } from "@silvicom/ui/icons";
import {
  CEREMONY_OWNED_KINDS,
  DQ_KIND_LABELS,
  HAZMAT_TRAINING_TYPES,
  type CertificationCreateRequest,
  type CertificationKind,
  type ComplianceDocumentKind,
  type QualificationRecordCreateRequest,
  type QualificationRecordKind,
} from "@silvicom/shared";
import SlideOver from "@/components/SlideOver.vue";
import { AppButton as BaseButton } from "@silvicom/ui";
import { AppInput as BaseInput } from "@silvicom/ui";
import { AppDateField } from "@silvicom/ui";
import { AppCheckbox as BaseCheckbox } from "@silvicom/ui";
import { AppCombobox as ComboSelect } from "@silvicom/ui";
import { AppFormField as FormField } from "@silvicom/ui";
import FileDropzone from "@/components/ui/FileDropzone.vue";
import { useToastStore } from "@/stores/toast";
import {
  useCreateCertification,
  useCreateQualificationRecord,
  useUploadDocument,
} from "@/composables/useCompliance";
import type { FileSubject } from "./fileSubject";

/**
 * One requirement, one form (D-DQ9).
 *
 * The old drawer named a gap — "medical card, missing" — and then handed you a generic *add a
 * certification* form with a Type dropdown to re-select. The system had already answered the question
 * and still asked it. Here the requirement is the input: no type picker, and only the fields that
 * kind actually needs. A medical card asks for an expiry; a road test asks when it happened.
 *
 * Promoted out of `features/compliance` (UNIT-FILES-PLAN UF0): the subject and its catalogue are
 * props, so a truck's registration is recorded by the same form as a driver's medical card. Only a
 * DRIVER has `record` items — `qualification_records` is keyed by driver — so the record branch is
 * reached through a driver's catalogue and no other.
 */
/**
 * What the drawer reads off a catalogue item — the fields `DqItemSpec` and `EquipmentItemSpec` share
 * (UNIT-FILES-PLAN UF5). A truck's catalogue adds a third source, `document`: a title is proved by the
 * scan alone and never expires, so for one of those the drawer asks for the scan and nothing else.
 */
export interface RequirementSpec {
  key: string;
  label: string;
  source: "certification" | "record" | "document";
  evidenceKinds: readonly string[];
  recurrence: string;
  trainingType?: string;
  /** A policy's start date is asked too (the carrier's insurance and financial responsibility, D-DQ23 §5). */
  effectiveFrom?: boolean;
}

const props = defineProps<{
  open: boolean;
  subject: FileSubject;
  /** The subject's catalogue — `DQ_ITEMS` for a driver, `EQUIPMENT_ITEMS` for a unit. The drawer looks `itemKey` up in it. */
  specs: readonly RequirementSpec[];
  itemKey: string | null;
  /** A scan already filed via drop-first (D-DQ10) — the record cites it instead of asking again. */
  presetDocument?: { id: string; name: string } | null;
}>();
const emit = defineEmits<{ close: [] }>();

const toast = useToastStore();
const createCert = useCreateCertification();
const createRecord = useCreateQualificationRecord();
const upload = useUploadDocument();

const spec = computed(() => props.specs.find((i) => i.key === props.itemKey) ?? null);
/**
 * PSP is filed by its own two paths and refused by this one (0219's CHECK, mirrored in the contract).
 * A record here would have no `detail.source`, and provenance is what tells a later reader whether
 * the row carries structured data or is a PDF nobody has read. So the drawer points rather than
 * offering a form that cannot succeed.
 */
const isCertification = computed(() => spec.value?.source === "certification");
/** A paper that IS the evidence (a title, 0490): filing the scan is the whole record. */
const isDocumentOnly = computed(() => spec.value?.source === "document");
/**
 * Where a ceremony-owned record is made instead, when this requirement's evidence is one
 * (`CEREMONY_OWNED_KINDS`, APPLICATION-FLOW-V2-PLAN.md A-9). The server refuses those kinds on this
 * form's door, so the drawer says where to go rather than offering a form that cannot save. It was
 * PSP alone until 2026-09-26, with its own sentence written here; the road test, the handbook and the
 * application joined it, and all four sentences now come from the one list the server refuses by.
 */
const ceremonyOwner = computed<string | null>(() => {
  const kind = isCertification.value || isDocumentOnly.value ? null : spec.value?.evidenceKinds[0];
  return kind ? ((CEREMONY_OWNED_KINDS as Partial<Record<string, string>>)[kind] ?? null) : null;
});
/**
 * The kind this form records: the requirement's first evidence kind that is NOT ceremony-owned,
 * derived from the catalogue's own list — or null when every one is.
 *
 * ⚠ Until 2026-11-09 the drawer read only `evidenceKinds[0]`, so a requirement with TWO lawful
 * evidences whose first is ceremony-owned had no door for the second. The one that mattered: the road
 * test row is `["road_test", "cdl_equivalency"]` (§391.51(b)(4) accepts the §391.33 licence
 * equivalency in place of a road test), the hiring checklist already counts the equivalency, and
 * nothing in the product could write one. The owner's ruling of 2026-11-09 (Option 1: accept the CDL
 * until a road-test examiner is on file) depends on that door, so this is the capability, not a detour.
 */
const recordKind = computed<string | null>(() => {
  const s = spec.value;
  if (!s) return null;
  if (isCertification.value || isDocumentOnly.value) return s.evidenceKinds[0] ?? null;
  return s.evidenceKinds.find((k) => !(k in CEREMONY_OWNED_KINDS)) ?? null;
});
/** The ceremony-owned first kind sends the user elsewhere and nothing here can be recorded. */
const onlyElsewhere = computed(() => Boolean(ceremonyOwner.value) && !recordKind.value);
/** Recording the requirement's second evidence: say which one, under its own name. */
const alternativeLabel = computed(() =>
  ceremonyOwner.value && recordKind.value ? (DQ_KIND_LABELS[recordKind.value] ?? recordKind.value) : null,
);
/**
 * §391.33(b): a carrier that accepts a licence in place of a road test keeps a copy of that licence in
 * the file, so the equivalency is the one record here whose scan is not optional.
 */
const scanRequired = computed(() => recordKind.value === "cdl_equivalency");
const isEndorsement = computed(() => spec.value?.evidenceKinds[0] === "endorsement");
const isTraining = computed(() => spec.value?.evidenceKinds[0] === "hazmat_training");

const form = reactive({
  // certification
  identifier: "",
  issuingAuthority: "",
  issuedAt: "",
  effectiveFrom: "",
  expiresAt: "",
  qualifier: "H",
  trainingProviderName: "",
  // §172.704(d) mandates the provider's ADDRESS and a description of the training MATERIALS on the
  // record — capturable nowhere until D7; a training row without them is not a lawful record.
  trainingProviderAddress: "",
  trainingMaterials: "",
  trainingCertified: false,
  notes: "",
  // qualification record
  occurredOn: "",
  coversUntil: "",
  result: "",
  performedBy: "",
  reference: "",
});
const scan = ref<File | null>(null);

function reset(): void {
  Object.assign(form, {
    identifier: "",
    issuingAuthority: "",
    issuedAt: "",
    effectiveFrom: "",
    expiresAt: "",
    qualifier: "H",
    trainingProviderName: "",
    trainingProviderAddress: "",
    trainingMaterials: "",
    trainingCertified: false,
    notes: "",
    occurredOn: "",
    coversUntil: "",
    result: "",
    performedBy: "",
    reference: "",
  });
  scan.value = null;
}
watch(() => props.itemKey, reset);

const saving = computed(
  () => createCert.isPending.value || createRecord.isPending.value || upload.isPending.value,
);

/** A record has to have happened on a date; a certification is dated by its expiry or its issue. */
const ready = computed(() => {
  if (!spec.value) return false;
  if (isDocumentOnly.value) return Boolean(scan.value || props.presetDocument);
  if (scanRequired.value && !scan.value && !props.presetDocument) return false;
  return isCertification.value
    ? Boolean(form.expiresAt || form.issuedAt)
    : Boolean(form.occurredOn);
});

async function save(): Promise<void> {
  const s = spec.value;
  const kind = recordKind.value;
  if (!s || !kind) return;
  try {
    // The scan goes first, so the record can cite a document that already exists rather than a
    // document id that may never arrive. An orphaned scan is swept; an orphaned citation is a lie.
    let documentId: string | undefined = props.presetDocument?.id;
    // An office person is no document subject (0710) and never sees the scan field; the guard says so to the types.
    if (scan.value && props.subject.type !== "user") {
      const res = await upload.mutateAsync({
        subjectType: props.subject.type,
        subjectId: props.subject.id,
        kind: kind as ComplianceDocumentKind,
        file: scan.value,
      });
      documentId = res.documentId;
    }

    if (isDocumentOnly.value) {
      // The scan is on file (just now, or already via drop-first); there is no dated row to write.
    } else if (isCertification.value) {
      const body: CertificationCreateRequest = {
        id: crypto.randomUUID(),
        subjectType: props.subject.type,
        subjectId: props.subject.id,
        kind: s.evidenceKinds[0] as CertificationKind,
        qualifier: isEndorsement.value ? form.qualifier : null,
        trainingType: isTraining.value
          ? (s.trainingType as (typeof HAZMAT_TRAINING_TYPES)[number])
          : null,
        trainingProviderName: isTraining.value ? form.trainingProviderName.trim() || null : null,
        // §172.704(d): provider address and a description of the materials belong ON the record.
        trainingProviderAddress: isTraining.value
          ? form.trainingProviderAddress.trim() || null
          : null,
        trainingMaterials: isTraining.value ? form.trainingMaterials.trim() || null : null,
        trainingCertified: isTraining.value ? form.trainingCertified : null,
        identifier: form.identifier.trim() || null,
        issuingAuthority: form.issuingAuthority.trim() || null,
        issuedAt: form.issuedAt || null,
        effectiveFrom: s.effectiveFrom ? form.effectiveFrom || null : null,
        expiresAt: form.expiresAt || null,
        documentId: documentId ?? null,
        notes: form.notes.trim() || null,
      };
      await createCert.mutateAsync(body);
    } else {
      // A catalogue that gives a truck a `record` item is a catalogue bug; saying so beats writing a
      // qualification record against a vehicle id the table would accept as a driver's.
      if (props.subject.type !== "driver") throw new Error("Only a driver's file holds dated records.");
      const body: QualificationRecordCreateRequest = {
        id: crypto.randomUUID(),
        driverId: props.subject.id,
        kind: kind as QualificationRecordKind,
        occurredOn: form.occurredOn,
        coversUntil: form.coversUntil || null,
        result: form.result.trim() || null,
        performedBy: form.performedBy.trim() || null,
        reference: form.reference.trim() || null,
        documentId: documentId ?? null,
        detail: {},
      };
      await createRecord.mutateAsync(body);
    }

    toast.success(`${alternativeLabel.value ?? s.label} recorded`);
    reset();
    emit("close");
  } catch (e) {
    toast.error(
      `Could not record the ${spec.value?.label.toLowerCase()}`,
      e instanceof Error ? e.message : undefined,
    );
  }
}

/** What this upload takes, by mime and by every extension it is saved under (a Google Voice `.jfif` is a JPEG). */
const uploadAccept = acceptFor(DOCUMENT_CONTENT_TYPES);
</script>

<template>
  <SlideOver :open="open" size="lg" :title="spec?.label ?? 'Requirement'" @close="emit('close')">
    <p v-if="onlyElsewhere" class="text-sm text-ink-muted">{{ ceremonyOwner }}.</p>

    <div v-else-if="spec" class="space-y-6">
      <div v-if="alternativeLabel" class="space-y-1" data-testid="alternative-evidence">
        <p class="text-sm text-ink-muted">{{ ceremonyOwner }}.</p>
        <p class="text-sm text-ink">Or record the {{ alternativeLabel.toLowerCase() }} here.</p>
      </div>
      <div class="space-y-4">
        <template v-if="isCertification">
          <FormField
            v-if="isEndorsement"
            v-slot="{ id }"
            label="Endorsement"
            hint="H covers hazmat; X covers hazmat and tank."
          >
            <ComboSelect
              :id="id"
              v-model="form.qualifier"
              :options="[
                { value: 'H', label: 'H — hazmat' },
                { value: 'X', label: 'X — hazmat and tank' },
              ]"
            />
          </FormField>

          <FormField v-if="isTraining" v-slot="{ id }" label="Training provider">
            <BaseInput
              :id="id"
              v-model="form.trainingProviderName"
              placeholder="Who delivered it"
            />
          </FormField>

          <FormField
            v-if="isTraining"
            v-slot="{ id }"
            label="Provider address"
            hint="It has to be on the record."
          >
            <BaseInput :id="id" v-model="form.trainingProviderAddress" placeholder="Street, city, state" />
          </FormField>

          <FormField
            v-if="isTraining"
            v-slot="{ id }"
            label="Training materials"
            hint="Description or location of the materials used."
          >
            <BaseInput :id="id" v-model="form.trainingMaterials" placeholder="Course name, manual, module…" />
          </FormField>

          <FormField
            v-slot="{ id }"
            label="Identifier"
            hint="Licence, certificate or policy number. Optional."
          >
            <BaseInput :id="id" v-model="form.identifier" placeholder="Optional" />
          </FormField>

          <FormField v-slot="{ id }" label="Issuing authority" hint="Optional.">
            <BaseInput :id="id" v-model="form.issuingAuthority" placeholder="Optional" />
          </FormField>

          <!-- A policy's three dates read left to right as its life: issued, in force from, expires. -->
          <div :class="['grid grid-cols-1 gap-4', spec.effectiveFrom ? 'sm:grid-cols-3' : 'sm:grid-cols-2']">
            <FormField v-slot="{ id }" label="Issued">
              <AppDateField :id="id" v-model="form.issuedAt" />
            </FormField>
            <FormField v-if="spec.effectiveFrom" v-slot="{ id }" label="Effective from" hint="The day the policy starts.">
              <AppDateField :id="id" v-model="form.effectiveFrom" />
            </FormField>
            <FormField
              v-slot="{ id }"
              label="Expires"
              :hint="isTraining ? 'Training runs three years from the issue date.' : undefined"
            >
              <AppDateField :id="id" v-model="form.expiresAt" />
            </FormField>
          </div>

          <BaseCheckbox v-if="isTraining" v-model="form.trainingCertified">
            I certify this training record is complete.
          </BaseCheckbox>

          <FormField v-slot="{ id }" label="Notes" hint="Optional.">
            <BaseInput :id="id" v-model="form.notes" placeholder="Optional" />
          </FormField>
        </template>

        <p v-else-if="isDocumentOnly" class="text-sm text-ink-muted">
          The paper is the record: file the scan and the item is on file. It has no expiry.
        </p>

        <template v-else>
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField v-slot="{ id }" label="Date">
              <AppDateField :id="id" v-model="form.occurredOn" />
            </FormField>
            <FormField
              v-if="spec.recurrence === 'annual'"
              v-slot="{ id }"
              label="Covers until"
              hint="Leave blank for one year from the date."
            >
              <AppDateField :id="id" v-model="form.coversUntil" />
            </FormField>
          </div>
          <FormField v-slot="{ id }" label="Result" hint="Optional.">
            <BaseInput :id="id" v-model="form.result" placeholder="Optional" />
          </FormField>
          <FormField v-slot="{ id }" label="Performed by" hint="Optional.">
            <BaseInput :id="id" v-model="form.performedBy" placeholder="Optional" />
          </FormField>
          <FormField
            v-slot="{ id }"
            label="Reference"
            hint="Report or confirmation number. Optional."
          >
            <BaseInput :id="id" v-model="form.reference" placeholder="Optional" />
          </FormField>
        </template>

        <!-- An office person is not a document subject (0710): their training's §172.704(d) fields are the record. -->
        <div v-if="subject.type !== 'user'">
          <p class="text-sm font-medium text-ink">Scan</p>
          <p v-if="presetDocument" class="mt-1 text-sm text-ink-muted">
            {{ presetDocument.name }} is already filed and will be cited by this record. Drop a
            different scan to replace it.
          </p>
          <p v-else-if="scanRequired" class="mt-1 text-sm text-ink-muted" data-testid="scan-required">
            Required: a copy of the licence you accepted stays in the file (§391.33).
          </p>
          <p v-else class="mt-1 text-sm text-ink-muted">
            Optional here — you can attach it later from the file.
          </p>
          <div class="mt-2">
            <FileDropzone
              :accept="uploadAccept"
              :busy="upload.isPending.value"
              busy-label="Uploading…"
              :label="scan ? scan.name : 'Drag & drop the scan here'"
              hint="PDF or photo. Uploads straight to storage and is never publicly reachable."
              @files="scan = $event[0] ?? null"
            />
          </div>
        </div>
      </div>
    </div>

    <template #footer>
      <BaseButton variant="ghost" :disabled="saving" @click="emit('close')">
        {{ onlyElsewhere ? "Close" : "Cancel" }}
      </BaseButton>
      <BaseButton v-if="!onlyElsewhere" variant="primary" :disabled="saving || !ready" @click="save">
        <AppIcon :icon="ClipboardDocumentCheckIcon" class="size-4" aria-hidden="true" />
        {{ saving ? "Saving…" : "Record it" }}
      </BaseButton>
    </template>
  </SlideOver>
</template>
