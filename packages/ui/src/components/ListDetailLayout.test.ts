import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick } from "vue";
import ListDetailLayout from "./ListDetailLayout.vue";

/**
 * The queue page's panes (WARNING-DESK-V2-PLAN D-WD31). What these pin: the pane count follows the
 * LAYOUT's width, not the window's, and the page is told so it can open its drawer in one pane; the keys
 * walk the list's own order in two panes and stand aside while somebody types or a dialog is open.
 */
let observed: ((width: number) => void) | null = null;
class FakeResizeObserver {
  constructor(private cb: ResizeObserverCallback) {
    observed = (width) => this.cb([{ contentRect: { width } } as ResizeObserverEntry], this as unknown as ResizeObserver);
  }
  observe() {}
  disconnect() {}
}
beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

const KEYS = ["a", "b", "c"];
function layout(selected: string | null = null, width = 1000) {
  const w = mount(ListDetailLayout, {
    props: { selected, keys: KEYS, "onUpdate:selected": (k: string | null) => w.setProps({ selected: k }) },
    slots: {
      list: `<template #list="{ listWidth }"><ul data-test="rows" :data-width="listWidth"><li>a</li><li>b</li><li>c</li></ul></template>`,
      detail: `<template #detail="{ selected, close }"><p data-test="open">{{ selected }}</p><button data-test="x" @click="close">x</button></template>`,
      empty: `<p data-test="none">Pick a row</p>`,
    },
    attachTo: document.body,
  });
  observed?.(width);
  return w;
}
const press = async (key: string, init: KeyboardEventInit = {}, target: EventTarget = document.body) => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  await nextTick();
};

describe("ListDetailLayout — how many panes", () => {
  it("draws two panes at 840 px of its own width, the empty state until a row opens, then the row", async () => {
    const w = layout(null, 840);
    await nextTick();
    expect(w.attributes("data-panes")).toBe("two");
    expect(w.find("[data-test='rows']").exists()).toBe(true);
    expect(w.find("[data-test='none']").exists()).toBe(true);
    await w.setProps({ selected: "b" });
    expect(w.get("[data-test='open']").text()).toBe("b");
    await w.get("[data-test='x']").trigger("click");
    expect(w.props("selected")).toBeNull();
  });

  it("draws the list alone below it, and tells the page so its drawer shows the row", async () => {
    const w = layout("b", 839);
    await nextTick();
    expect(w.attributes("data-panes")).toBe("one");
    expect(w.find("[data-test='rows']").exists()).toBe(true);
    expect(w.find("[data-pane='detail']").exists()).toBe(false);
    expect(w.emitted("update:twoPane")?.at(-1)).toEqual([false]);
  });

  it("changes mode when its own width changes, whatever the window is", async () => {
    const w = layout("a", 1200);
    await nextTick();
    expect(w.attributes("data-panes")).toBe("two");
    observed?.(700);
    await nextTick();
    expect(w.attributes("data-panes")).toBe("one");
    expect(w.emitted("update:twoPane")?.at(-1)).toEqual([false]);
  });
});

describe("ListDetailLayout — the list's width", () => {
  it("gives the detail half the width held to 416–672 px, the list the rest, and tells the list; all of it in one pane", async () => {
    const w = layout("a", 2132);
    await nextTick();
    expect(w.get("[data-test='rows']").attributes("data-width")).toBe(String(2132 - 24 - 672));
    expect(w.get("[data-panes='two'] > div").attributes("style")).toContain("672px");
    observed?.(1100);
    await nextTick();
    expect(w.get("[data-test='rows']").attributes("data-width")).toBe(String(1100 - 24 - 538));
    observed?.(850);
    await nextTick();
    expect(w.get("[data-test='rows']").attributes("data-width")).toBe(String(850 - 24 - 416));
    observed?.(700);
    await nextTick();
    expect(w.get("[data-test='rows']").attributes("data-width")).toBe("700");
  });
});

describe("ListDetailLayout — keys", () => {
  it("walks the list's order with j/k and the arrows, stopping at the ends, and Esc closes", async () => {
    const w = layout(null, 1000);
    await nextTick();
    await press("j");
    expect(w.props("selected")).toBe("a");
    await press("ArrowDown");
    await press("j");
    await press("j");
    expect(w.props("selected")).toBe("c");
    await press("k");
    expect(w.props("selected")).toBe("b");
    await press("Escape");
    expect(w.props("selected")).toBeNull();
  });

  it("stands aside while somebody types, holds a modifier, or a dialog is open", async () => {
    const w = layout("a", 1000);
    await nextTick();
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
    expect(w.props("selected")).toBe("a");
  });

  it("leaves every key to the page and the drawer in one pane", async () => {
    const w = layout(null, 600);
    await nextTick();
    await press("j");
    await press("ArrowDown");
    expect(w.props("selected")).toBeNull();
  });
});
