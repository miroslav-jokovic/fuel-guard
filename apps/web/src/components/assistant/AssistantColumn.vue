<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch, watchEffect } from "vue";
import { useRoute, useRouter } from "vue-router";
import { useEventListener, useMediaQuery } from "@vueuse/core";
import { AppIconButton } from "@silvicom/ui";
import { ArrowsPointingOutIcon, PencilSquareIcon, XMarkIcon } from "@silvicom/ui/icons";
import { useAssistantStore } from "@/stores/assistant";
import AssistantMark from "./AssistantMark.vue";
import AssistantThread from "./AssistantThread.vue";
import { assistantShortcut, isAssistantChord } from "./assistantShortcut";
import { suggestionsFor } from "./suggestions";
import { useAssistantAccess, useAssistantTools } from "./useAssistantAccess";
import { assistantColumnInset, useColumnWidth, COLUMN_MAX, COLUMN_MIN } from "./useColumnWidth";
import { useOpenView } from "./useOpenView";

/**
 * Ask AI as a column beside the page (F21 D-AI10, owner 2026-11-30: "when we click on that new
 * button … open one more column on page, similar as Samsara solved this"). Its door is the top bar's
 * pill (`AssistantTopBarButton`) and ⌘J; it replaced the floating orb and its floating dock.
 *
 * ── Why a column that PUSHES the page, not a panel over it ─────────────────────────────────────
 * The reason the dock was non-modal (PLAN §2, Q-AI7) holds and is now kept by geometry: an answer is
 * about the page behind it, and when the assistant filters that page (`useOpenView`, D-AI5) the page
 * must be visible. A floating dock still covered the right edge of every table — which is where the
 * amounts are. So on a desk-width window (`xl`, 1280 px and up) the column is fixed to the window's
 * right edge, full height, and the shell pads the page by its width (`assistantColumnInset`), as it
 * pads the page by the sidebar's on the left: the page and its top bar narrow, nothing is covered,
 * and the pill stays reachable. (Why padding and not a flex row: `useColumnWidth.ts`.)
 *
 * Narrower than `xl`, the sidebar plus a column would leave a page too narrow to read a table, so it
 * is a sheet over the right edge below the top bar instead, full width on a phone. Same component,
 * same thread; only the layout changes.
 *
 * ── Semantics ──────────────────────────────────────────────────────────────────────────────────
 * A labelled `<aside>` (a complementary landmark) — not a dialog: nothing is trapped and there is no
 * scrim, because the page is meant to be used while it is open. Closed, it is `invisible` (after its
 * slide, via `transition-[visibility]`) and `inert`, so neither a pointer nor a Tab reaches it.
 *
 * Layering: `z-chrome`, the top bar's layer, as the dock was — below every dialog, scrim, popover and
 * toast, so a modal the page opens covers the sheet and never the reverse.
 *
 * Shown only where the person may reach `/ask` (`useAssistantAccess`), and not on `/ask` itself,
 * which is the same thread at full width. A column that is open stays open across a navigation until
 * it is closed: an answer that opens a page (`useOpenView`) opens it BESIDE the column.
 */
const route = useRoute();
const router = useRouter();
const store = useAssistantStore();
const allowed = useAssistantAccess();

const onAskPage = computed(() => route.name === "ask");
const visible = computed(() => allowed.value && !onAskPage.value);
// F21 Step 5: the page beside the column goes with each question, and an answer that opens a page opens it.
useOpenView(visible);

/**
 * The page's own suggestions. The MATCHED pattern, not the URL: `/drivers/:id` is in the catalogue,
 * `/drivers/8f2c…` is not, and a detail page should ask about its list's subject.
 */
const tools = useAssistantTools();
const suggestions = computed(() => suggestionsFor(route.matched.at(-1)?.path ?? route.path, tools.value));

/** Desk width: the column sits beside the page. Below it, a sheet over the page's right edge. */
const docked = useMediaQuery("(min-width: 1280px)");
const { width, set: setWidth } = useColumnWidth();
watchEffect(() => (assistantColumnInset.value = visible.value && docked.value && store.open ? width.value : 0));
onBeforeUnmount(() => (assistantColumnInset.value = 0));

const panel = ref<HTMLElement | null>(null);
const thread = ref<InstanceType<typeof AssistantThread> | null>(null);

/**
 * Where focus was when the column opened — the pill when it was clicked, the person's field when ⌘J
 * was pressed. Closing hands focus back to the pill, the column's door; failing that (a phone's bar
 * that is scrolled away does not remove it, but a test mounting the column alone has none) back to
 * where the person was, not to the top of the page.
 */
let cameFrom: HTMLElement | null = null;
watch(
  () => store.open,
  (open) => {
    if (open) {
      cameFrom = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      void nextTick(() => thread.value?.focus());
    }
  },
);
function hide() {
  store.open = false;
  void nextTick(() => {
    const door = document.getElementById("assistant-toggle");
    if (door) door.focus();
    else if (cameFrom?.isConnected) cameFrom.focus();
    cameFrom = null;
  });
}

/** ⌘J / Ctrl J toggles from anywhere (`assistantShortcut.ts` has why that chord). */
useEventListener(window, "keydown", (e: KeyboardEvent) => {
  if (!visible.value || !isAssistantChord(e)) return;
  e.preventDefault();
  if (store.open) hide();
  else store.open = true;
});

/**
 * Escape closes the column only with focus INSIDE it. It is not a dialog, so it must not claim Escape
 * page-wide: a `SlideOver` or `BaseModal` the page opened owns that key (HeadlessUI picks Escape's
 * owner from the DOM tree, and two owners close both at once).
 */
useEventListener(panel, "keydown", (e: KeyboardEvent) => {
  if (e.key === "Escape") {
    e.stopPropagation();
    hide();
  }
});

/** Leaving for `/ask` hands the conversation to the page; the store keeps it, the column just closes. */
watch(onAskPage, (on) => {
  if (on) store.open = false;
});

function expand() {
  void router.push({ name: "ask" });
}

/**
 * The resize edge (docked only), as Samsara's panel has: drag, or arrow keys on the focused edge.
 * The width animates when the column opens and closes, never under a drag — a transition chasing
 * the pointer reads as lag.
 */
const resizing = ref(false);
function startResize(e: PointerEvent) {
  const handle = e.currentTarget as HTMLElement;
  handle.setPointerCapture(e.pointerId);
  resizing.value = true;
  const startX = e.clientX;
  const startWidth = width.value;
  const move = (ev: PointerEvent) => setWidth(startWidth + (startX - ev.clientX));
  const end = () => {
    resizing.value = false;
    handle.removeEventListener("pointermove", move);
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", end, { once: true });
  handle.addEventListener("pointercancel", end, { once: true });
}
function resizeByKey(e: KeyboardEvent) {
  const step = e.shiftKey ? 64 : 16;
  if (e.key === "ArrowLeft") setWidth(width.value + step);
  else if (e.key === "ArrowRight") setWidth(width.value - step);
  else return;
  e.preventDefault();
}

const asideStyle = computed(() =>
  docked.value ? { width: store.open ? `${width.value}px` : "0px" } : { width: `min(${width.value}px, 100vw)` },
);
</script>

<template>
  <aside
    v-if="visible"
    id="assistant-column"
    ref="panel"
    aria-labelledby="assistant-column-title"
    :inert="store.open ? undefined : true"
    :style="asideStyle"
    class="z-chrome shrink-0 overflow-hidden bg-surface motion-reduce:transition-none"
    :class="[
      docked
        ? 'fixed top-0 right-0 bottom-0 border-edge-subtle'
        : 'fixed top-16 right-0 bottom-0 shadow-dialog ring-1 ring-edge-subtle',
      docked && store.open && 'border-l',
      !resizing && 'duration-300 ease-out',
      /*
       * Visibility is transitioned on the way OUT only, so the column stays painted while it slides
       * away. On the way in it must be visible at once: an interpolated `visibility` is still `hidden`
       * at the transition's first frame, and the question box cannot take focus then (measured in
       * Chromium 2026-11-30 — `toBeFocused` failed on every open).
       */
      !resizing && (docked ? (store.open ? 'transition-[width]' : 'transition-[width,visibility]') : store.open ? 'transition-[translate]' : 'transition-[translate,visibility]'),
      !store.open && 'invisible',
      !docked && !store.open && 'translate-x-full',
    ]"
    data-test="assistant-column"
  >
    <div class="relative flex h-full flex-col" :style="{ width: docked ? `${width}px` : '100%' }">
      <!-- A focusable `role="separator"` with a value IS the ARIA window-splitter widget (WAI-ARIA APG),
           so it is interactive; the rule reads the element as a static div and cannot see the role. -->
      <!-- eslint-disable-next-line vuejs-accessibility/no-static-element-interactions -->
      <div
        v-if="docked"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize Ask 360"
        :aria-valuenow="width"
        :aria-valuemin="COLUMN_MIN"
        :aria-valuemax="COLUMN_MAX"
        tabindex="0"
        class="absolute inset-y-0 -left-1 z-raised w-2 cursor-col-resize touch-none transition-colors hover:bg-brand-100 focus-visible:bg-brand-100 focus-visible:outline-none"
        @pointerdown="startResize"
        @keydown="resizeByKey"
      />
      <header class="flex h-16 shrink-0 items-center gap-3 border-b border-edge-subtle px-4">
        <AssistantMark size="md" :active="store.open" />
        <div class="min-w-0 flex-1">
          <h2 id="assistant-column-title" class="text-sm font-semibold text-ink">Ask 360</h2>
          <p class="truncate text-xs text-ink-muted">Answers from your fleet data</p>
        </div>
        <AppIconButton v-if="store.turns.length" :icon="PencilSquareIcon" label="New chat" size="sm" @click="store.clear()" />
        <AppIconButton :icon="ArrowsPointingOutIcon" label="Open full page" size="sm" @click="expand" />
        <AppIconButton :icon="XMarkIcon" :label="`Close (${assistantShortcut})`" size="sm" @click="hide" />
      </header>
      <AssistantThread ref="thread" :suggestions="suggestions" size="dock" />
    </div>
  </aside>
</template>
