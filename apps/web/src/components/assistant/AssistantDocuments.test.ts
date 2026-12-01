import { afterEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import AssistantDocuments from "./AssistantDocuments.vue";
import { apiFetch } from "@/lib/api";

/**
 * The papers under an Ask 360 answer (owner 2026-12-01). Each Download asks the paper's own route — the one a
 * Files cell asks, which re-checks and audits — and follows the signed URL it returns; a refusal is a toast.
 */
const toastError = vi.fn();
vi.mock("@/stores/toast", () => ({ useToastStore: () => ({ success: vi.fn(), error: toastError }) }));
vi.mock("@/lib/api", () => ({ apiFetch: vi.fn() }));
const assign = vi.fn();
Object.defineProperty(window, "location", { value: { ...window.location, assign }, writable: true });
afterEach(() => vi.clearAllMocks());

const docs = [
  { id: "doc-1", label: "Vehicle registration", subject: "Truck 748", date: "2026-03-01" },
  { id: "doc-2", label: "Annual inspection", subject: "Truck 748", date: "2026-06-01" },
];

describe("AssistantDocuments", () => {
  it("lists each paper with whose it is and its date, and downloads through the paper's own route", async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ok: true, status: 200, data: { url: "https://signed.example/doc-1" } } as never);
    const w = mount(AssistantDocuments, { props: { documents: docs } });
    const rows = w.findAll("[data-test=assistant-document]");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.text()).toContain("Vehicle registration");
    expect(rows[0]!.text()).toContain("Truck 748 · 03/01/2026");
    await rows[0]!.find("button").trigger("click");
    await flushPromises();
    expect(apiFetch).toHaveBeenCalledWith("/api/compliance/documents/doc-1/download");
    expect(assign).toHaveBeenCalledWith("https://signed.example/doc-1");
  });

  it("a refused download is a toast with the route's own words, and nothing is followed", async () => {
    vi.mocked(apiFetch).mockResolvedValue({ ok: false, status: 403, error: { code: "forbidden", message: "You do not have access to this file." } } as never);
    const w = mount(AssistantDocuments, { props: { documents: docs } });
    await w.findAll("button")[1]!.trigger("click");
    await flushPromises();
    expect(toastError).toHaveBeenCalledWith("Could not download the document", "You do not have access to this file.");
    expect(assign).not.toHaveBeenCalled();
  });

  it("draws nothing for an answer with no papers", () => {
    expect(mount(AssistantDocuments, { props: { documents: [] } }).find("ul").exists()).toBe(false);
  });
});
