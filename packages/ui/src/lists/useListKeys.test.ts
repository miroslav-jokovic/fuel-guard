import { afterEach, describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import { useListKeys } from "./useListKeys";

/**
 * The keys for a row open beside a list (WARNING-DESK-V2-PLAN D-WD31): they walk the list's own order,
 * and stand aside while somebody types, holds a modifier, a dialog is open, or the row is in a drawer.
 * Ported from `ListDetailLayout`'s key tests when the keys moved here (2026-11-30).
 */
afterEach(() => {
  document.body.innerHTML = "";
});

function host(initial: string | null, enabled = true) {
  const selected = ref<string | null>(initial);
  const on = ref(enabled);
  const w = mount(
    defineComponent({
      setup() {
        useListKeys({ keys: ["a", "b", "c"], selected, select: (k) => (selected.value = k), enabled: on });
        return () => h("div");
      },
    }),
    { attachTo: document.body },
  );
  return { w, selected, on };
}
const press = async (key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  await nextTick();
};

describe("useListKeys", () => {
  it("walks the list's order with j/k and the arrows, stopping at the ends, and Esc closes", async () => {
    const { selected } = host(null);
    await press("j");
    expect(selected.value).toBe("a");
    await press("ArrowDown");
    await press("j");
    await press("j");
    expect(selected.value).toBe("c");
    await press("k");
    expect(selected.value).toBe("b");
    await press("Escape");
    expect(selected.value).toBeNull();
    await press("k");
    expect(selected.value).toBe("c");
  });

  it("stands aside while somebody types, holds a modifier, or a dialog is open", async () => {
    const { selected } = host("a");
    const input = document.createElement("input");
    document.body.appendChild(input);
    await press("j", {}, input);
    await press("j", { metaKey: true });
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    await press("j");
    await press("Escape");
    expect(selected.value).toBe("a");
  });

  it("leaves every key to the page and the drawer when not enabled", async () => {
    const { selected } = host(null, false);
    await press("j");
    await press("ArrowDown");
    expect(selected.value).toBeNull();
  });
});
