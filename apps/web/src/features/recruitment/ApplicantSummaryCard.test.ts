import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { hiringChecklist, hiringStep, type Driver, type HiringChecklistInputs } from "@silvicom/shared";
import ApplicantSummaryCard from "@/features/recruitment/ApplicantSummaryCard.vue";

/**
 * The applicant page's summary (Applicants redesign, owner 2026-12-01). Pinned: it leads with the checklist's
 * OWN next step — the same fold, never a second computation — warns only when the move is the office's, and
 * opens that step from its button.
 */
const DRIVER = { id: "d1", full_name: "Ana Driver", phone: "+13125550100", status: "applicant" } as unknown as Driver;
const mountWith = (input: HiringChecklistInputs | null) =>
  mount(ApplicantSummaryCard, {
    props: { driver: DRIVER, checklist: input ? hiringChecklist(input) : null, invitedAt: "2026-11-01T00:00:00Z", email: "ana@example.test" },
  });

describe("the applicant summary", () => {
  it("names the checklist's next step and opens it from the button", async () => {
    const input: HiringChecklistInputs = { invitedAt: "2026-11-01T00:00:00Z", intake: { v2: true, completedAt: "2026-11-01T06:00:00Z" } };
    const fold = hiringChecklist(input);
    const w = mountWith(input);
    expect(w.find("[data-test=applicant-next]").text()).toContain(hiringStep(fold.next!).action);
    await w.find("[data-test=applicant-next-open]").trigger("click");
    expect((w.emitted("open")![0]![0] as { key: string }).key).toBe(fold.next);
  });

  it("shows the phone to call and the address to write to", () => {
    const w = mountWith({ invitedAt: "2026-11-01T00:00:00Z" });
    expect(w.text()).toContain("ana@example.test");
    // The number as written; `PhoneContact` makes it a call link on a touch device, as on every other page.
    expect(w.text()).toContain("(312) 555-0100");
    expect(w.text()).toContain("11/01/2026");
  });

  it("says nothing about a next step before the checklist has answered", () => {
    expect(mountWith(null).find("[data-test=applicant-next]").exists()).toBe(false);
  });
});
