import { afterEach, describe, expect, it, vi } from "vitest";
import { h } from "vue";
import { enableAutoUnmount, mount, RouterLinkStub } from "@vue/test-utils";
import TouchFloor from "@/components/TouchFloor.vue";
import DoorLink from "./DoorLink.vue";

/**
 * A card's door is a control, not a word in a sentence, so it meets the 48 px touch floor
 * (DESIGN-SYSTEM-CONTRACT.md §9 rule 1; Q-IA21). D3's crawl measured the home page's paperwork arrows
 * at 26 × 18 on a phone (2026-11-29).
 */
vi.mock("@/composables/useOpens", () => ({ useOpens: () => () => true }));
enableAutoUnmount(afterEach);

const classesUnder = (when: boolean) =>
  mount({ render: () => h(TouchFloor, { when }, { default: () => h(DoorLink, { to: "/vehicles" }) }) }, {
    global: { stubs: { RouterLink: RouterLinkStub } },
  }).findComponent(RouterLinkStub).classes();

describe("a card's door under the touch floor", () => {
  it("is at least 48 × 48 px on a touched page", () => {
    expect(classesUnder(true)).toEqual(expect.arrayContaining(["min-h-12", "min-w-12"]));
  });

  it("keeps its compact size at a desk", () => {
    expect(classesUnder(false)).not.toContain("min-h-12");
  });
});
