import { describe, expect, it, vi, beforeEach } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import { VueQueryPlugin } from "@tanstack/vue-query";
import type { UnitPaperReviewResponse, UnitPaperRow } from "@silvicom/shared";

/**
 * Vehicles › Papers to check (UNIT-RECORDS-PLAN UR2): the unread backlog offered to the reader, "Accept all
 * that agree" sending exactly the agreeing papers as proposed with `bulk`, and one paper corrected and
 * accepted through the drawer.
 */
const calls = vi.hoisted(() => [] as Array<{ path: string; method: string; body?: unknown }>);
const state = vi.hoisted(() => ({ review: null as unknown }));
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (path: string, init?: { method?: string; body?: unknown }) => {
    calls.push({ path, method: init?.method ?? "GET", body: init?.body });
    if (path.endsWith("/unit-papers")) return { ok: true, data: state.review };
    if (path.endsWith("/unit-papers/read")) return { ok: true, data: { queued: true } };
    if (path.endsWith("/unit-papers/accept")) {
      const items = (init?.body as { items: Array<{ id: string }> }).items;
      return { ok: true, data: { accepted: items.map((i) => i.id), refused: [] } };
    }
    return { ok: false, error: { message: "unexpected" } };
  }),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/stores/toast", () => ({ useToastStore: () => toast }));
vi.mock("@/components/ui/PageHeader.vue", () => ({ default: { template: "<header />" } }));

import UnitPapersPage from "./UnitPapersPage.vue";

const T = "3f2b9c1e-8d4a-4b6f-9e21-5c7a0d1e2f34";
const row = (id: string, over: Partial<UnitPaperRow> = {}): UnitPaperRow => ({
  id, documentId: `doc-${id}`, subjectType: "tractor", subjectId: T, unitNumber: "512", filedKind: "annual_inspection",
  group: "agree", kind: "annual_inspection", issuedOn: "2025-10-01", expiresOn: "2026-10-01", readKind: null, mcleodExpiresOn: "2026-10-01", ...over,
});
const review = (rows: UnitPaperRow[], notYetQueued = 0): UnitPaperReviewResponse => {
  const counts = { agree: 0, disagree: 0, history: 0, unread: 0, reading: 0 };
  for (const r of rows) counts[r.group] += 1;
  return { rows, counts, notYetQueued };
};

async function mountPage() {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/vehicles/papers", component: { template: "<div/>" } }, { path: "/vehicles/:id", component: { template: "<div/>" } }] });
  await router.push("/vehicles/papers");
  await router.isReady();
  const w = mount(UnitPapersPage, { global: { plugins: [router, VueQueryPlugin], stubs: { SlideOver: { props: ["open", "title"], template: "<div v-if='open' data-test='drawer'><slot /><slot name='footer' /></div>" }, teleport: true } } });
  await flushPromises();
  return w;
}
const button = (w: Awaited<ReturnType<typeof mountPage>>, text: string) => w.findAll("button").find((b) => b.text().includes(text));

beforeEach(() => {
  calls.length = 0;
  toast.success.mockReset();
  toast.error.mockReset();
});

describe("UnitPapersPage", () => {
  it("offers the unread backlog to the reader", async () => {
    state.review = review([], 1359);
    const w = await mountPage();
    expect(w.text()).toContain("1359 papers on file have not been read yet.");
    await button(w, "Read the papers on file")!.trigger("click");
    await flushPromises();
    expect(calls.some((c) => c.path.endsWith("/unit-papers/read") && c.method === "POST")).toBe(true);
  });

  it("accepts all that agree, as proposed, in bulk — and nothing else", async () => {
    state.review = review([row("a"), row("b", { group: "disagree", mcleodExpiresOn: "2026-11-01" }), row("c", { group: "history" })]);
    const w = await mountPage();
    await button(w, "Accept all 1 that agree")!.trigger("click");
    await flushPromises();
    const sent = calls.find((c) => c.path.endsWith("/unit-papers/accept"))!;
    expect(sent.body).toEqual({ bulk: true, items: [{ id: "a", kind: "annual_inspection", issuedOn: "2025-10-01", expiresOn: "2026-10-01" }] });
    expect(toast.success).toHaveBeenCalledWith("1 paper accepted", expect.any(String));
  });

  it("does not offer a bulk accept when nothing agrees", async () => {
    state.review = review([row("b", { group: "disagree" })]);
    const w = await mountPage();
    expect(button(w, "that agree")).toBeUndefined();
  });

  it("checks one paper: the drawer opens on the proposal, and Accept sends it one at a time", async () => {
    state.review = review([row("b", { group: "disagree", mcleodExpiresOn: "2026-11-01" })]);
    const w = await mountPage();
    await button(w, "Check")!.trigger("click");
    await flushPromises();
    expect(w.find("[data-test='drawer']").text()).toContain("McLeod says");
    await button(w, "Accept")!.trigger("click");
    await flushPromises();
    const sent = calls.find((c) => c.path.endsWith("/unit-papers/accept"))!;
    expect(sent.body).toEqual({ bulk: false, items: [{ id: "b", kind: "annual_inspection", issuedOn: "2025-10-01", expiresOn: "2026-10-01" }] });
  });
});
