import { describe, it, expect, vi, beforeEach } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { driverPlacements } from "@silvicom/shared";
import PacketCeremony from "@/features/apply/signing/PacketCeremony.vue";

/**
 * The packet on the one signing walk (D-HB12): the stop's page opened, the Sign here tag on its line,
 * and the tag is what signs. The viewer is stubbed as the bytes would answer (`PlaceWalk.test.ts`).
 */
vi.mock("@/features/apply/signing/SigningPageView.vue", () => ({
  default: {
    name: "SigningPageView",
    props: ["src", "page", "label", "places", "tagPlaceId"],
    emits: ["located", "loaded", "failed"],
    mounted(this: { $emit: (e: string, v?: unknown) => void; places: string[] }) {
      const box = { left: 10, top: 10, width: 40, height: 3 };
      const pageOf = Object.fromEntries(driverPlacements(null).map((p) => [p.id, p.page]));
      this.$emit("located", Object.fromEntries(this.places.map((id) => [id, { page: pageOf[id], box }])));
      this.$emit("loaded", 31);
    },
    template: "<div data-viewer :data-src='src' :data-page='page' :data-tag='tagPlaceId'><slot v-if='tagPlaceId' name='tag' /></div>",
  },
}));

const fetchMock = vi.hoisted(() => vi.fn());
vi.stubGlobal("fetch", fetchMock);
const TOKEN = "t".repeat(43);
const stops = () => driverPlacements(null).map((p) => ({ ...p, signedAt: null }));

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, status: 201, json: async () => ({ ok: true, signedCount: 1, complete: false }) });
});

describe("the packet on the one signing walk (D-HB12)", () => {
  it("opens the first stop's page, tags its line, and signs from the tag", async () => {
    const w = mount(PacketCeremony, {
      props: { token: TOKEN, stops: stops(), carrier: "Silvicom Inc", adoptions: { signature: "Susan Godfrey", initials: "SG" } },
    });
    await flushPromises();
    await w.findAll("button").find((b) => b.text() === "Use it")!.trigger("click");
    await flushPromises();
    const first = stops()[0]!;
    const viewer = w.find("[data-viewer]");
    expect(viewer.attributes("data-page")).toBe(String(first.page));
    expect(viewer.attributes("data-tag")).toBe(first.id);
    await viewer.find("button").trigger("click");
    await flushPromises();
    const marks = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/mark"));
    expect(marks).toHaveLength(1);
    expect(JSON.parse(String((marks[0]![1] as RequestInit).body)).placement_id).toBe(first.id);
  });
});

/**
 * §15.2 (D-DAP2): page 28 is the receipt for the carrier's drug and alcohol policy, so the policy is given
 * on the screen and Sign stays off until it has been opened. Every place before p28 is already signed, so
 * the walk resumes there.
 */
describe("page 28 gives the drug and alcohol policy", () => {
  const atPolicy = () => {
    const all = driverPlacements(null);
    const at = all.findIndex((p) => p.gives === "drug_alcohol_policy");
    return all.map((p, i) => ({ ...p, signedAt: i < at ? "2026-11-04T15:00:00Z" : null }));
  };
  const mountAtPolicy = async () => {
    const w = mount(PacketCeremony, {
      props: {
        token: TOKEN, stops: atPolicy(), carrier: "Silvicom Inc",
        adoptedMarks: { signature: "Susan Godfrey", initials: "SG" },
        adoptions: { signature: "Susan Godfrey", initials: "SG" },
      },
    });
    await flushPromises();
    // A resumed link: the marks are pinned, and the driver carries on with them.
    await w.findAll("button").find((b) => b.text() === "Carry on signing")!.trigger("click");
    await flushPromises();
    return w;
  };
  const signButtons = (w: Awaited<ReturnType<typeof mountAtPolicy>>) =>
    w.findAll("button").filter((b) => b.text() === "Sign here");

  it("offers the policy on the driver's own link, and keeps Sign off until it is opened", async () => {
    const walk = await mountAtPolicy();
    expect(walk.find("[data-viewer]").attributes("data-tag")).toBe("p28");
    const link = walk.find("[data-test=policy] a");
    expect(link.attributes("href")).toBe(`/api/public/application/${TOKEN}/drug-alcohol-policy.pdf`);
    expect(link.attributes("target")).toBe("_blank");
    expect(signButtons(walk).every((b) => b.attributes("disabled") !== undefined)).toBe(true);
    // On the line itself, where the driver is looking: the way to open Sign, not a greyed-out Sign
    // (owner's phone, 2026-12-01 — the link below the page was off screen and the walk read as stuck).
    const onLine = walk.find("[data-test=policy-on-line]");
    expect(onLine.attributes("href")).toBe(`/api/public/application/${TOKEN}/drug-alcohol-policy.pdf`);
    expect(onLine.attributes("target")).toBe("_blank");

    await link.trigger("click");
    expect(walk.find("[data-test=policy-on-line]").exists()).toBe(false);
    expect(signButtons(walk).length).toBeGreaterThan(0);
    expect(signButtons(walk).every((b) => b.attributes("disabled") === undefined)).toBe(true);
    await signButtons(walk)[0]!.trigger("click");
    await flushPromises();
    const marks = fetchMock.mock.calls.filter(([url]) => String(url).endsWith("/mark"));
    expect(JSON.parse(String((marks[0]![1] as RequestInit).body)).placement_id).toBe("p28");
  });

  it("keeps Sign open on the policy already opened when the phone reloads the walk", async () => {
    sessionStorage.clear();
    const first = await mountAtPolicy();
    await first.find("[data-test=policy-on-line]").trigger("click");
    first.unmount();

    const reloaded = await mountAtPolicy();
    expect(reloaded.find("[data-test=policy-on-line]").exists()).toBe(false);
    expect(signButtons(reloaded).every((b) => b.attributes("disabled") === undefined)).toBe(true);
    sessionStorage.clear();
  });

  it("asks for nothing to be opened at any other place", async () => {
    const w = mount(PacketCeremony, {
      props: { token: TOKEN, stops: stops(), carrier: "Silvicom Inc", adoptions: { signature: "Susan Godfrey", initials: "SG" } },
    });
    await flushPromises();
    await w.findAll("button").find((b) => b.text() === "Use it")!.trigger("click");
    await flushPromises();
    expect(w.find("[data-test=policy]").exists()).toBe(false);
    expect(w.find("[data-viewer] button").attributes("disabled")).toBeUndefined();
  });
});
