import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { defineComponent, h } from "vue";
import AssistantColumn from "./AssistantColumn.vue";
import AssistantTopBarButton from "./AssistantTopBarButton.vue";
import { useAssistantStore } from "@/stores/assistant";
import { COLUMN_DEFAULT, COLUMN_MAX, COLUMN_MIN } from "./useColumnWidth";

/**
 * Ask AI's top-bar pill and the column it opens (F21 D-AI10). The pill is the `ask-ai` screen's door,
 * so it must show for exactly the people that surface admits: the admin by default, anyone else only
 * when granted (Q-SET15) — and the column with it.
 */
const session = vi.hoisted(() => ({
  isAuthenticated: true,
  role: "admin" as string,
  sections: null as Record<string, string> | null,
  surfaces: null as Record<string, boolean> | null,
}));
vi.mock("@/stores/session", () => ({ useSessionStore: () => session }));
vi.mock("@/composables/useModules", () => ({ useModulesQuery: () => ({ data: { value: null } }) }));
vi.mock("@/lib/api", () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: { answer: "ok" } })) }));

const Blank = defineComponent({ render: () => h("div") });
/** The two halves as the shell lays them out: the pill in the top bar, the column beside the page. */
const Shell = defineComponent({ render: () => h("div", [h(AssistantTopBarButton), h(AssistantColumn)]) });

async function mountAt(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: Blank },
      { path: "/idling", component: Blank },
      { path: "/ask", name: "ask", component: Blank },
    ],
  });
  await router.push(path);
  const w = mount(Shell, { attachTo: document.body, global: { plugins: [router] } });
  await flushPromises();
  return { w, router };
}

const pill = () => document.getElementById("assistant-toggle") as HTMLButtonElement | null;
const column = () => document.getElementById("assistant-column");
const isOpen = () => column() !== null && !column()!.hasAttribute("inert");
const chord = async (init: KeyboardEventInit) => {
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ...init }));
  await flushPromises();
};
const escapeFrom = async (el: Element) => {
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await flushPromises();
};

/** The repo's jsdom has no `localStorage` at all (see `useColorScheme.test.ts`), so install one. */
function installStorage() {
  const map = new Map<string, string>();
  const storage = {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, String(v)),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true, writable: true });
}

/** A desk-width window: the column is laid out beside the page and has a resize edge. */
function deskWidth() {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("min-width: 1280px"),
    media: q,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    onchange: null,
    dispatchEvent: () => false,
  }));
}

afterEach(() => {
  Reflect.deleteProperty(globalThis, "localStorage");
  vi.unstubAllGlobals();
});

beforeEach(() => {
  setActivePinia(createPinia());
  installStorage();
  Object.assign(session, { isAuthenticated: true, role: "admin", sections: null, surfaces: null });
  document.body.innerHTML = "";
});

describe("Ask AI pill and column", () => {
  it("shows the pill for the admin on every page, and the pill opens and closes the column", async () => {
    const { w } = await mountAt("/idling");
    expect(pill()).not.toBeNull();
    expect(isOpen()).toBe(false);
    pill()!.click();
    await flushPromises();
    expect(isOpen()).toBe(true);
    expect(pill()!.getAttribute("aria-expanded")).toBe("true");
    // The page's own suggestions, not the dashboard's.
    expect(column()!.textContent).toContain("who are the worst idlers?");
    pill()!.click();
    await flushPromises();
    expect(isOpen()).toBe(false);
    w.unmount();
  });

  it("is a labelled landmark, not a dialog, and is inert while closed", async () => {
    const { w } = await mountAt("/");
    expect(column()!.tagName).toBe("ASIDE");
    expect(column()!.getAttribute("role")).toBeNull();
    expect(column()!.getAttribute("aria-labelledby")).toBe("assistant-column-title");
    expect(column()!.hasAttribute("inert")).toBe(true);
    w.unmount();
  });

  it("toggles on Ctrl/⌘J, puts focus in the question, and closes on Escape from inside with focus back on the pill", async () => {
    const { w } = await mountAt("/");
    await chord({ ctrlKey: true });
    expect(useAssistantStore().open).toBe(true);
    expect(column()!.contains(document.activeElement)).toBe(true);
    await escapeFrom(column()!);
    expect(useAssistantStore().open).toBe(false);
    expect(document.activeElement).toBe(pill());
    await chord({ metaKey: true });
    expect(useAssistantStore().open).toBe(true);
    await chord({ metaKey: true });
    expect(useAssistantStore().open).toBe(false);
    w.unmount();
  });

  it("does not claim Escape pressed outside the column", async () => {
    const { w } = await mountAt("/");
    await chord({ metaKey: true });
    await escapeFrom(document.body);
    expect(useAssistantStore().open).toBe(true);
    w.unmount();
  });

  it("keeps an open column open when the page beside it changes", async () => {
    const { w, router } = await mountAt("/");
    pill()!.click();
    await flushPromises();
    await router.push("/idling");
    await flushPromises();
    expect(isOpen()).toBe(true);
    w.unmount();
  });

  it("is absent on /ask, where the page is the thread, and closes when the person goes there", async () => {
    const { w, router } = await mountAt("/");
    pill()!.click();
    await flushPromises();
    await router.push("/ask");
    await flushPromises();
    expect(pill()).toBeNull();
    expect(column()).toBeNull();
    expect(useAssistantStore().open).toBe(false);
    w.unmount();
  });

  it("stays hidden for a dispatcher the org has not granted Ask AI", async () => {
    session.role = "dispatcher";
    const { w } = await mountAt("/");
    expect(pill()).toBeNull();
    expect(column()).toBeNull();
    await chord({ ctrlKey: true });
    expect(useAssistantStore().open).toBe(false);
    w.unmount();
  });

  it("shows for a dispatcher once an admin grants the surface", async () => {
    session.role = "dispatcher";
    session.surfaces = { "ask-ai": true };
    const { w } = await mountAt("/");
    expect(pill()).not.toBeNull();
    w.unmount();
  });

  it("never shows to someone whose access allows no tool, whatever the grant says (F21 R5, D-AI1)", async () => {
    session.role = "dispatcher";
    session.sections = { fuel: "none", roster: "none", equipment: "none" };
    session.surfaces = { "ask-ai": true };
    const { w } = await mountAt("/");
    expect(pill()).toBeNull();
    w.unmount();
  });

  it("still shows when the org took Fuel away but another area's tool remains (F21 R5)", async () => {
    session.role = "dispatcher";
    session.sections = { fuel: "none" };
    session.surfaces = { "ask-ai": true };
    const { w } = await mountAt("/");
    expect(pill()).not.toBeNull();
    w.unmount();
  });

  it("at desk width takes its width only while open, and resizes from its edge within bounds, remembered", async () => {
    deskWidth();
    const { w } = await mountAt("/");
    expect(column()!.style.width).toBe("0px");
    pill()!.click();
    await flushPromises();
    expect(column()!.style.width).toBe(`${COLUMN_DEFAULT}px`);
    const edge = column()!.querySelector<HTMLElement>('[role="separator"]')!;
    edge.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    await flushPromises();
    expect(column()!.style.width).toBe(`${COLUMN_DEFAULT + 16}px`);
    expect(localStorage.getItem("fg.assistant-column-width")).toBe(String(COLUMN_DEFAULT + 16));
    for (let i = 0; i < 40; i++) edge.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", shiftKey: true, bubbles: true }));
    await flushPromises();
    expect(edge.getAttribute("aria-valuenow")).toBe(String(COLUMN_MAX));
    for (let i = 0; i < 40; i++) edge.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", shiftKey: true, bubbles: true }));
    await flushPromises();
    expect(edge.getAttribute("aria-valuenow")).toBe(String(COLUMN_MIN));
    w.unmount();
  });

  it("below desk width is a sheet over the page with no resize edge", async () => {
    const { w } = await mountAt("/");
    pill()!.click();
    await flushPromises();
    expect(column()!.className).toContain("fixed");
    expect(column()!.querySelector('[role="separator"]')).toBeNull();
    w.unmount();
  });
});
