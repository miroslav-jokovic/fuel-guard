import { afterEach, describe, expect, it } from "vitest";
import { defineComponent, h, ref } from "vue";
import { enableAutoUnmount, flushPromises, mount } from "@vue/test-utils";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { AppButton } from "@silvicom/ui";
import { buildNavGroups } from "@/lib/nav";
import TouchFloor from "@/components/TouchFloor.vue";
import { usePhoneFirst } from "./usePhoneFirst";

/**
 * The shell's half of the touch floor (DESIGN-SYSTEM-CONTRACT.md §9 rule 1): a shop page is 48 px
 * while it is touched — a coarse pointer, or a window below `md` — and a desk keeps its 36.
 */
enableAutoUnmount(afterEach);

function setPointer({ coarse, narrow }: { coarse: boolean; narrow: boolean }) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    configurable: true,
    value: (media: string) => ({
      matches: media.includes("coarse") ? coarse : media.includes("max-width") ? narrow : false,
      media, onchange: null, addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    }),
  });
}

/** Mounts a shell shaped like `AppShell`: its own button, then the page inside the page's floor. */
async function mountAt(path: string) {
  const page = { render: () => h(AppButton, { "data-test": "page" }, { default: () => "Go" }) };
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/shop/units", component: page },
      { path: "/vehicles", component: page },
    ],
  });
  const Shell = defineComponent({
    setup() {
      const { pageTouch } = usePhoneFirst(ref(buildNavGroups("admin", null)));
      return () => [
        h(AppButton, { "data-test": "shell" }, { default: () => "Bell" }),
        h(TouchFloor, { when: pageTouch.value }, { default: () => h(RouterView) }),
      ];
    },
  });
  await router.push(path);
  const w = mount(Shell, { global: { plugins: [router] } });
  await flushPromises();
  return w;
}

async function buttonAt(path: string) {
  return (await mountAt(path)).find('[data-test="page"]').classes();
}

async function shellButtonAt(path: string) {
  return (await mountAt(path)).find('[data-test="shell"]').classes();
}

describe("the shop's touch floor", () => {
  it("is 48 px on a shop page under a coarse pointer — a tablet at any width", async () => {
    setPointer({ coarse: true, narrow: false });
    expect(await buttonAt("/shop/units")).toContain("h-12");
  });

  it("is 48 px on a shop page in a phone-wide window, whatever the pointer", async () => {
    setPointer({ coarse: false, narrow: true });
    expect(await buttonAt("/shop/units")).toContain("h-12");
  });

  it("keeps the desk's 36 px on a shop page with a mouse", async () => {
    setPointer({ coarse: false, narrow: false });
    expect(await buttonAt("/shop/units")).toContain("h-9");
  });
});

/** Q-IA21 (a), ruled 2026-11-29: an office page's own controls follow the floor below `md` only. */
describe("an office page's touch floor", () => {
  it("is 48 px in a phone-wide window, whatever the pointer", async () => {
    setPointer({ coarse: true, narrow: true });
    expect(await buttonAt("/vehicles")).toContain("h-12");
    setPointer({ coarse: false, narrow: true });
    expect(await buttonAt("/vehicles")).toContain("h-12");
  });

  it("keeps the desk's 36 px on a touched tablet in a wider window, and with a mouse", async () => {
    setPointer({ coarse: true, narrow: false });
    expect(await buttonAt("/vehicles")).toContain("h-9");
    setPointer({ coarse: false, narrow: false });
    expect(await buttonAt("/vehicles")).toContain("h-9");
  });
});

describe("the shell's touch floor", () => {
  it("is 48 px on every page under a touched window — the sidebar, the bell and Back are the same controls everywhere", async () => {
    setPointer({ coarse: true, narrow: false });
    expect(await shellButtonAt("/vehicles")).toContain("h-12");
    expect(await shellButtonAt("/shop/units")).toContain("h-12");
  });

  it("keeps the desk's 36 px with a mouse in a wide window, on a shop page too", async () => {
    setPointer({ coarse: false, narrow: false });
    expect(await shellButtonAt("/vehicles")).toContain("h-9");
    expect(await shellButtonAt("/shop/units")).toContain("h-9");
  });
});
