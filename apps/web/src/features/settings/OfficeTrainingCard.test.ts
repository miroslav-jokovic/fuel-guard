import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";

/** Q-LW6 (b): Carrier records lists each office person's training in one line, naming what lapsed. */
vi.useFakeTimers({ now: new Date("2026-12-03T15:00:00Z"), toFake: ["Date"] });
const four = (issued: string) => ["general_awareness", "function_specific", "safety", "security_awareness"].map((t) => ({ training_type: t, issued_at: issued }));
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ apiFetch }));
vi.mock("./MemberTrainingDrawer.vue", () => ({ default: { props: ["member"], template: "<div data-testid='drawer' :data-who='member?.userId ?? \"\"' />" } }));
const OfficeTrainingCard = (await import("./OfficeTrainingCard.vue")).default;

describe("OfficeTrainingCard", () => {
  it("says who is current and names each lapsed type, and opens that person's training", async () => {
    apiFetch.mockResolvedValue({ ok: true, status: 200, data: { members: [
      { userId: "u1", fullName: "Ana", email: null, training: four("2025-01-10") },
      { userId: "u2", fullName: "Bo", email: null, training: four("2025-01-10").slice(0, 3) },
    ] } });
    const w = mount(OfficeTrainingCard, { global: { plugins: [[VueQueryPlugin, { queryClient: new QueryClient() }]] } });
    await flushPromises();
    expect(apiFetch).toHaveBeenCalledWith("/api/compliance/office-training");
    expect(w.text()).toContain("Ana");
    expect(w.text()).toContain("All current");
    expect(w.text()).toContain("Missing or expired: security awareness");
    await w.findAll("button")[1]!.trigger("click");
    expect(w.find("[data-testid=drawer]").attributes("data-who")).toBe("u2");
  });
});
