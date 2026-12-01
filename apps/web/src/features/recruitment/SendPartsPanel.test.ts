import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { VueQueryPlugin } from "@tanstack/vue-query";
import SendPartsPanel from "@/features/recruitment/SendPartsPanel.vue";

/**
 * "Send to applicant" (AS-4, D-AS9). Pinned: a part done — on the link or in the office — cannot be ticked;
 * the press sends exactly the ticked parts to the invitation's own endpoint; the permissions alone before
 * Part 1 are held with the server's own words; and the link sent comes back on screen once.
 */
const calls = vi.hoisted(() => [] as Array<{ path: string; body?: unknown }>);
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (path: string, init?: { body?: unknown }) => {
    calls.push({ path, body: init?.body });
    return { ok: true, data: { link: "https://fuelguard.test/apply/tok-parts", delivery: { sent: true, email: "d@x.test", reason: null }, requestedParts: ["documents"] } };
  }),
}));

const invitation = (over: Record<string, unknown> = {}) => ({
  id: "inv-1", driver_id: "d-1", email: "d@x.test", expires_at: "2099-01-01T00:00:00Z", consented_at: null,
  releases_completed_at: null, intake_completed_at: null, review_requested_at: null, approved_at: null,
  submitted_at: null, revoked_at: null, created_at: "2026-11-30T00:00:00Z", has_draft: false, requested_parts: [], ...over,
});

const mountWith = (over: Record<string, unknown> = {}) =>
  mount(SendPartsPanel, { props: { invitation: invitation(over) as never }, global: { plugins: [VueQueryPlugin] } });
const box = (w: ReturnType<typeof mountWith>, part: string) => w.find(`[data-part="${part}"] input[type='checkbox']`);
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };

beforeEach(() => { setActivePinia(createPinia()); calls.length = 0; });

describe("Send to applicant", () => {
  it("a part done in the office cannot be ticked, and says so", () => {
    const w = mountWith({ intake_completed_at: "2026-11-30T10:00:00Z", releases_completed_at: "2026-11-30T10:05:00Z" });
    expect(box(w, "part1").attributes("disabled")).toBeDefined();
    expect(box(w, "permissions").attributes("disabled")).toBeDefined();
    expect(box(w, "documents").attributes("disabled")).toBeUndefined();
    expect(w.find('[data-part="permissions"]').text()).toContain("Done");
  });

  it("sends exactly the ticked parts on this invitation, and shows the link once", async () => {
    const w = mountWith();
    await box(w, "documents").setValue(true);
    await w.find("[data-send-parts-button]").trigger("click");
    await settle();
    expect(calls).toEqual([{ path: "/api/recruitment/application-invites/inv-1/parts", body: { parts: ["documents"] } }]);
    expect(w.text()).toContain("tok-parts");
    // D-AS15: the applicant at the desk fills Part 1 on their own link, opened on the office's device.
    const open = w.find("[data-open-here]");
    expect(open.text()).toBe("Open it here");
    expect(open.attributes("href")).toContain("tok-parts");
    expect(open.attributes("rel")).toContain("noopener");
  });

  it("holds the permissions alone before Part 1, in the server's words, and sends nothing", async () => {
    const w = mountWith();
    await box(w, "permissions").setValue(true);
    expect(w.find("[data-send-parts-button]").attributes("disabled")).toBeDefined();
    expect(w.text()).toContain("signed after Part 1");
    await w.find("[data-send-parts-button]").trigger("click");
    expect(calls).toEqual([]);
  });

  it("says nothing has been sent for an applicant who was only added", () => {
    expect(mountWith().text()).toContain("Nothing has been sent yet.");
    expect(mountWith({ requested_parts: null }).text()).not.toContain("Nothing has been sent yet.");
  });
});
