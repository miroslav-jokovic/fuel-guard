import { beforeEach, describe, expect, it, vi } from "vitest";
import { ref } from "vue";
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { answerConfirm } from "@silvicom/ui/testing";
import { defaultInspectionItems, deriveInspectionOutcome, INSPECTION_ITEMS } from "@silvicom/shared";

/**
 * The inspection form's verdict (plan step A7's Done-when).
 *
 * ── WHAT THIS FILE IS FOR, AND IT IS ONLY ONE THING ────────────────────────────────────────────
 * The banner on this page must be the SERVER'S OWN answer. `deriveInspectionOutcome` is the function
 * the finalize route runs before it writes anything and the one that decides what the renderer
 * stamps; a banner computed any other way is a second answer to a regulatory question, and the first
 * time the two disagreed the inspector would believe the screen.
 *
 * So these tests do not assert "shows PASS" against a hand-written expectation. They compute the
 * expectation with the shared function and assert the page agrees — which fails if the page ever
 * grows its own opinion.
 */

interface Row {
  key: string;
  result: "ok" | "needs_repair" | "na";
  source: "default" | "inspector";
  repairedAt: string | null;
  note: string | null;
}

const items = (over: Record<string, string> = {}): Row[] =>
  defaultInspectionItems("tractor").map((i) => ({
    key: i.key,
    result: (over[i.key] ?? i.result) as Row["result"],
    source: "default",
    repairedAt: null,
    note: null,
  }));

const state = vi.hoisted(() => ({
  admin: { value: true },
  data: { value: null as unknown },
  patch: { mutate: vi.fn(), isPending: { value: false } },
  finalize: { mutate: vi.fn(), isPending: { value: false }, error: { value: null } },
  correct: { mutateAsync: vi.fn(async () => "insp_2"), isPending: { value: false } },
  discard: { mutateAsync: vi.fn(async () => undefined), isPending: { value: false } },
}));

const routerSpy = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));

vi.mock("vue-router", () => ({
  useRoute: () => ({ params: { id: "insp_1" } }),
  useRouter: () => routerSpy,
}));
vi.mock("@/features/maintenance/useAnnualInspections", () => ({
  useInspectionQuery: () => ({
    data: state.data,
    isLoading: ref(false),
    isError: ref(false),
    error: ref(null),
    refetch: vi.fn(),
  }),
  usePatchInspection: () => state.patch,
  useFinalizeInspection: () => state.finalize,
  useCorrectInspection: () => state.correct,
  useDiscardInspection: () => state.discard,
}));
vi.mock("@/lib/api", () => ({ fetchObjectUrl: vi.fn(async () => "blob:x") }));
// `admin` is a REF the tests move, because the delete control is the one thing on this page gated on
// the role rather than the section — a technician certifies inspections, they do not destroy the
// record of one (D-AVI29).
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: () => true, admin: state.admin.value }) }));
// The page names the carrier on the in-house option of the "performed by" control, which is a real
// vue-query hook — stubbed here rather than plumbing a QueryClient through a test about verdicts.
vi.mock("@/composables/useOrgSettings", () => ({
  useOrgSettingsQuery: () => ({ data: ref({ name: "Silvicom Inc" }) }),
}));

const AnnualInspectionFormPage = (await import("@/pages/AnnualInspectionFormPage.vue")).default;

const inspection = (over: Record<string, unknown> = {}) => ({
  id: "insp_1",
  subject_type: "tractor",
  subject_id: "v-1",
  inspected_on: "2026-06-16",
  status: "draft",
  outcome: null,
  next_due_on: null,
  decal_serial: "610641628",
  inspector_id: "i-1",
  document_id: null,
  vehicle_identification_method: "vin",
  vehicle_identification_value: "3AKJHHDR7RSUX1186",
  inspection_agency_location: null,
  other_conditions: null,
  catalogue_version: "1.0.0",
  ...over,
});

beforeEach(() => {
  setActivePinia(createPinia());
  state.finalize.mutate.mockClear();
  state.correct.mutateAsync.mockClear();
  state.discard.mutateAsync.mockClear();
  state.admin.value = true;
});

const mountPage = (its: Row[], over: Record<string, unknown> = {}) => {
  state.data.value = { inspection: inspection(over), items: its };
  return mount(AnnualInspectionFormPage, {
    global: {
      stubs: { PageHeader: true, AppDateField: true, PrintInspectionDrawer: true, DeleteInspectionDrawer: true },
    },
  });
};

describe("the verdict is the shared function's, not the page's", () => {
  it("agrees with deriveInspectionOutcome on a clean report", () => {
    const its = items();
    const expected = deriveInspectionOutcome(its, "2026-06-16");
    expect(expected.ok && expected.outcome).toBe("pass");
    expect(mountPage(its).text()).toContain("PASSED");
  });

  it("agrees with it on an unrepaired defect", () => {
    const its = items({ "brake.hose": "needs_repair" });
    const expected = deriveInspectionOutcome(its, "2026-06-16");
    expect(expected.ok && expected.outcome).toBe("fail");
    const text = mountPage(its).text();
    expect(text).toContain("FAILED");
    expect(text).toContain("1 part(s) need repair");
  });

  it("agrees with it once that defect carries a repair date", () => {
    const its = items().map((i) =>
      i.key === "brake.hose" ? { ...i, result: "needs_repair" as const, repairedAt: "2026-06-17" } : i,
    );
    const expected = deriveInspectionOutcome(its, "2026-06-16");
    expect(expected.ok && expected.outcome).toBe("pass");
    expect(mountPage(its).text()).toContain("PASSED");
  });

  it("says it is not ready when a component has no result, rather than guessing (D-AVI5)", () => {
    const its = items().slice(0, 40);
    expect(deriveInspectionOutcome(its, "2026-06-16").ok).toBe(false);
    expect(mountPage(its).text()).toContain("Not ready to complete");
  });

  it("offers no control that SETS the verdict — there is no such field anywhere", () => {
    const w = mountPage(items());
    // Every button on the page is a component answer, the preview, or certify. None of them is
    // "mark this report as passed", and the day one appears this fails.
    const labels = w.findAll("button").map((b) => b.text());
    for (const label of labels) {
      expect([
        "OK", "Repair", "N/A", "Preview the printed page", "Complete inspection", "Print",
        "Record a correction", "Discard", "Delete this record",
      ]).toContain(label);
    }
  });
});

describe("completing is irreversible, so it is confirmed the way this app confirms things", () => {
  const complete = async (w: ReturnType<typeof mountPage>) => {
    await w.findAll("button").find((b) => b.text() === "Complete inspection")!.trigger("click");
    await flushPromises();
  };

  it("does NOT finalize when the confirmation is declined", async () => {
    answerConfirm(false);
    await complete(mountPage(items()));
    expect(state.finalize.mutate).not.toHaveBeenCalled();
  });

  it("finalizes when it is accepted, and says what is being recorded", async () => {
    const spy = answerConfirm(true);
    await complete(mountPage(items()));
    expect(state.finalize.mutate).toHaveBeenCalled();
    // The sentence has to carry the verdict and the fact that it cannot be undone — a bare
    // "Are you sure?" tells somebody nothing they did not already know. Red, with its own verb (D-US7).
    const asked = spy.mock.calls[0]![0];
    expect(asked.title).toContain("PASSED");
    expect(asked.message).toContain("cannot be edited");
    expect(asked).toMatchObject({ confirmLabel: "Complete inspection", tone: "danger" });
  });

  it("warns in the confirmation when parts still carry their opening answer", async () => {
    const spy = answerConfirm(false);
    await complete(mountPage(items()));
    expect(spy.mock.calls[0]![0].message).toMatch(/\d+ part\(s\) still carry/);
  });
});

describe("a certified report is read-only (D-AVI4)", () => {
  const final = { status: "final", outcome: "pass", next_due_on: "2027-06-16", document_id: "doc-1" };

  it("shows the filed verdict and says a correction is a new inspection", () => {
    const text = mountPage(items(), final).text();
    expect(text).toContain("PASSED");
    expect(text).toContain("cannot be edited");
  });

  it("disables every component control", () => {
    const w = mountPage(items(), final);
    const answers = w.findAll("button").filter((b) => ["OK", "Repair", "N/A"].includes(b.text()));
    expect(answers.length).toBe(INSPECTION_ITEMS.length * 3);
    expect(answers.every((b) => b.attributes("disabled") !== undefined)).toBe(true);
  });

  it("offers a CORRECTION, because a completed report cannot be edited (D-AVI4)", async () => {
    const spy = answerConfirm(true);
    const w = mountPage(items(), final);
    await w.findAll("button").find((b) => b.text() === "Record a correction")!.trigger("click");
    await flushPromises();
    // Without this the immutability rule has no escape hatch and the column that records the link
    // is never written — which is exactly what shipped for a week.
    expect(state.correct.mutateAsync).toHaveBeenCalledWith("insp_1");
    // Not red: the completed report is kept, nothing is lost (D-US7).
    expect(spy.mock.calls[0]![0]).toMatchObject({ title: "Start a correction?", confirmLabel: "Start correction" });
    expect(spy.mock.calls[0]![0].tone).toBeUndefined();
  });

  it("starts no correction when the question is declined", async () => {
    answerConfirm(false);
    const w = mountPage(items(), final);
    await w.findAll("button").find((b) => b.text() === "Record a correction")!.trigger("click");
    await flushPromises();
    expect(state.correct.mutateAsync).not.toHaveBeenCalled();
  });

  it("does not offer to discard a completed inspection", () => {
    const labels = mountPage(items(), final).findAll("button").map((b) => b.text());
    expect(labels).not.toContain("Discard");
  });

  it("offers printing rather than a complete button", () => {
    const labels = mountPage(items(), final).findAll("button").map((b) => b.text());
    expect(labels).toContain("Print");
    expect(labels).not.toContain("Complete inspection");
  });

  it("does NOT offer a preview of a report that is already filed", () => {
    // A preview is drawn now; a filed report serves the bytes it was certified with. Offering both
    // put two different-looking pages one button apart and read as a broken template — which is how
    // it was reported on 2026-09-01. Preview is what you look at BEFORE certifying (D-AVI14).
    const labels = mountPage(items(), final).findAll("button").map((b) => b.text());
    expect(labels).not.toContain("Preview the printed page");
  });
});

describe("destroying the record is admin-only and separate from Discard (D-AVI29)", () => {
  it("offers it to an admin, on a draft and on a filed report alike", () => {
    const filed = { status: "final", outcome: "pass", next_due_on: "2027-06-16", document_id: "doc-1" };
    for (const over of [{}, filed]) {
      const labels = mountPage(items(), over).findAll("button").map((b) => b.text());
      expect(labels, JSON.stringify(over)).toContain("Delete this record");
    }
  });

  it("does NOT offer it to somebody who can only manage maintenance", () => {
    // `can("maintenance")` is still true here — a technician certifies inspections. What they must
    // not have is the control that destroys the record of one. If this ever starts passing because
    // the button moved to `session.can`, the API still refuses, and the office gets a 403 instead of
    // a hidden button.
    state.admin.value = false;
    const labels = mountPage(items()).findAll("button").map((b) => b.text());
    expect(labels).not.toContain("Delete this record");
    expect(labels).toContain("Discard");
  });
});

describe("a draft can be abandoned", () => {
  it("discards on confirmation, and only while it is a draft", async () => {
    const spy = answerConfirm(true);
    const w = mountPage(items());
    await w.findAll("button").find((b) => b.text() === "Discard")!.trigger("click");
    await flushPromises();
    expect(state.discard.mutateAsync).toHaveBeenCalledWith("insp_1");
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: "Discard", tone: "danger" }));
    // Replaced, not pushed: the discarded draft must not stay a step Back can return to.
    expect(routerSpy.replace).toHaveBeenCalledWith({ name: "annual-inspections" });
    expect(routerSpy.push).not.toHaveBeenCalledWith({ name: "annual-inspections" });
  });

  it("does nothing when the confirmation is declined", async () => {
    answerConfirm(false);
    const w = mountPage(items());
    await w.findAll("button").find((b) => b.text() === "Discard")!.trigger("click");
    await flushPromises();
    expect(state.discard.mutateAsync).not.toHaveBeenCalled();
  });
});

describe("what the inspector is told about the pre-fill (D-AVI13)", () => {
  it("counts the components still carrying the answer the form opened with", () => {
    const text = mountPage(items()).text();
    expect(text).toMatch(/\d+ part\(s\) still on the opening answer/);
  });

  it("stops counting them as they are answered", () => {
    const touched: Row[] = items().map((i, n) => (n < 10 ? { ...i, source: "inspector" } : i));
    const before = mountPage(items()).text().match(/(\d+) part\(s\) still on the opening answer/)?.[1];
    const after = mountPage(touched).text().match(/(\d+) part\(s\) still on the opening answer/)?.[1];
    expect(Number(after)).toBe(Number(before) - 10);
  });
});

describe("the header block the item rows do not carry", () => {
  const stickerInput = (w: ReturnType<typeof mountPage>) => {
    const label = w.findAll("label").find((l) => l.text().startsWith("Sticker number"))!;
    return w.find(`#${label.attributes("for")}`);
  };

  it("lets a decal applied at the end of the job be recorded on the report itself", async () => {
    // The drawer asks for it at the start because that is when the sticker is usually in hand — but
    // a decal that goes on once the truck is back together would otherwise have nowhere to be typed,
    // and the register's "Decal" column would keep reading "—" for a report that has one.
    const w = mountPage(items());
    await stickerInput(w).setValue("610685784");
    expect(state.patch.mutate).toHaveBeenCalledWith({ decalSerial: "610685784" });
  });

  it("says so when a passing report has no sticker number", () => {
    // Not a refusal — §396.21(a)'s six required contents do not include a decal, and whether a PASS
    // should REQUIRE one is the owner's open question (plan §6 Q7). This is the half that can ship
    // without deciding it: the office is told while the sticker is still to hand.
    expect(mountPage(items(), { decal_serial: null }).text()).toContain("No sticker number recorded");
  });

  it("says nothing about the sticker once one is recorded", () => {
    // The fixture carries 610641628 — the serial off the office's own tractor 654 report.
    expect(mountPage(items()).text()).not.toContain("No sticker number recorded");
  });

  it("is read-only on a completed report, like every other control on it (D-AVI4)", () => {
    const w = mountPage(items(), { status: "final", outcome: "pass", next_due_on: "2027-06-16" });
    expect(stickerInput(w).attributes("disabled")).toBeDefined();
  });
});
