import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import { UNIT_COVER_SHEETS_MAX } from "@silvicom/shared";
import UnitCoverSheetButton from "./UnitCoverSheetButton.vue";

/**
 * "Print scan cover sheets" on Vehicles and Trailers (UNIT-PAPER-INTAKE-PLAN UPI2): the ticked units go to
 * the unit sheet route under their own subject, and a print larger than one scan file is refused here.
 */
const fetchObjectUrl = vi.hoisted(() => vi.fn(async () => "blob:unit-sheets"));
vi.mock("@/lib/api", () => ({ fetchObjectUrl }));
const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
vi.mock("@/stores/toast", () => ({ useToastStore: () => toast }));

const T = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

beforeEach(() => {
  fetchObjectUrl.mockClear();
  toast.success.mockReset();
  toast.error.mockReset();
  URL.revokeObjectURL = vi.fn();
});

describe("UnitCoverSheetButton", () => {
  it("asks for the trucks' sheets as trucks, and says what to do with them", async () => {
    const w = mount(UnitCoverSheetButton, { props: { subject: "tractor", ids: [T] } });
    await w.find("button").trigger("click");
    await flushPromises();
    expect(fetchObjectUrl).toHaveBeenCalledWith("/api/compliance/unit-cover-sheets", { method: "POST", body: { tractorIds: [T] } });
    expect(toast.success).toHaveBeenCalledWith("Cover sheets ready", expect.stringContaining("that truck's papers"));
  });

  it("asks for the trailers' sheets as trailers", async () => {
    const w = mount(UnitCoverSheetButton, { props: { subject: "trailer", ids: [T, T] } });
    await w.find("button").trigger("click");
    await flushPromises();
    expect(fetchObjectUrl).toHaveBeenCalledWith("/api/compliance/unit-cover-sheets", { method: "POST", body: { trailerIds: [T, T] } });
  });

  it("refuses more sheets than one print holds, without asking the server", async () => {
    const w = mount(UnitCoverSheetButton, { props: { subject: "tractor", ids: Array.from({ length: UNIT_COVER_SHEETS_MAX + 1 }, () => T) } });
    await w.find("button").trigger("click");
    await flushPromises();
    expect(fetchObjectUrl).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalled();
  });
});
