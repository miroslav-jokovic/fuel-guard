import { describe, expect, it, vi } from "vitest";
import { computed, ref } from "vue";
import { mount } from "@vue/test-utils";
import type { DqFileSummary } from "@silvicom/shared";
import DriverAttentionCard from "./DriverAttentionCard.vue";

/**
 * The driver page's Needs attention card (DRIVER-PAGE-REDESIGN-PLAN D-DP5). Pinned: it reads the
 * file the File tab reads (`useDriverFile`), shows the three worst items with their dates, offers the
 * rest as one link to the File tab, and a clean file is one quiet line.
 */
const file = ref<Partial<DqFileSummary>>({ items: [] });
vi.mock("./useDriverFile", () => ({
  useDriverFile: () => ({
    loading: ref(false), errorMessage: ref(null), retrying: ref(false), retry: vi.fn(),
    today: computed(() => "2026-12-05"), file: computed(() => file.value),
  }),
}));
const item = (key: string, state: string, goodUntil: string | null = null) => ({
  spec: { key, label: key.toUpperCase(), citation: "", group: "hiring" }, state, goodUntil, evidenceDate: null,
});

describe("DriverAttentionCard", () => {
  it("lists the three worst items, worst first, and links the rest to the File tab", async () => {
    file.value = { items: [item("cdl", "current"), item("med", "expiring", "2026-12-20"), item("mvr", "missing"), item("psp", "missing"), item("app", "expired", "2026-11-01")] } as never;
    const w = mount(DriverAttentionCard, { props: { driverId: "d1" } });
    const rows = w.findAll("li").map((l) => l.text());
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("Expired");
    expect(rows[0]).toContain("Expired 11/01/2026");
    expect(w.text()).not.toContain("CDL");
    const link = w.findAll("button").find((b) => b.text().startsWith("Open the file"))!;
    expect(link.text()).toBe("Open the file · 1 more");
    await link.trigger("click");
    expect(w.emitted("openFile")).toHaveLength(1);
  });

  it("is one quiet line when nothing needs attention", () => {
    file.value = { items: [item("cdl", "current")] } as never;
    const w = mount(DriverAttentionCard, { props: { driverId: "d1" } });
    expect(w.text()).toBe("Nothing needs attention. The file is complete.");
  });
});
