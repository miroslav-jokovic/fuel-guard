import type { Page } from "@playwright/test";

/**
 * Every visible target on the page that is under `minPx` or cut off by the screen, described — one
 * measure for every tap-target spec. Moved out of `tapTargets.spec.ts` (2026-11-29) when the follow-up
 * desk's viewport spec needed the same rule at 48 px (WARNING-DESK-V2-PLAN D-WD38): importing a spec
 * file would register its tests, and a second copy of the rule would drift.
 *
 * What counts, what is exempt (an inline link in a sentence, WCAG 2.5.8; a file input; a target inside
 * something that scrolls sideways) and why: `tapTargets.spec.ts`'s header. Also exempt: a target clipped
 * to 1 px — a screen reader's skip link, drawn full size only when focused.
 *
 * `within` (a selector) measures one surface — a page's `main` and its open drawer — and leaves the shell
 * to the app-wide crawl (D3), so a page's spec fails for the page's own targets only.
 */
export function measureTargets(page: Page, minPx: number, within?: string): Promise<string[]> {
  return page.evaluate(([min, scope]) => {
    const TARGETS = [
      "button", "a[href]", "input:not([type=hidden]):not([type=file])", "select", "textarea", "summary",
      ...["button", "link", "radio", "checkbox", "switch", "tab", "combobox", "option", "gridcell"].map((r) => `[role=${r}]`),
    ].join(", ");
    const roots = scope ? Array.from(document.querySelectorAll(scope)) : [document.documentElement];
    const all = roots.flatMap((r) => Array.from(r.querySelectorAll(TARGETS)));
    const isTarget = (el: Element) => all.includes(el);

    /** The label that is pressed for a radio or a checkbox; the element itself for anything else. */
    const pressed = (el: Element): Element => {
      if (el instanceof HTMLInputElement && (el.type === "radio" || el.type === "checkbox")) {
        return el.closest("label") ?? (el.id ? document.querySelector(`label[for="${el.id}"]`) : null) ?? el;
      }
      return el;
    };

    /** WCAG 2.5.8's inline exception: the block around it has words that are not a target's. */
    const inSentence = (el: Element): boolean => {
      if (!(el.tagName === "A" || el.tagName === "BUTTON")) return false;
      const block = el.parentElement?.closest("p, li, dd, dt, td, th");
      if (!block) return false;
      let text = block.textContent ?? "";
      for (const t of Array.from(block.querySelectorAll("*")).filter(isTarget)) text = text.replace(t.textContent ?? "", "");
      return /[\p{L}\p{N}]/u.test(text);
    };

    const scrollsSideways = (el: Element): boolean => {
      for (let a = el.parentElement; a; a = a.parentElement) {
        const o = getComputedStyle(a).overflowX;
        if (o === "auto" || o === "scroll") return true;
      }
      return false;
    };

    const name = (el: Element): string => {
      const text = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 48);
      return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""} "${text}"`;
    };

    const seen = new Set<Element>();
    const misses: string[] = [];
    for (const el of all) {
      const target = pressed(el);
      if (seen.has(target)) continue;
      seen.add(target);
      if (!target.checkVisibility({ visibilityProperty: true })) continue;
      const r = target.getBoundingClientRect();
      // A screen reader's skip link is clipped to 1 px until it is focused, and is then drawn full size.
      if (r.width <= 1 || r.height <= 1 || inSentence(target)) continue;
      if (r.width < min || r.height < min) misses.push(`${name(target)} ${Math.round(r.width)}×${Math.round(r.height)}`);
      else if ((r.left < -0.5 || r.right > window.innerWidth + 0.5) && !scrollsSideways(target)) {
        misses.push(`${name(target)} cut off at ${Math.round(r.left)}–${Math.round(r.right)} of ${window.innerWidth}`);
      }
    }
    // The page itself wider than the phone: everything past the edge is a sideways scroll away.
    const page = document.documentElement;
    if (page.scrollWidth > page.clientWidth) misses.push(`the page scrolls sideways: ${page.scrollWidth} wide on ${page.clientWidth}`);
    return misses;
  }, [minPx, within ?? null] as const);
}
