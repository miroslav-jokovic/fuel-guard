import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { VueQueryPlugin } from "@tanstack/vue-query";
import { AppDateField } from "@silvicom/ui";
import FileDropzone from "@/components/ui/FileDropzone.vue";
import PaperApplicationPanel from "@/features/recruitment/PaperApplicationPanel.vue";

/**
 * "Signed on paper" (AS-5, D-AS6). Pinned: nothing is sent until there is both a date and a scan; the press
 * uploads the scan through the applicant's paper-application door and files it with the date written on
 * the paper; an application already on file says so and offers a better copy instead of the form.
 */
const calls = vi.hoisted(() => ({ uploads: [] as string[], posts: [] as Array<{ path: string; body?: unknown }> }));
vi.mock("@/features/recruitment/useHiringEvidence", () => ({
  uploadScanThrough: vi.fn(async (base: string) => {
    calls.uploads.push(base);
    return "doc-1";
  }),
}));
vi.mock("@/lib/api", () => ({
  apiFetch: vi.fn(async (path: string, init?: { body?: unknown }) => {
    calls.posts.push({ path, body: init?.body });
    return { ok: true, data: { recordId: "rec-1", documentId: "doc-1", invitationId: "inv-1", replacedDocumentId: null } };
  }),
}));

const invitation = (over: Record<string, unknown> = {}) => ({
  id: "inv-1", driver_id: "d-1", email: null, expires_at: "2099-01-01T00:00:00Z", revoked_at: null, submitted_at: null,
  created_at: "2026-11-30T00:00:00Z", has_draft: false, requested_parts: [], paper_application_recorded_at: null, ...over,
});
const mountWith = (over: Record<string, unknown> = {}) =>
  mount(PaperApplicationPanel, { props: { invitation: invitation(over) as never }, global: { plugins: [VueQueryPlugin] } });
const save = (w: ReturnType<typeof mountWith>) => w.find("[data-paper-application-save]");
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0)); };

beforeEach(() => {
  setActivePinia(createPinia());
  calls.uploads.length = 0;
  calls.posts.length = 0;
});

describe("Signed on paper", () => {
  it("cannot be pressed until there is a date and a scan", async () => {
    const w = mountWith();
    expect(save(w).attributes("disabled")).toBeDefined();
    w.findComponent(FileDropzone).vm.$emit("files", [new File(["%PDF"], "application.pdf", { type: "application/pdf" })]);
    await w.vm.$nextTick();
    expect(save(w).attributes("disabled")).toBeDefined();
    w.findComponent(AppDateField).vm.$emit("update:modelValue", "2026-11-28");
    await w.vm.$nextTick();
    expect(save(w).attributes("disabled")).toBeUndefined();
  });

  it("uploads through the applicant's paper-application door and files the date written on the paper", async () => {
    const w = mountWith();
    w.findComponent(FileDropzone).vm.$emit("files", [new File(["%PDF"], "application.pdf", { type: "application/pdf" })]);
    w.findComponent(AppDateField).vm.$emit("update:modelValue", "2026-11-28");
    await w.vm.$nextTick();
    await save(w).trigger("click");
    await settle();
    expect(calls.uploads).toEqual(["/api/recruitment/applicants/d-1/paper-application"]);
    expect(calls.posts).toEqual([
      { path: "/api/recruitment/applicants/d-1/paper-application", body: { document_id: "doc-1", signed_on: "2026-11-28" } },
    ]);
  });

  it("an application already on paper says so, and offers a better copy rather than the upload form", async () => {
    const w = mountWith({ paper_application_recorded_at: "2026-11-30T15:00:00Z" });
    expect(w.text()).toContain("was uploaded");
    expect(w.find("[data-paper-application-save]").exists()).toBe(false);
    await w.findAll("button").find((b) => b.text() === "Upload a better copy")!.trigger("click");
    expect(w.find("[data-paper-application-save]").exists()).toBe(true);
  });
});
