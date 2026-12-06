<script setup lang="ts">
import { computed } from "vue";
import { acceptFor, DOCUMENT_CONTENT_TYPES } from "@silvicom/shared";
import { AppIcon, AppButton as BaseButton, AppCard as BaseCard } from "@silvicom/ui";
import { ArrowDownTrayIcon, ArrowPathIcon, ArrowUpTrayIcon, ClipboardDocumentCheckIcon, DocumentTextIcon, LockIcon } from "@silvicom/ui/icons";
import KebabMenu from "@/components/KebabMenu.vue";
import FileDropzone from "@/components/ui/FileDropzone.vue";
import { BADGE_BASE, dqItemBadge, toneClass } from "@/lib/badges";
import { formatDate } from "@/lib/format";
import type { RequirementRow } from "./RequirementTable.vue";

/**
 * One paper of a file, as a card (DRIVER-PAGE-REDESIGN-PLAN §5, Q-DP1 (a) — one design for drivers,
 * trucks and trailers). The paper is the thing a file is made of, so it leads: the thumbnail (the
 * 40 KB derivative, B4 — never the original), then what it is, its state and its date.
 *
 * An item with no paper is a short card that is itself a DROP TARGET for that item — drop or browse, and the parent uploads the
 * scan as this item's evidence kind and opens the requirement drawer citing it (D-DQ10's drop-first
 * path, without the "What does it prove?" question: the card already says what it proves). A reader
 * who may not file it sees an empty box that says so, and no control the API would refuse.
 *
 * Restricted evidence (Phase G, D-DQ15) draws a lock and no thumbnail: the STATE stays visible to
 * everyone, the paper does not. The picture-sized lock is drawn only where a paper EXISTS (any state
 * but missing) — it says "there is a paper here you may not see". A missing restricted item has no
 * paper to withhold, so it is a short card with the lock on a line (staging walk 2026-12-05: five of a
 * fleet manager's eleven hiring cards were grey boxes standing in for papers that did not exist).
 */
const props = defineProps<{
  row: RequirementRow;
  canManage: boolean;
  /** May a scan be filed as this item by dropping it here (the caller's drop list). */
  canDrop: boolean;
  releasable: boolean;
  releasing: boolean;
  /** This card's upload is in flight. */
  busy: boolean;
}>();
const emit = defineEmits<{
  open: [key: string];
  preview: [row: RequirementRow];
  release: [row: RequirementRow];
  drop: [payload: { key: string; file: File }];
}>();

const badge = computed(() => dqItemBadge(props.row.state));
/** One date line: when it runs out if it does, else when the paper is dated. */
const dateLine = computed(() => {
  if (props.row.goodUntil) return `Good until ${formatDate(props.row.goodUntil)}`;
  if (props.row.evidenceDate) return `Dated ${formatDate(props.row.evidenceDate)}`;
  return null;
});
const hasPaper = computed(() => Boolean(props.row.documentUrl));
/** A restricted item with a paper behind it — the API withholds the paper, not the fact of it. */
const lockedPaper = computed(() => props.row.restricted && props.row.state !== "missing");
/** A card with no paper that this reader may file a scan as (the caller's drop list, D-DQ15). */
const dropTarget = computed(() => !hasPaper.value && !props.row.restricted && props.canManage && props.canDrop);
const recordLabel = computed(() => (props.row.state === "missing" ? "Record dates" : "Renew"));
const uploadAccept = acceptFor(DOCUMENT_CONTENT_TYPES);
</script>

<template>
  <BaseCard as="article" padding="none" class="relative flex overflow-hidden sm:flex-col" :data-test="`paper-${row.key}`">
    <!-- A phone draws the card as a row (thumbnail beside the words, one card per line) — two columns
         of 170 px cut every label to one word (browser pass 2026-12-05, 390 px). -->
    <div v-if="lockedPaper || (hasPaper && !row.restricted)" class="aspect-[3/4] w-20 shrink-0 bg-surface-subtle sm:aspect-[4/3] sm:w-auto">
      <div v-if="lockedPaper" class="flex h-full flex-col items-center justify-center gap-1 text-ink-muted">
        <AppIcon :icon="LockIcon" class="size-6" aria-hidden="true" />
        <span class="text-xs">Restricted</span>
      </div>
      <BaseButton
        v-else
        variant="ghost"
        class="size-full overflow-hidden rounded-none p-0"
        :aria-label="`View ${row.label}`"
        @click="emit('preview', row)"
      >
        <img v-if="row.documentThumbUrl" :src="row.documentThumbUrl" alt="" loading="lazy" class="size-full object-cover object-top" />
        <span v-else class="flex flex-col items-center gap-1 text-ink-muted">
          <AppIcon :icon="DocumentTextIcon" class="size-6" aria-hidden="true" />
          <span class="text-xs">View</span>
        </span>
      </BaseButton>
    </div>
    <!-- No paper: the WHOLE card is the drop target and the browse button (browser pass 2026-12-05 —
         a picture-sized empty box per missing paper made a mostly-empty file, which is every driver's
         in production today, a wall of blank boxes). It lies under the text, which lets clicks and
         drags through; only the menu takes its own. -->
    <FileDropzone
      v-else-if="dropTarget"
      class="absolute inset-0"
      compact
      :button-label="`Upload the ${row.label.toLowerCase()}`"
      :accept="uploadAccept"
      :busy="busy"
      @files="(files) => files[0] && emit('drop', { key: row.key, file: files[0] })"
    />

    <div class="flex flex-1 items-start gap-2 p-3" :class="dropTarget ? 'pointer-events-none relative' : ''">
      <div class="min-w-0 flex-1 space-y-1.5">
        <p class="line-clamp-3 text-sm font-medium text-ink" :title="row.label">{{ row.label }}</p>
        <p class="flex flex-wrap items-center gap-1.5">
          <span :class="[BADGE_BASE, toneClass(badge.tone)]">{{ badge.label }}</span>
          <span v-if="row.advisory" :class="[BADGE_BASE, toneClass('neutral')]">tracked, not required</span>
        </p>
        <p v-if="dateLine" class="text-xs text-ink-muted">{{ dateLine }}</p>
        <p v-if="row.expiryUnknown" class="text-xs text-warning-700">No expiry recorded.</p>
        <p v-if="row.note" class="text-xs text-warning-700">{{ row.note }}</p>
        <p v-if="dropTarget" class="flex items-center gap-1 text-xs font-medium text-link">
          <AppIcon :icon="ArrowUpTrayIcon" class="size-3.5" aria-hidden="true" />
          {{ busy ? "Uploading…" : "Drop or click to upload" }}
        </p>
        <p v-else-if="row.restricted && !lockedPaper" class="flex items-center gap-1 text-xs text-ink-tertiary">
          <AppIcon :icon="LockIcon" class="size-3.5" aria-hidden="true" />
          Restricted — filed by someone with access
        </p>
        <p v-else-if="!hasPaper && !row.restricted" class="text-xs text-ink-tertiary">No paper on file</p>
      </div>
      <KebabMenu v-if="canManage && !row.restricted" class="pointer-events-auto" :trigger-label="`${recordLabel} — ${row.label}`">
        <BaseButton type="button" class="kebab-item" @click="emit('open', row.key)">
          <AppIcon :icon="row.state === 'missing' ? ClipboardDocumentCheckIcon : ArrowPathIcon" class="size-4" aria-hidden="true" />
          {{ row.state === "missing" ? "Record requirement" : "Renew requirement" }}
        </BaseButton>
        <BaseButton v-if="hasPaper && releasable" type="button" class="kebab-item" :disabled="releasing" @click="emit('release', row)">
          <AppIcon :icon="ArrowDownTrayIcon" class="size-4" aria-hidden="true" />
          {{ releasing ? "Preparing…" : "Release stamped copy" }}
        </BaseButton>
      </KebabMenu>
    </div>
  </BaseCard>
</template>
