<script setup lang="ts">
import type { DqItemState } from "@silvicom/shared";
import { AppIcon, AppButton as BaseButton, DataTable, type DataTableColumn } from "@silvicom/ui";
import { ArrowDownTrayIcon, ArrowPathIcon, ClipboardDocumentCheckIcon, EyeIcon } from "@silvicom/ui/icons";
import KebabMenu from "@/components/KebabMenu.vue";
import { BADGE_BASE, dqItemBadge, toneClass } from "@/lib/badges";
import { formatDate } from "@/lib/format";

/**
 * A file's requirements table — extracted from the qualification surface (now QualificationSection, D1) when B6's viewer wiring
 * pushed the page over the 500-line budget. The page owns the DATA (buildDqFile, filters, the
 * drawer, the viewer, the release mutation); this owns the RENDERING: state badges, the thumb cell
 * that loads 40 KB instead of 25 MB (B4), the restricted-evidence gating (Phase G), and the
 * advisory label (D8).
 *
 * Promoted out of `features/compliance` (UNIT-FILES-PLAN UF0) so the truck and trailer files render
 * the same table. Who may record or renew is therefore the CALLER's question, passed in as
 * `canManage`: a driver's file asks the `roster` section, a truck's asks `equipment` (D-UF5).
 */
export interface RequirementRow {
  key: string;
  label: string;
  group: string;
  state: DqItemState;
  evidenceDate: string | null;
  goodUntil: string | null;
  expiryUnknown: boolean;
  documentId: string | null;
  documentUrl: string | null;
  /**
   * The 40 KB derivative for the cell (B4). An image falls back to its original until the derive job
   * runs; a PDF has one only once its page-1 thumb is derived (D-UF10), and shows "View" until then.
   */
  documentThumbUrl: string | null;
  documentIsImage: boolean;
  /** Phase G (D-DQ15): state visible to everyone; evidence and capture hidden when THIS reader
   *  may not read the requirement's evidence kinds — resolved by the caller, per reader. */
  restricted: boolean;
  /** Tracked-not-required (D8): renders only because evidence exists; labelled as such. */
  advisory: boolean;
  /**
   * A line under the state, when the state alone misleads (UNIT-FILES-PLAN D-UF3): a truck's item
   * with no paper but McLeod's typed date reads "Date only, no paper — 11/01/2026". A driver's rows
   * never set it.
   */
  note?: string | null;
}

const props = defineProps<{
  rows: RequirementRow[];
  loading: boolean;
  error: string | null;
  retrying: boolean;
  emptyText: string;
  /** The row key whose stamped release is in flight — disables that row's release action. */
  releasingKey: string | null;
  /** Removes the table's outer card when it is composed inside a DataWorkspace. */
  embedded?: boolean;
  /**
   * May this reader record or renew a requirement — the subject's own section, asked by the caller.
   * A driver's or a unit's file is one section, so one answer. The carrier's file is two (D-DQ23 §3:
   * `fileSectionFor("organization", kind)` puts insurance and IFTA in `equipment`, the rest in
   * `roster`), so it passes the question per row instead.
   */
  canManage: boolean | ((key: string) => boolean);
  /**
   * Whether a scan can be released as a stamped copy (D-BD10). The stamp names a DRIVER and a
   * requirement, so a unit's file (UF5) turns it off rather than offering an export that cannot run.
   */
  releasable?: boolean;
}>();
const emit = defineEmits<{
  retry: [];
  open: [key: string];
  preview: [row: RequirementRow];
  release: [row: RequirementRow];
}>();

const mayManage = (key: string): boolean =>
  typeof props.canManage === "function" ? props.canManage(key) : props.canManage;

// `card:` marks — where each column stands on a phone (SMALL-SCREENS-PLAN D-SM2, Q-SM6, 2026-11-28).
const columns: DataTableColumn[] = [
  { key: "label", label: "Requirement", width: "2xl", cellClass: "font-medium text-ink", card: "title" },
  { key: "state", label: "Status", headerClass: "w-32", card: "status" },
  { key: "evidenceDate", label: "Evidence date", headerClass: "w-36", cellClass: "text-ink-secondary", card: "figure" },
  { key: "goodUntil", label: "Good until", headerClass: "w-32", cellClass: "text-ink-secondary", card: "figure" },
  { key: "documentUrl", label: "Scan", headerClass: "w-24", card: "figure" },
];
</script>

<template>
  <DataTable
    :columns="columns"
    :rows="rows"
    row-key="key"
    :loading="loading"
    :error="error"
    :retrying="retrying"
    :empty-text="emptyText"
    :embedded="embedded"
    @retry="emit('retry')"
  >
    <template #cell-label="{ row }">
      <span class="text-ink">{{ row.label }}</span>
      <span v-if="row.advisory" :class="['ml-2', BADGE_BASE, toneClass('neutral')]"
        >tracked, not required</span
      >
    </template>
    <template #cell-state="{ row }">
      <span :class="[BADGE_BASE, toneClass(dqItemBadge(row.state).tone)]">{{
        dqItemBadge(row.state).label
      }}</span>
      <span v-if="row.state === 'missing'" class="mt-0.5 block text-xs text-ink-muted"
        >Never recorded.</span
      >
      <span v-if="row.expiryUnknown" class="mt-0.5 block text-xs text-warning-700"
        >No expiry recorded.</span
      >
      <span v-if="row.note" class="mt-0.5 block text-xs text-warning-700">{{ row.note }}</span>
    </template>
    <template #cell-evidenceDate="{ row }">
      <span v-if="row.evidenceDate">{{ formatDate(row.evidenceDate) }}</span>
      <span v-else class="text-ink-tertiary">—</span>
    </template>
    <template #cell-goodUntil="{ row }">
      <span v-if="row.goodUntil">{{ formatDate(row.goodUntil) }}</span>
      <span v-else class="text-ink-tertiary">—</span>
    </template>
    <template #cell-documentUrl="{ row }">
      <span v-if="row.restricted" class="text-xs text-ink-muted"
        >Restricted</span
      >
      <!-- The cell loads the 40 KB thumb, never the original (B4); clicking opens the viewer (B6),
           which is where the legible `normalized` variant loads. -->
      <BaseButton
        v-else-if="row.documentUrl && row.documentThumbUrl"
        variant="ghost"
        class="inline-block p-0"
        :aria-label="`View scan for ${row.label}`"
        @click="emit('preview', row as RequirementRow)"
      >
        <img
          :src="row.documentThumbUrl ?? undefined"
          alt=""
          loading="lazy"
          class="h-8 w-12 rounded-control object-cover ring-1 ring-edge"
        />
      </BaseButton>
      <BaseButton
        v-else-if="row.documentUrl"
        variant="ghost"
        size="sm"
        class="px-0 font-medium text-link hover:text-link-hover"
        :aria-label="`View scan for ${row.label}`"
        @click="emit('preview', row as RequirementRow)"
      >
        <AppIcon :icon="EyeIcon" class="size-4" aria-hidden="true" />
        View
      </BaseButton>
      <span v-else class="text-ink-tertiary">—</span>
    </template>
    <template #actions="{ row }">
      <KebabMenu
        v-if="mayManage(String(row.key)) && !row.restricted"
        :trigger-label="`${row.state === 'missing' ? 'Record' : 'Renew'} ${row.label}`"
      >
        <BaseButton type="button" class="kebab-item" @click="emit('open', row.key)">
          <AppIcon
            :icon="row.state === 'missing' ? ClipboardDocumentCheckIcon : ArrowPathIcon"
            class="size-4"
            aria-hidden="true"
          />
          {{ row.state === "missing" ? "Record requirement" : "Renew requirement" }}
        </BaseButton>
        <BaseButton
          v-if="row.documentUrl && releasable !== false"
          type="button"
          class="kebab-item"
          :disabled="releasingKey === row.key"
          @click="emit('release', row as RequirementRow)"
        >
          <AppIcon :icon="ArrowDownTrayIcon" class="size-4" aria-hidden="true" />
          {{ releasingKey === row.key ? "Preparing…" : "Release stamped copy" }}
        </BaseButton>
      </KebabMenu>
    </template>
  </DataTable>
</template>
