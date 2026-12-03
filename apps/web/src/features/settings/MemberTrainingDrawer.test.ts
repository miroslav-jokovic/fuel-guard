import { describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { ref } from "vue";

/** Q-LW6 (b): the office sees which training types are current for one person, and files the rest. */
vi.useFakeTimers({ now: new Date("2026-12-03T15:00:00Z"), toFake: ["Date"] });
const certs = ref([
  { kind: "hazmat_training", training_type: "general_awareness", issued_at: "2025-02-01" },
  { kind: "hazmat_training", training_type: "safety", issued_at: "2022-06-01" },
]);
vi.mock("@/composables/useCompliance", () => ({
  useCertificationsQuery: () => ({ data: certs, isLoading: ref(false), isError: ref(false), error: ref(null), isFetching: ref(false), refetch: vi.fn() }),
}));
vi.mock("@/components/files/RequirementDrawer.vue", () => ({ default: { props: ["open", "itemKey"], template: "<div data-testid='req' :data-open='open' :data-item='itemKey' />" } }));
vi.mock("@/components/SlideOver.vue", () => ({ default: { props: ["open"], template: "<section v-if='open'><slot /></section>" } }));
const MemberTrainingDrawer = (await import("./MemberTrainingDrawer.vue")).default;

const member = { userId: "u1", fullName: "Ana Dispatcher", email: "ana@example.com" } as never;

describe("MemberTrainingDrawer", () => {
  it("says per type whether it is current, expired or missing", () => {
    const text = mount(MemberTrainingDrawer, { props: { member } }).text();
    expect(text).toMatch(/general awareness\s*Current until/i);
    expect(text).toMatch(/safety\s*Expired/i);
    expect(text).toMatch(/function specific\s*Not on file/i);
  });

  it("opens the filing form for the type chosen", async () => {
    const w = mount(MemberTrainingDrawer, { props: { member } });
    const fileButtons = w.findAll("button").filter((b) => b.text() === "File");
    await fileButtons[0]!.trigger("click");
    expect(w.find("[data-testid=req]").attributes("data-item")).toMatch(/^training_/);
  });
});
