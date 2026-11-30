import { describe, it, expect, vi, beforeEach } from "vitest";
import { mount } from "@vue/test-utils";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";
import { createPinia, setActivePinia } from "pinia";
import { answerConfirm } from "@silvicom/ui/testing";
import { sectionAccess } from "@silvicom/shared";
import { formatDisplayDateTime } from "@silvicom/shared";
import { useToastStore } from "@/stores/toast";
import HandbookPanel from "@/features/recruitment/HandbookPanel.vue";
import { apiFetch } from "@/lib/api";

/**
 * The handbook's office screen (HANDBOOK-SIGNING-PLAN.md HB4). ⚠ Pins the ONE move each state
 * offers and the body each act posts — the server re-decides everything, and only the body says a
 * panel asked for the right thing.
 */
const REP = "11111111-2222-4333-8444-555555555555";
const ADDED = "22222222-3333-4444-8555-666666666666";
const state = vi.hoisted(() => ({
  handbook: null as unknown,
  reps: [] as unknown[],
  calls: [] as Array<{ url: string; method: string; body: unknown }>,
}));

vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (url: string, opts?: { method?: string; body?: unknown }) => {
    const method = opts?.method ?? "GET";
    if (method !== "GET") {
      state.calls.push({ url, method, body: opts?.body });
      if (method === "POST" && url.endsWith("/representatives")) {
        const added = { id: ADDED, full_name: "Ana Perić", title: "Safety manager", created_at: "" };
        state.reps = [...state.reps, added];
        return { ok: true, data: { representative: added } };
      }
      // The route answers Extend with the link's new expiry (handbook.ts), which the toast states.
      if (url.endsWith("/handbook/extend")) return { ok: true, data: { expiresAt: "2026-10-03T17:00:00.000Z", extended: true } };
      return { ok: true, data: {} };
    }
    if (url.endsWith("/representatives")) return { ok: true, data: { representatives: state.reps } };
    return { ok: true, data: { handbook: state.handbook } };
  }),
}));

// The session, in a recruiter's shoes from the shared matrix: the Representatives list offers its
// writes on `recruitment: manage` since it became `SignatoryRegister` (Q-AW42).
const session = vi.hoisted(() => ({ role: "recruiter", can: (_s: string): boolean => true }));
vi.mock("@/stores/session", () => ({ useSessionStore: () => session }));
session.can = (s: string) => sectionAccess("recruiter", s as never) === "manage";

const status = (over: Record<string, unknown> = {}) => ({
  canOpen: true, openedAt: null, driverSigned: [], driverComplete: false, filedAt: null,
  linkExpiresAt: "2099-01-01T00:00:00.000Z", ...over,
});

const settle = async (w: ReturnType<typeof mount>) => {
  for (let i = 0; i < 10; i++) {
    await w.vm.$nextTick();
    await new Promise((r) => setTimeout(r, 0));
  }
};
const mountPanel = () =>
  mount(HandbookPanel, { props: { driverId: "d1", done: false }, global: { plugins: [VueQueryPlugin] } });
const button = (w: ReturnType<typeof mount>, text: string) => w.findAll("button").find((b) => b.text().includes(text));

beforeEach(() => {
  setActivePinia(createPinia());
  state.calls = [];
  state.reps = [{ id: REP, full_name: "Miroslav Jokovic", title: "Safety manager", created_at: "" }];
});

describe("before the application is filed", () => {
  it("says the handbook comes after it, and offers nothing to press", async () => {
    state.handbook = status({ canOpen: false });
    const w = mountPanel();
    await settle(w);
    expect(w.text()).toContain("signed after the application");
    expect(button(w, "Extend the driver's link")).toBeUndefined();
  });
});

describe("no opening at the desk (D-AW16, C3s4b)", () => {
  it("never offers to open handbook signing: the envelope the office sent opened it", async () => {
    state.handbook = status({ openedAt: "2026-09-29T09:00:00Z" });
    const w = mountPanel();
    await settle(w);
    expect(w.text()).not.toContain("Open handbook signing");
    expect(w.text()).toContain("The driver has signed 0 of 5");
  });
});

describe("while the driver signs", () => {
  it("shows how many places are signed and offers no countersignature yet", async () => {
    state.handbook = status({ openedAt: "2026-09-25T11:00:00Z", driverSigned: ["h1", "h2"] });
    const w = mountPanel();
    await settle(w);
    expect(w.text()).toContain("The driver has signed 2 of 5");
    expect(button(w, "Countersign and file")).toBeUndefined();
  });
});

describe("keeping the driver's link alive (APPLICATION-FLOW-V2-PLAN.md A-2)", () => {
  it("shows when the link lapses and extends it, once the handbook is open", async () => {
    state.handbook = status({ openedAt: "2026-09-25T20:08:00Z", driverSigned: ["h1"] });
    const w = mountPanel();
    await settle(w);
    expect(w.text()).toContain("The driver's link is open until");
    await button(w, "Extend the driver's link")!.trigger("click");
    await settle(w);
    expect(state.calls).toEqual([{ url: "/api/recruitment/applicants/d1/handbook/extend", method: "POST", body: {} }]);
    // The date the server set — the carrier's lifetime from now (Q-AW41) — never a number restated here.
    const [toast] = useToastStore().toasts;
    expect([toast!.title, toast!.message]).toEqual(["Link extended", `The driver's link is open until ${formatDisplayDateTime("2026-10-03T17:00:00.000Z")}.`]);
  });

  it("says a lapsed link has expired, and still offers the extension", async () => {
    state.handbook = status({ openedAt: "2026-09-25T20:08:00Z", linkExpiresAt: "2026-09-20T00:00:00.000Z" });
    const w = mountPanel();
    await settle(w);
    expect(w.text()).toContain("The driver's link expired on");
    expect(button(w, "Extend the driver's link")).toBeDefined();
  });

  it("offers no extension once the handbook is filed", async () => {
    state.handbook = status({ openedAt: "t", filedAt: "2026-09-26T10:00:00Z", driverComplete: true, driverSigned: ["h1", "h2", "h3", "h4", "h5"] });
    const w = mountPanel();
    await settle(w);
    expect(button(w, "Extend the driver's link")).toBeUndefined();
  });
});

describe("countersigning", () => {
  it("posts the chosen Representative once the driver is done", async () => {
    state.handbook = status({ openedAt: "t", driverSigned: ["h1", "h2", "h3", "h4", "h5"], driverComplete: true });
    const w = mountPanel();
    await settle(w);
    const pick = w.findAllComponents({ name: "AppCombobox" })[0]!;
    pick.vm.$emit("update:modelValue", REP);
    await settle(w);
    await button(w, "Countersign and file")!.trigger("click");
    await settle(w);
    expect(state.calls).toEqual([
      { url: "/api/recruitment/applicants/d1/handbook/countersign", method: "POST", body: { representative_id: REP } },
    ]);
  });

  it("tells the office the same press signs the application's carrier lines (Q-HB1, D-HB7)", async () => {
    state.handbook = status({ openedAt: "t", driverSigned: ["h1", "h2", "h3", "h4", "h5"], driverComplete: true });
    const w = mountPanel();
    await settle(w);
    expect(w.text()).toContain("the application's four carrier lines (pages 18, 19 and 22)");
  });

  it("asks for a Representative first when there is none", async () => {
    state.reps = [];
    state.handbook = status({ openedAt: "t", driverSigned: ["h1", "h2", "h3", "h4", "h5"], driverComplete: true });
    const w = mountPanel();
    await settle(w);
    expect(w.text()).toContain("Add a representative");
    expect(button(w, "Countersign and file")).toBeUndefined();
  });

  it("countersigns with the Representative just added, without picking them again", async () => {
    state.reps = [];
    state.handbook = status({ openedAt: "t", driverSigned: ["h1", "h2", "h3", "h4", "h5"], driverComplete: true });
    const w = mountPanel();
    await settle(w);
    const inputs = w.findAll("input:not([type=file])");
    await inputs[0]!.setValue("Ana Perić");
    await inputs[1]!.setValue("Safety manager");
    const png = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], { type: "image/png" });
    w.findComponent({ name: "SignaturePad" }).vm.$emit("change", png);
    await settle(w);
    await button(w, "Add representative")!.trigger("click");
    await settle(w);
    await button(w, "Countersign and file")!.trigger("click");
    await settle(w);
    expect(state.calls.map((c) => [c.url, c.body && (c.body as { representative_id?: string }).representative_id])).toEqual([
      ["/api/recruitment/representatives", undefined],
      ["/api/recruitment/applicants/d1/handbook/countersign", ADDED],
    ]);
  });
});

describe("the Representatives (D-HB3)", () => {
  it("removes one by id", async () => {
    state.handbook = status({ canOpen: false });
    const w = mountPanel();
    await settle(w);
    const asked = answerConfirm(true);
    await button(w, "Remove")!.trigger("click");
    await settle(w);
    expect(asked).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: "Remove", tone: "danger" }));
    expect(state.calls).toEqual([{ url: `/api/recruitment/representatives/${REP}`, method: "DELETE", body: undefined }]);
  });
});

/**
 * D-US5: a handbook read that fails says so in a sentence and offers a Retry that asks the API again.
 * Before, the failure was a tinted line with no way back but the browser's reload, which resets
 * everything else the recruiter had open. `retry: false` so the first failure is the one shown.
 */
describe("when the handbook read fails (D-US5)", () => {
  it("says what could not be loaded, and Retry asks the API again", async () => {
    const real = vi.mocked(apiFetch).getMockImplementation()!;
    let failing = true;
    const asked = (): number =>
      vi.mocked(apiFetch).mock.calls.filter(([u, o]) => String(u).includes("/handbook") && !(o as { method?: string } | undefined)?.method).length;
    vi.mocked(apiFetch).mockImplementation(((url: string, opts?: { method?: string }) =>
      failing && !opts?.method && url.includes("/handbook")
        ? Promise.resolve({ ok: false, status: 500, data: null, error: { message: "The API is down." } })
        : real(url as never, opts as never)) as never);
    try {
      const w = mount(HandbookPanel, {
        props: { driverId: "d1", done: false },
        global: {
          plugins: [[VueQueryPlugin, { queryClient: new QueryClient({ defaultOptions: { queries: { retry: false } } }) }]],
        },
      });
      await settle(w as never);
      expect(w.text()).toContain("Could not load where the handbook stands.");
      const before = asked();
      failing = false;
      await w.findAll("button").find((b) => b.text().trim() === "Retry")!.trigger("click");
      await settle(w as never);
      expect(asked()).toBe(before + 1);
      expect(w.text()).not.toContain("Could not load where the handbook stands.");
    } finally {
      vi.mocked(apiFetch).mockImplementation(real);
    }
  });
});

describe("signed on paper (AS-5, D-AS3)", () => {
  it("offers the paper upload while the step is open, and not once the link has filed the handbook", async () => {
    state.handbook = status({ canOpen: false });
    let w = mountPanel();
    await settle(w);
    expect(w.find('[data-testid="handbook-paper"]').exists()).toBe(true);
    state.handbook = status({ driverComplete: true, filedAt: "2026-09-30T10:00:00Z" });
    w = mountPanel();
    await settle(w);
    expect(w.find('[data-testid="handbook-paper"]').exists()).toBe(false);
  });

  it("a done step with nothing filed on the link says the handbook is on paper, not that it opens later", async () => {
    state.handbook = status({ canOpen: false });
    const w = mount(HandbookPanel, { props: { driverId: "d1", done: true }, global: { plugins: [VueQueryPlugin] } });
    await settle(w);
    expect(w.get('[data-testid="handbook-on-paper"]').text()).toContain("signed on paper");
    expect(w.text()).not.toContain("signed after the application");
    expect(w.find('[data-testid="handbook-paper"]').exists()).toBe(false);
  });
});
