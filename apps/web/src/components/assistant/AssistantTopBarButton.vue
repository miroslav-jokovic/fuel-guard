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
 * option A) and the S + spark mark (`ASK-AI-ICON-OPTIONS.html`, concept 1). A white pill whose border
 * is a brand → accent ring: it reads as the AI control without a solid fill that would out-shout every
 * page's own primary action. Open, it fills solid brand, so whether the column is on is visible from
 * across the room. The ring turns on hover, and fast while an answer is on its way (the spark twinkles
 * too) — the one sign of work when the column is narrow or scrolled.
 *
 * ⚠ It does NOT turn at rest, unlike the mockup. The pill is on every page, so a ring turning forever
 * is a compositor frame per tick on every screen all day for decoration, and it made
 * `document.getAnimations()` never settle: 23 `e2e-apply` specs that wait for motion to stop before
 * measuring a drawer timed out (measured 2026-11-30). Motion that means something — hover, working —
 * is kept.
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
    :class="[touch ? 'h-12 max-sm:w-12' : 'h-9 max-sm:w-9', store.open ? 'is-open text-ink-inverse' : 'text-brand-700', busy && 'is-busy']"
    :aria-expanded="store.open"
    aria-controls="assistant-column"
    :aria-label="`Ask AI (${assistantShortcut})`"
    :title="`Ask AI (${assistantShortcut})`"
    data-test="assistant-toggle"
    @click="store.open = !store.open"
  >
    <AssistantMark size="xs" :tone="store.open ? 'inverse' : 'brand'" :active="store.open" :thinking="busy" />
    <span class="max-sm:sr-only" aria-hidden="true">Ask AI</span>
    <kbd
      class="rounded-detail border px-1.5 py-0.5 font-sans text-2xs leading-none font-semibold max-sm:hidden"
      :class="store.open ? 'border-ink-inverse/40 text-ink-inverse' : 'border-edge-subtle bg-surface text-ink-tertiary'"
      aria-hidden="true"
    >{{ assistantShortcut }}</kbd>
  </button>
</template>

<style scoped>
/*
 * The ring: a conic gradient on the border box under a solid padding box, turned by animating an
 * angle. `@property` registers `--assistant-ring-angle` as an <angle> so the browser can tween it; a
 * browser without `@property` draws the ring still, which is a fine pill. Only brand and accent, the
 * pair D-DS15 already defines as the assistant's (the orb wore the same two).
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
    var(--color-accent-500),
    var(--color-brand-600),
    var(--color-accent-400),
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
  --face: var(--color-brand-600);
}
.assistant-pill.is-busy {
  animation: assistant-ring-turn 1.4s linear infinite;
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
