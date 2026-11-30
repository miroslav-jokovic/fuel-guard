<script setup lang="ts">
import { useId } from "vue";

/**
 * The assistant's mark: the Silvicom S with its top-right triangle turned into a four-point spark
 * (F21 D-AI10; the owner picked it from five drafts on 2026-11-30 — the drafts are
 * `docs/plans/product-readiness/F21-ask-ai/ASK-AI-ICON-OPTIONS.html`, concept 1).
 *
 * ── Why the logo and not a sparkle ──────────────────────────────────────────────────────────────
 * A bare ✦ is every vendor's AI button; this one is ours first and "AI" second. The body and the
 * bottom triangle are copied point for point from `public/SilvicomLogo360.svg` (viewBox 0 0 256 221),
 * so it is recognisably the logo. The spark is the one shape people already read as "assistant",
 * and it is a separate shape from the body, which is why the mark still holds at 16 px where the
 * drafts that hid detail inside the S did not.
 *
 * ── Tone ────────────────────────────────────────────────────────────────────────────────────────
 * `brand`: the brand ramp as a gradient, for light surfaces (the ramp's dark-mode values are the
 * light end, so it holds on a dark surface too). `inverse`: one flat `currentColor`, for a solid
 * brand fill such as the top-bar pill while the column is open.
 *
 * ── Motion ──────────────────────────────────────────────────────────────────────────────────────
 * The spark turns a quarter when a parent `.group` is hovered or the mark is `active`, and twinkles
 * while `thinking` (an answer on its way). The app-wide reduced-motion rule (`style.css`) stills both.
 *
 * One component so the top-bar pill, the column's header, the empty state and every answer wear the
 * same identity, and a restyle is one edit. The gradient id comes from `useId`: two marks on one page
 * must not share an id, or hiding the first one (`v-if`) would blank the second's fill.
 */
const props = withDefaults(
  defineProps<{ size?: "xs" | "sm" | "md" | "lg"; tone?: "brand" | "inverse"; active?: boolean; thinking?: boolean }>(),
  { size: "md", tone: "brand", active: false, thinking: false },
);
const gradient = `assistant-mark-${useId()}`;
const fill = () => (props.tone === "inverse" ? "currentColor" : `url(#${gradient})`);

/** Four points with slightly rounded waists, centred where the logo's top-right triangle sat. */
const SPARK = "M213 -6C221 36 221 36 263 44C221 52 221 52 213 94C205 52 205 52 163 44C205 36 205 36 213 -6Z";
</script>

<template>
  <svg
    aria-hidden="true"
    viewBox="0 -8 262 232"
    :class="[
      'assistant-mark shrink-0 overflow-visible',
      size === 'xs' && 'size-4',
      size === 'sm' && 'size-5',
      size === 'md' && 'size-6',
      size === 'lg' && 'size-10',
      active && 'is-active',
      thinking && 'is-thinking',
    ]"
  >
    <defs v-if="tone === 'brand'">
      <linearGradient :id="gradient" x1="0" y1="0" x2="256" y2="221" gradientUnits="userSpaceOnUse">
        <stop offset="0" class="assistant-mark__stop-400" />
        <stop offset="0.55" class="assistant-mark__stop-600" />
        <stop offset="1" class="assistant-mark__stop-700" />
      </linearGradient>
    </defs>
    <path
      :fill="fill()"
      d="M182.61,205.58c-21.79,12.97-46.33,16.56-70.59,14.57,9.28-6.52,12.36-15.9,6.56-24.37l-56.09-81.95c-14.25-20.82-16.28-43.08-2.13-65.58C78.26,19.81,110.79,2.17,145.96,0c-7.94,5.09-16.1,15.31-10.27,24.01l66.98,99.96c19.06,28.45,10.08,63.67-20.05,81.6Z"
    />
    <polygon :fill="fill()" points="100.25 219.68 0 220.21 36.29 128.04 100.25 219.68" />
    <path class="assistant-mark__spark" :fill="fill()" :d="SPARK" />
  </svg>
</template>

<style scoped>
/* The gradient's stops read the brand ramp, so the mark follows the theme (light-dark ramps). */
.assistant-mark__stop-400 {
  stop-color: var(--color-brand-400);
}
.assistant-mark__stop-600 {
  stop-color: var(--color-brand-600);
}
.assistant-mark__stop-700 {
  stop-color: var(--color-brand-700);
}
.assistant-mark__spark {
  transform-box: view-box;
  transform-origin: 213px 44px;
  transition: transform 450ms cubic-bezier(0.3, 1.6, 0.5, 1);
}
/*
 * ⚠ A plain descendant selector, never `:global(.group:hover) …`: Vue compiles `:global(x)` to `x`
 * ALONE and drops the rest, so that form became a bare `.group:hover { transform: rotate(90deg) }` —
 * every hovered `.group` in the product turned a quarter, and a dispatch board row turned away from
 * the pointer before the click landed (caught by the tutorial check in CI, 2026-11-30). Scoping only
 * marks the last compound, so the ancestor `.group:hover` already matches outside this component.
 */
.group:hover .assistant-mark__spark,
.is-active .assistant-mark__spark {
  transform: rotate(90deg) scale(1.12);
}
.is-thinking .assistant-mark__spark {
  animation: assistant-mark-twinkle 1s ease-in-out infinite;
}
@keyframes assistant-mark-twinkle {
  0%,
  100% {
    transform: scale(1) rotate(0deg);
  }
  50% {
    transform: scale(0.55) rotate(45deg);
  }
}
</style>
