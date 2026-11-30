import { onBeforeUnmount, onMounted, toValue, type MaybeRefOrGetter } from "vue";

/**
 * A queue page's keys for the row open beside its list (WARNING-DESK-V2-PLAN D-WD31): `j`/`k` and ↓/↑
 * move the open row through `keys` (the list's order as drawn), `Esc` closes it. Moved out of
 * `ListDetailLayout` when the open row left the page's grid for a docked side column (2026-11-30): the
 * panes went, the keys did not.
 *
 * Ignored while typing (an input, a select, a textarea, an editable element), with a modifier held (⌘K
 * is the palette's), while a dialog is open over the page — its own keys are its own — and whenever
 * `enabled` is false: with the row in a drawer, the drawer is a dialog and owns its keys, and the
 * arrows scroll the page.
 */
export function useListKeys(opts: {
  keys: MaybeRefOrGetter<readonly string[]>;
  selected: MaybeRefOrGetter<string | null>;
  select: (key: string | null) => void;
  enabled: MaybeRefOrGetter<boolean>;
}): void {
  function typing(target: EventTarget | null): boolean {
    const el = target as HTMLElement | null;
    if (!el || typeof el.closest !== "function") return false;
    return el.isContentEditable || el.closest("input, textarea, select, [contenteditable='true']") !== null;
  }
  const dialogOpen = () => document.querySelector("[role='dialog'][aria-modal='true'], dialog[open]") !== null;

  function onKey(e: KeyboardEvent): void {
    if (!toValue(opts.enabled) || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || dialogOpen()) return;
    const selected = toValue(opts.selected);
    if (e.key === "Escape") {
      if (selected === null) return;
      e.preventDefault();
      opts.select(null);
      return;
    }
    const step = e.key === "j" || e.key === "ArrowDown" ? 1 : e.key === "k" || e.key === "ArrowUp" ? -1 : 0;
    const keys = toValue(opts.keys);
    if (step === 0 || keys.length === 0) return;
    e.preventDefault();
    const at = selected === null ? -1 : keys.indexOf(selected);
    const next = at === -1 ? (step === 1 ? 0 : keys.length - 1) : Math.min(keys.length - 1, Math.max(0, at + step));
    const key = keys[next] ?? null;
    if (key !== selected) opts.select(key);
  }
  onMounted(() => document.addEventListener("keydown", onKey));
  onBeforeUnmount(() => document.removeEventListener("keydown", onKey));
}
