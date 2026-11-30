<script setup lang="ts">
/**
 * A card's door to its page — rendered only when that page opens for the reader (SP5, plan §4b).
 *
 * Every v3 card has one in its header, and before this each card spelled the same `opens()` check
 * and the same link classes out by hand. The DECISION stays `useOpens`'s; this is only its shape.
 * A reader whose org has turned the page off sees no link and no gap: the figure is the
 * dashboard's own and stays, only the promise of a page goes.
 */
import { computed } from "vue";
import { RouterLink } from "vue-router";
import { AppLinkArrow, useTouchTargets } from "@silvicom/ui";
import { useOpens } from "@/composables/useOpens";

const props = defineProps<{ to: string }>();
const opens = useOpens();
const shown = computed(() => opens(props.to));
/**
 * 48 px under the touch floor (DESIGN-SYSTEM-CONTRACT.md §9 rule 1; Q-IA21). A door is a card's own
 * link, not a word in a sentence, so WCAG 2.5.8's inline exemption does not cover it. On a phone, D3's
 * crawl measured the home page's paperwork arrows at 26 × 18 and the cards' header doors at 20 tall
 * (2026-11-29).
 */
const touch = useTouchTargets();
</script>

<template>
  <RouterLink
    v-if="shown"
    :to="to"
    :class="touch ? 'min-h-12 min-w-12 justify-center' : ''"
    class="group inline-flex items-center gap-1 whitespace-nowrap rounded-control px-1.5 py-0.5 text-xs font-medium text-link hover:text-link-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring"
  >
    <slot /><AppLinkArrow />
  </RouterLink>
</template>
