<script setup lang="ts">
import { computed } from "vue";
import { useRoute } from "vue-router";
import { useAssistantStore } from "@/stores/assistant";
import AssistantMark from "./AssistantMark.vue";
import { useAssistantAccess } from "./useAssistantAccess";
import { assistantShortcut } from "./assistantShortcut";
import { useTouchTargets } from "@silvicom/ui";

/**
 * Ask AI's door: a pill in the top bar beside the bell that opens and closes the assistant's column
 * (F21 D-AI10, owner 2026-11-30). It replaces the floating orb (gone: it sat over data on every page
 * it was drawn on — 2026-10-09, 2026-11-16, small-screens audit 2026-11-28) and the sidebar's "Ask AI"
 * entry (`door: "topbar"` on the `ask-ai` surface).
 *
 * ── The look ────────────────────────────────────────────────────────────────────────────────────
 * The owner chose the gradient-ring pill from five drafts (`ASK-AI-HEADER-BUTTON-MOCKUP.html`,
 * option A) and the S + spark mark (`ASK-AI-ICON-OPTIONS.html`, concept 1), and named it "Ask 360"
 * (2026-11-30). A white pill whose border is the mockup's ring — violet, teal, violet, amber — so it
 * reads as the AI control without a solid fill that would out-shout every page's own primary action.
 * Open, its face takes a 10% brand tint (owner, 2026-11-30: no solid fill), with `aria-expanded`.
 *
 * ⚠ The ring is still at rest and turns only on HOVER (owner, 2026-11-30). The mockup turned it
 * forever; on a pill drawn on every page that is a compositor frame per tick all day for decoration,
 * and it kept `document.getAnimations()` from ever settling — 23 `e2e-apply` specs that wait for
 * motion to stop before measuring a drawer timed out (measured 2026-11-30). While an answer is on its
 * way the spark twinkles; the ring does not.
 * Below `sm` it is the mark alone in a round ring: the label and shortcut do not fit a phone's bar
 * and a phone has no ⌘J.
 *
 * Drawn for exactly the people the `ask-ai` surface admits (`useAssistantAccess`), and not on `/ask`,
 * which IS the conversation at full width.
 */
const route = useRoute();
const store = useAssistantStore();
const allowed = useAssistantAccess();
const visible = computed(() => allowed.value && route.name !== "ask");
const busy = computed(() => store.busy());
/** 48 px under the touch floor, as the bell beside it (DESIGN-SYSTEM-CONTRACT.md §9 rule 1). */
const touch = useTouchTargets();
</script>

<template>
  <button
    v-if="visible"
    id="assistant-toggle"
    type="button"
    class="assistant-pill group inline-flex shrink-0 items-center justify-center gap-1.5 rounded-full text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus-ring sm:pr-2 sm:pl-2.5"
    :class="[touch ? 'h-12 max-sm:w-12' : 'h-9 max-sm:w-9', store.open && 'is-open', 'text-brand-700']"
    :aria-expanded="store.open"
    aria-controls="assistant-column"
    :aria-label="`Ask 360 (${assistantShortcut})`"
    :title="`Ask 360 (${assistantShortcut})`"
    data-test="assistant-toggle"
    @click="store.open = !store.open"
  >
    <AssistantMark size="xs" tone="brand" :active="store.open" :thinking="busy" />
    <span class="max-sm:sr-only" aria-hidden="true">Ask 360</span>
    <kbd
      class="rounded-detail border border-edge-subtle bg-surface px-1.5 py-0.5 font-sans text-2xs leading-none font-semibold text-ink-tertiary max-sm:hidden"
      aria-hidden="true"
    >{{ assistantShortcut }}</kbd>
  </button>
</template>

<style scoped>
/*
 * The ring: a conic gradient on the border box under a solid padding box, turned by animating an
 * angle. `@property` registers `--assistant-ring-angle` as an <angle> so the browser can tween it; a
 * browser without `@property` draws the ring still, which is a fine pill.
 *
 * The colours are the owner's chosen mockup's (`ASK-AI-HEADER-BUTTON-MOCKUP.html`: brand, teal, brand,
 * amber), read from the ramps that carry those hues — `info` is the teal (210°) and `warning` the amber
 * (78°). Here they are decoration on the product's own AI control, not a status: nothing about this
 * ring says "information" or "warning", and the ramps are used because they are the token homes of
 * those hues, as a chart borrows them (`lint:chart-colors` reads the same ramps).
 */
@property --assistant-ring-angle {
  syntax: "<angle>";
  initial-value: 0deg;
  inherits: false;
}
.assistant-pill {
  --ring: conic-gradient(
    from var(--assistant-ring-angle),
    var(--color-brand-400),
    var(--color-info-400),
    var(--color-brand-600),
    var(--color-warning-400),
    var(--color-brand-400)
  );
  --face: var(--color-surface);
  border: 1.5px solid transparent;
  background:
    linear-gradient(var(--face), var(--face)) padding-box,
    var(--ring) border-box;
}
.assistant-pill:hover {
  --face: var(--color-brand-50);
  animation: assistant-ring-turn 3s linear infinite;
}
.assistant-pill.is-open {
  /* Open: a 10% brand tint, not a solid fill (owner, 2026-11-30: "we don't need that, background should be
     transparent and maybe 10% visible"). Mixed into the surface rather than made translucent, because the
     ring is painted under the whole pill (border-box) and a see-through face would show the ring's
     colours across it. */
  --face: color-mix(in oklab, var(--color-brand-600) 10%, var(--color-surface));
}
.assistant-pill:active {
  scale: 0.97;
}
@keyframes assistant-ring-turn {
  to {
    --assistant-ring-angle: 360deg;
  }
}
</style>
