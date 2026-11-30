/**
 * The assistant's keyboard chord, as this machine writes it. One place, because the top-bar pill
 * shows it, the column's Close button names it, and the column listens for it.
 *
 * ⌘J / Ctrl J: it was ⌘K (AUDIT W6) until the sidebar redesign built a ⌘K command palette
 * (SIDEBAR-REDESIGN-PLAN.md D-SB7), so the assistant moved one key along, to the chord AI assistants
 * elsewhere commonly use. Both on one chord opened both panels at once (browser pass 2026-11-01).
 */
export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.userAgent);
export const assistantShortcut = isMac ? "⌘J" : "Ctrl J";

/** The chord itself: ⌘J or Ctrl J, with neither Alt nor Shift. */
export function isAssistantChord(e: KeyboardEvent): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "j";
}
