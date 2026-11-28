import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { createMemoryHistory, createRouter } from "vue-router";
import { defineComponent, h } from "vue";
import AssistantLauncher from "./AssistantLauncher.vue";
import { useAssistantStore } from "@/stores/assistant";

/**
 * The launcher is a second door onto `/ask`, so it must open for exactly the people the `ask-ai`
 * surface admits: the admin by default, anyone else only when granted (Q-SET15).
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

async function mountAt(path: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      // The dashboard is the one route that asks for the orb (`meta.assistantLauncher`, routes/core.ts).
      { path: "/", component: Blank, meta: { assistantLauncher: true } },
      { path: "/idling", component: Blank },
      { path: "/ask", name: "ask", component: Blank },
    ],
  });
  await router.push(path);
  const w = mount(AssistantLauncher, { attachTo: document.body, global: { plugins: [router] } });
  await flushPromises();
  return { w, router };
}

const launcher = () => document.querySelector<HTMLButtonElement>('button[aria-controls="assistant-dock"]');
const dock = () => document.getElementById("assistant-dock");

/** jsdom has no `PointerEvent` constructor; a MouseEvent carrying a `pointerId` is what the handlers read. */
function pointer(type: string, x: number, y: number) {
  const e = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true });
  Object.defineProperty(e, "pointerId", { value: 1 });
  launcher()!.dispatchEvent(e);
}

/** A press at (x,y), a move by (dx,dy), a release, then the click a browser fires at the end of it. */
async function dragBy(dx: number, dy: number) {
  const [x, y] = [900, 700];
  pointer("pointerdown", x, y);
  pointer("pointermove", x + dx, y + dy);
  pointer("pointerup", x + dx, y + dy);
  launcher()!.click();
  await flushPromises();
}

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

afterEach(() => Reflect.deleteProperty(globalThis, "localStorage"));

beforeEach(() => {
  setActivePinia(createPinia());
  installStorage();
  Object.assign(session, { isAuthenticated: true, role: "admin", sections: null, surfaces: null });
  document.body.innerHTML = "";
});

describe("AssistantLauncher", () => {
  it("shows for the admin on a main page and opens the dock", async () => {
    const { w } = await mountAt("/");
    expect(launcher()).not.toBeNull();
    launcher()!.click();
    await flushPromises();
    expect(dock()).not.toBeNull();
    w.unmount();
  });

  // Owner, 2026-11-16: the orb floats over the main pages only; on a list or a record it covered controls.
  it("draws no orb on a page that is not a main page, where ⌘J still opens the dock with that page's suggestions", async () => {
    const { w } = await mountAt("/idling");
    expect(launcher()).toBeNull();
    expect(document.documentElement.style.getPropertyValue("--assistant-clearance")).toBe("0px");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", metaKey: true }));
    await flushPromises();
    expect(dock()).not.toBeNull();
    expect(dock()!.textContent).toContain("who are the worst idlers?");
    w.unmount();
  });

  it("gives focus back to what the person was on when the dock closes on a page without the orb", async () => {
    const { w } = await mountAt("/idling");
    const field = document.createElement("input");
    document.body.append(field);
    field.focus();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true }));
    await flushPromises();
    dock()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(document.activeElement).toBe(field);
    w.unmount();
  });

  it("keeps an open dock open when the page behind it changes to one without the orb, and leaves no orb when it closes there", async () => {
    const { w, router } = await mountAt("/");
    launcher()!.click();
    await flushPromises();
    await router.push("/idling");
    await flushPromises();
    expect(dock()).not.toBeNull();
    dock()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(dock()).toBeNull();
    expect(launcher()).toBeNull();
    await router.push("/");
    await flushPromises();
    expect(launcher()).not.toBeNull();
    w.unmount();
  });

  it("stays hidden for a dispatcher the org has not granted Ask AI", async () => {
    session.role = "dispatcher";
    const { w } = await mountAt("/");
    expect(launcher()).toBeNull();
    w.unmount();
  });

  it("shows for a dispatcher once an admin grants the surface", async () => {
    session.role = "dispatcher";
    session.surfaces = { "ask-ai": true };
    const { w } = await mountAt("/");
    expect(launcher()).not.toBeNull();
    w.unmount();
  });

  it("never shows to someone whose access allows no tool, whatever the grant says (F21 R5, D-AI1)", async () => {
    session.role = "dispatcher";
    session.sections = { fuel: "none", roster: "none", equipment: "none" };
    session.surfaces = { "ask-ai": true };
    const { w } = await mountAt("/");
    expect(launcher()).toBeNull();
    w.unmount();
  });

  it("still shows when the org took Fuel away but another area's tool remains (F21 R5)", async () => {
    session.role = "dispatcher";
    session.sections = { fuel: "none" };
    session.surfaces = { "ask-ai": true };
    const { w } = await mountAt("/");
    expect(launcher()).not.toBeNull();
    w.unmount();
  });

  it("is absent on /ask, where the page is the thread", async () => {
    const { w } = await mountAt("/ask");
    expect(launcher()).toBeNull();
    w.unmount();
  });

  it("toggles on Ctrl/⌘J and closes on Escape from inside the dock", async () => {
    const { w } = await mountAt("/");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", ctrlKey: true }));
    await flushPromises();
    expect(useAssistantStore().open).toBe(true);
    dock()!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(useAssistantStore().open).toBe(false);
    w.unmount();
  });

  it("does not claim Escape pressed outside the dock", async () => {
    const { w } = await mountAt("/");
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "j", metaKey: true }));
    await flushPromises();
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flushPromises();
    expect(useAssistantStore().open).toBe(true);
    w.unmount();
  });

  it("moves when dragged, remembers where, and does not open the dock on release", async () => {
    const { w } = await mountAt("/");
    await dragBy(-300, -200);
    expect(useAssistantStore().open).toBe(false);
    expect(launcher()!.style.right).toBe("324px");
    expect(launcher()!.style.bottom).toBe("224px");
    expect(JSON.parse(localStorage.getItem("fg.assistant-launcher")!)).toEqual({ right: 324, bottom: 224 });
    w.unmount();

    const again = await mountAt("/");
    expect(launcher()!.style.right).toBe("324px");
    again.w.unmount();
  });

  it("still opens on a click that wobbles less than the drag threshold", async () => {
    const { w } = await mountAt("/");
    await dragBy(2, 1);
    expect(useAssistantStore().open).toBe(true);
    expect(localStorage.getItem("fg.assistant-launcher")).toBeNull();
    w.unmount();
  });

  it("keeps the launcher on screen however far it is dragged, or however it was stored", async () => {
    localStorage.setItem("fg.assistant-launcher", JSON.stringify({ right: 99999, bottom: -50 }));
    const { w } = await mountAt("/");
    // jsdom's window is 1024×768: 1024 − 52 − 8 = 964 at most from the right, 8 at least from the bottom.
    expect(launcher()!.style.right).toBe("964px");
    expect(launcher()!.style.bottom).toBe("8px");
    await dragBy(5000, 5000);
    expect(launcher()!.style.right).toBe("8px");
    expect(launcher()!.style.bottom).toBe("8px");
    w.unmount();
  });

  it("asks the shell for room under the page as tall as it reaches, and for none where it is not drawn", async () => {
    const clearance = () => document.documentElement.style.getPropertyValue("--assistant-clearance");
    const { w, router } = await mountAt("/");
    // Its home: 24 px up, 52 px tall, and the 8 px edge margin above it.
    expect(clearance()).toBe("84px");
    await router.push("/ask");
    await flushPromises();
    expect(clearance()).toBe("0px");
    w.unmount();
    expect(clearance()).toBe("");
  });
  // Small-screen audit 2026-11-28: on a phone the corner orb sat over whatever the reader scrolled past.
  it("steps aside on a phone while the page scrolls down, and comes back on the way up", async () => {
    const mm = vi.fn((q: string) => ({ matches: q.includes("max-width: 767px"), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false }));
    vi.stubGlobal("matchMedia", mm);
    const scrollTo = async (y: number) => {
      Object.defineProperty(window, "scrollY", { value: y, configurable: true });
      window.dispatchEvent(new Event("scroll"));
      await flushPromises();
    };
    const { w } = await mountAt("/");
    await scrollTo(400);
    expect(launcher()!.classList.contains("is-tucked")).toBe(true);
    await scrollTo(300);
    expect(launcher()!.classList.contains("is-tucked")).toBe(false);
    await scrollTo(600);
    await scrollTo(20);
    expect(launcher()!.classList.contains("is-tucked")).toBe(false);
    w.unmount();
    vi.unstubAllGlobals();
    Object.defineProperty(window, "scrollY", { value: 0, configurable: true });
  });
});
