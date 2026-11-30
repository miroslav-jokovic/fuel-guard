import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount, type VueWrapper } from "@vue/test-utils";
import { defineComponent, h, nextTick, ref } from "vue";
import { clampWidth, sideColumnsInset, useSideColumnRoom, useStoredColumnWidth } from "./sideColumns";

/**
 * The docked right columns (`sideColumns.ts`): Ask AI's and a queue page's open row share one inset the
 * shell pads the page by, and stack from the window's edge by `order` — Ask AI (0) outermost.
 */
const mounted: VueWrapper[] = [];
// The repo's jsdom has no `localStorage` (AssistantColumn.test.ts says so too); a Map stands in.
beforeEach(() => {
  const map = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) });
});
afterEach(() => {
  mounted.splice(0).forEach((w) => w.unmount());
  vi.unstubAllGlobals();
});

function column(id: string, order: number, width: { value: number }) {
  let right = { value: -1 };
  mounted.push(
    mount(
      defineComponent({
        setup() {
          right = useSideColumnRoom(id, order, () => width.value);
          return () => h("div");
        },
      }),
    ),
  );
  return () => right.value;
}

describe("docked side columns", () => {
  it("pad the page by every open column's width, and stack inwards from the edge by order", async () => {
    const ask = ref(416);
    const line = ref(480);
    const lineRight = column("follow-up", 1, line);
    const askRight = column("assistant", 0, ask);
    await nextTick();
    expect(sideColumnsInset.value).toBe(896);
    expect(askRight()).toBe(0);
    expect(lineRight(), "the page's column opens beside Ask AI").toBe(416);
    ask.value = 0;
    await nextTick();
    expect(sideColumnsInset.value).toBe(480);
    expect(lineRight(), "with Ask AI closed it moves to the edge").toBe(0);
  });

  it("give their room back when they unmount", async () => {
    column("follow-up", 1, ref(480));
    await nextTick();
    mounted.splice(0).forEach((w) => w.unmount());
    expect(sideColumnsInset.value).toBe(0);
  });

  it("store a person's width per column, clamped to its own limits", () => {
    const spec = { storageKey: "test.column", initial: 480, min: 400, max: 720 };
    const { width, set } = useStoredColumnWidth(spec);
    expect(width.value).toBe(480);
    set(9999);
    expect(width.value).toBe(720);
    expect(useStoredColumnWidth(spec).width.value, "a reload keeps it").toBe(720);
    expect(clampWidth(spec, 10)).toBe(400);
  });
});
