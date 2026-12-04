import { describe, expect, it, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { VueQueryPlugin } from "@tanstack/vue-query";
import type { DriverSentPaperDto } from "@silvicom/shared";

/**
 * Sent by drivers (DOC2, Q-DA4): hidden while nothing waits; each photo listed with its driver, its paper, its expiry
 * or "Reading…", and the review drawer told where the paper came from instead of a page range.
 */
const state = vi.hoisted(() => ({ items: [] as DriverSentPaperDto[] }));
const calls = vi.hoisted(() => [] as string[]);
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (path: string) => {
    calls.push(path);
    if (path.endsWith("/from-drivers")) return { ok: true, data: { items: state.items } };
    if (path.endsWith("/photo")) return { ok: true, data: { url: "https://signed/photo.png" } };
    return { ok: false, error: { message: "unexpected" } };
  }),
}));
vi.mock("@/stores/toast", () => ({ useToastStore: () => ({ success: vi.fn(), error: vi.fn() }) }));
vi.mock("./PaperReviewDrawer.vue", () => ({ default: { name: "PaperReviewDrawer", props: ["open", "item", "where"], emits: ["view", "close"], template: "<div />" } }));

import DriverSentPapers from "./DriverSentPapers.vue";
import DriverSentPapersLink from "./DriverSentPapersLink.vue";

const A = "3f2b9c1e-8d4a-4b6f-9e21-5c7a0d1e2f34";
const paper = (over: Partial<DriverSentPaperDto> = {}): DriverSentPaperDto => ({
  id: "p1", driverId: A, driverName: "Ann Driver", kind: "medical_card", issuedOn: "2026-06-30", expiresOn: "2028-06-30",
  title: "Medical Examiner's Certificate", unread: false, status: "pending", sentAt: "2026-12-04T15:00:00Z", reading: false, ...over,
});
const SlideOver = { props: ["open", "title"], template: "<div v-if='open' data-test='viewer'>{{ title }}<slot /></div>" };
const mountIt = async (c: unknown) => {
  const w = mount(c as never, { global: { plugins: [VueQueryPlugin], stubs: { SlideOver, RouterLink: { template: "<a><slot /></a>" } } } });
  await flushPromises();
  return w;
};

beforeEach(() => {
  calls.length = 0;
  state.items = [];
});

describe("DriverSentPapers (DOC2)", () => {
  it("shows nothing while no photo waits", async () => {
    const w = await mountIt(DriverSentPapers);
    expect(w.find('[data-testid="sent-by-drivers"]').exists()).toBe(false);
    expect((await mountIt(DriverSentPapersLink)).find('[data-testid="sent-by-drivers-link"]').exists()).toBe(false);
  });

  it("lists each photo with its paper and expiry, and says Reading… while the reader is on one", async () => {
    state.items = [paper(), paper({ id: "p2", driverName: "Bo Driver", kind: "cdl", title: null, expiresOn: null, reading: true })];
    const w = await mountIt(DriverSentPapers);
    const text = w.text();
    expect(text).toContain("Sent by drivers");
    expect(text).toContain("Ann Driver");
    expect(text).toContain("Medical Examiner's Certificate");
    expect(text).toContain("Reading…");
    expect((await mountIt(DriverSentPapersLink)).text()).toContain("2");
  });

  it("opens the drawer saying where the paper came from, and its View opens the photo", async () => {
    state.items = [paper()];
    const w = await mountIt(DriverSentPapers);
    await w.findAll("button").find((b) => b.text() === "Check and file")!.trigger("click");
    const drawer = w.findComponent({ name: "PaperReviewDrawer" });
    expect(drawer.props("item")).toMatchObject({ id: "p1" });
    expect(drawer.props("where")).toContain("Sent from the driver app");
    drawer.vm.$emit("view");
    await flushPromises();
    expect(calls).toContain("/api/compliance/paper-intake/items/p1/photo");
    expect(w.find('[data-test="viewer"] img').attributes("src")).toBe("https://signed/photo.png");
  });
});
