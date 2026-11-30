import { computed, type ComputedRef, type Ref } from "vue";
import { useRoute } from "vue-router";
import { useMediaQuery } from "@vueuse/core";
import { provideTouchTargets } from "@silvicom/ui";
import type { NavGroup } from "@/lib/nav";
import { isPhoneFirst, phoneTabFor, phoneTabs } from "@/lib/phoneFirst";

/** Below `md`: a phone, by DESIGN-SYSTEM-CONTRACT.md §9's own definition of a touched window. */
const NARROW = "(max-width: 767.98px)";

/**
 * What the shell does differently on a touched window and on a phone-first section's page
 * (DESIGN-SYSTEM-CONTRACT.md §9).
 *
 * TWO FLOORS, because the shell and the page are different surfaces (INSTALLED-APP-PLAN §3a, batch 2):
 *
 * - `touch` — the SHELL's: the sidebar, the bell, Back. It holds whenever the window is touched (a
 *   coarse pointer, which is a tablet at any width, or a window below `md`), on EVERY page. These are
 *   the same controls on every page, and a person on a tablet uses them on all of them; D3's crawl
 *   (2026-11-29) measured the whole office sidebar and the bell under 48 px on a touched 1024 px
 *   tablet, because this floor used to follow the page. Provided here, in `AppShell`'s setup, so it
 *   reaches the bell and everything else the shell draws; returned for the sidebar and Back, which
 *   take it as a prop.
 * - `pageTouch` — the PAGE's own controls. On a phone-first page it is the same touched window, so the
 *   office at a desk with a mouse keeps its density on the very same page. On an office page it holds
 *   below `md` only (Q-IA21 (a), ruled 2026-11-29): a window that narrow is a phone, and nobody at a desk
 *   loses density there. D3's crawl measured 416 targets under 48 px on 66 office pages at 390 px. An
 *   office tablet in landscape keeps the desk's density, because an office page on a tablet is not
 *   obviously a touch task. `AppShell` provides it again around the page (`TouchFloor`), which shadows
 *   the shell's answer for everything rendered inside.
 *
 * The tab row (rule 7) is the section's sidebar rows below `md`.
 */
export function usePhoneFirst(navGroups: Ref<NavGroup[]>) {
  const route = useRoute();
  /** The DECLARED path (`/shop/units/:kind/:id`), which is what the catalogue is keyed on. */
  const declared = computed(() => route.matched[0]?.path ?? route.path);
  const touch = useTouchedWindow();
  const narrow = useMediaQuery(NARROW);
  const pageTouch = computed(() => narrow.value || (isPhoneFirst(declared.value) && touch.value));
  provideTouchTargets(touch);
  return {
    touch,
    pageTouch,
    tabs: computed(() => phoneTabs(declared.value, navGroups.value)),
    currentTab: computed(() => phoneTabFor(declared.value)),
  };
}

/**
 * Whether this window is being touched: a coarse pointer (a tablet, at any width) or a window below `md`. One
 * definition, read by `usePhoneFirst` above for `AppShell`, and by `ShopLayout` — the Scan page's own shell,
 * which has no `AppShell` around it and so had no touch floor at all until M9c's browser pass measured its
 * controls at 36 px (2026-10-29).
 */
export function useTouchedWindow(): ComputedRef<boolean> {
  const coarse = useMediaQuery("(pointer: coarse)");
  const narrow = useMediaQuery(NARROW);
  return computed(() => coarse.value || narrow.value);
}
