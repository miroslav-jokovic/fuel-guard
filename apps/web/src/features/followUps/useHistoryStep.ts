import { computed, watch, type Ref, type WritableComputedRef } from "vue";
import { useRoute, useRouter } from "vue-router";

/**
 * A query parameter that is a STEP in the reader's history, not a filter (WARNING-DESK-V2-PLAN D-WD32):
 * the open line (`?open=`), the open driver (`?person=`). On a phone, and in an installed window, the
 * system Back is the way out of a drawer, so it must close it — not leave the page. `useQueryState`
 * replaces on purpose (a filter is not a navigation), so a step is written here instead:
 * - opening from none PUSHES, so Back pops it;
 * - moving to another (a click, `j`/`k`) replaces — walking a list is not twenty Backs;
 * - closing one opened here goes BACK, so ✕ and Back leave the same history behind. One that arrived
 *   open (the bell's link, a reload) has no entry of ours to pop, and is closed in place.
 * Moved out of `FollowUpsPage` (C1) when a second parameter needed the same rule (C2).
 */
export function useHistoryStep(
  param: Ref<string>,
  name: string,
  /** The page's `useQueryState().set` — moving and closing in place go through it, so a filter write in flight is kept. */
  setInPlace: (query: Record<string, string | undefined>) => void,
): WritableComputedRef<string | null> {
  const router = useRouter();
  const route = useRoute();
  let pushed = false;
  watch(param, (v) => {
    if (!v) pushed = false;
  });
  return computed<string | null>({
    get: () => param.value || null,
    set: (next) => {
      const current = param.value || null;
      if (next === current) return;
      if (next && !current) {
        pushed = true;
        void router.push({ query: { ...route.query, [name]: next } });
      } else if (!next && pushed) {
        pushed = false;
        router.back();
      } else {
        setInPlace({ [name]: next ?? undefined });
      }
    },
  });
}
