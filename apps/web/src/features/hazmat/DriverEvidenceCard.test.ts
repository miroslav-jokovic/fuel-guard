import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import type { HazmatLoadRow } from "@silvicom/shared";

/** D-LW7 — the office approves with the driver's BOL pages beside the record, then sees the truck on all four sides. */
const apiFetch = vi.hoisted(() => vi.fn(async () => ({
  ok: true, status: 200, data: { pages: [{ page: 1, url: "https://x/p1.jpg", pageClass: null, width: 10, height: 10 }, { page: 2, url: "https://x/p2.jpg", pageClass: null, width: 10, height: 10 }] },
})));
vi.mock("@/lib/api", () => ({ apiFetch }));
const DriverEvidenceCard = (await import("./DriverEvidenceCard.vue")).default;

const base = { id: "hz-1", status: "needs_review", source_read_id: "read-1", placard_photos: [] } as unknown as HazmatLoadRow;
const render = (load: HazmatLoadRow) =>
  mount(DriverEvidenceCard, { props: { load }, global: { plugins: [[VueQueryPlugin, { queryClient: new QueryClient() }]] } });

describe("DriverEvidenceCard", () => {
  it("shows the scanned BOL pages from the record's own read", async () => {
    const w = render(base);
    await flushPromises();
    expect(apiFetch).toHaveBeenCalledWith("/api/documents/reads/read-1");
    expect(w.findAll("img").map((i) => i.attributes("alt"))).toEqual(["BOL page 1", "BOL page 2"]);
    expect(w.text()).not.toContain("Placarded truck");
  });

  it("once approved, shows each side the driver sent and names the ones still missing", async () => {
    const w = render({ ...base, status: "cleared", placard_photos: [{ slot: "placard_front", url: "https://x/f.jpg", captured_at: null, uploaded_at: "2026-12-03T12:00:00Z" }] });
    await flushPromises();
    expect(w.text()).toContain("Placarded truck");
    expect(w.find('img[alt="Placard — front"]').exists()).toBe(true);
    expect(w.text().match(/Not sent/g)).toHaveLength(3);
  });

  it("renders nothing for a record the office wrote", () => {
    expect(render({ ...base, source_read_id: null }).html()).toBe("<!--v-if-->");
  });
});
