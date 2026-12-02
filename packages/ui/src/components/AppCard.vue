<script setup lang="ts">
import { ROW_TONE_CARD, type RowTone } from "./rowTone";

/** Shared semantic surface. Raised is reserved for explicit emphasis and overlays. */
withDefaults(
  defineProps<{
    padding?: "none" | "sm" | "md";
    as?: string;
    variant?: "flat" | "bordered" | "raised";
    /** A list row's urgency, drawn as the card's whole surface (DataTable's `rowTone`, `rowTone.ts`). */
    tone?: RowTone;
  }>(),
  {
    padding: "md",
    as: "div",
    variant: "bordered",
    tone: undefined,
  },
);
const PAD: Record<string, string> = { none: "overflow-hidden", sm: "p-4", md: "p-5" };
/*
 * `none` clips to the surface's rounded corners. A `flat` card has no surface to clip to, and
 * clipping there cuts the rings of whatever it holds (DataWorkspace over boxed cards,
 * SMALL-SCREENS-PLAN.md D-SM5) — so the template leaves it off for that one pair.
 */
const VARIANT: Record<string, string> = {
  flat: "bg-transparent",
  bordered: "bg-surface shadow-card ring-1 ring-edge-subtle",
  raised: "bg-surface shadow-card-raised ring-1 ring-edge-subtle",
};
</script>

<template>
  <component :is="as" class="rounded-surface" :class="[variant === 'flat' && padding === 'none' ? '' : PAD[padding], tone ? ROW_TONE_CARD[tone] : VARIANT[variant]]">
    <slot />
  </component>
</template>
