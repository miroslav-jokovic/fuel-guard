import { describe, expect, it, vi } from "vitest";
import { flushPromises, mount } from "@vue/test-utils";
import AppDecisionForm from "./AppDecisionForm.vue";

/**
 * The drawer's decision (small-screen page audit, 2026-11-28): one choice, its outcome only when the
 * choice closes the record, a note, one Save. These pin the three refusals the button rows used to
 * make with a toast, and that a landed save clears the form while a refused one keeps what was typed.
 */
const ACTIONS = [
  { value: "called", label: "Called driver" },
  { value: "resolved", label: "Resolve", needsOutcome: true },
  { value: "not_a_problem", label: "Close — not a problem", noteRequired: "Say why." },
];
const OUTCOMES = [
  { value: "confirmed", label: "Confirmed issue" },
  { value: "false_positive", label: "False alarm" },
];

function form(save = vi.fn(async () => true)) {
  const w = mount(AppDecisionForm, { props: { actions: ACTIONS, outcomes: OUTCOMES, save } });
  const choose = async (value: string) => w.get("[data-decision-action]").setValue(value);
  const submit = async () => {
    await w.get("form").trigger("submit");
    await flushPromises();
  };
  return { w, save, choose, submit };
}

describe("AppDecisionForm", () => {
  it("refuses to save until something is chosen", async () => {
    const { w, save, submit } = form();
    await submit();
    expect(save).not.toHaveBeenCalled();
    expect(w.text()).toContain("Choose what you did.");
  });

  it("asks for the outcome only when the choice closes the record, and refuses without it", async () => {
    const { w, save, choose, submit } = form();
    await choose("called");
    expect(w.find("[data-decision-outcome]").exists()).toBe(false);
    await choose("resolved");
    expect(w.find("[data-decision-outcome]").exists()).toBe(true);
    await submit();
    expect(save).not.toHaveBeenCalled();
    await w.get("[data-decision-outcome]").setValue("confirmed");
    await submit();
    expect(save).toHaveBeenCalledWith({ action: "resolved", outcome: "confirmed", note: "" });
  });

  it("refuses a choice that needs a note until the note is written, with the choice's own sentence", async () => {
    const { w, save, choose, submit } = form();
    await choose("not_a_problem");
    await submit();
    expect(save).not.toHaveBeenCalled();
    expect(w.text()).toContain("Say why.");
    await w.get("textarea").setValue("  Sensor fault, shop confirmed  ");
    await submit();
    expect(save).toHaveBeenCalledWith({ action: "not_a_problem", outcome: null, note: "Sensor fault, shop confirmed" });
  });

  it("clears after a save that landed and keeps everything after one that was refused", async () => {
    const refused = form(vi.fn(async () => false));
    await refused.choose("called");
    await refused.w.get("textarea").setValue("left a message");
    await refused.submit();
    expect((refused.w.get("textarea").element as HTMLTextAreaElement).value).toBe("left a message");

    const landed = form();
    await landed.choose("called");
    await landed.w.get("textarea").setValue("left a message");
    await landed.submit();
    expect((landed.w.get("textarea").element as HTMLTextAreaElement).value).toBe("");
    expect((landed.w.get("[data-decision-action]").element as HTMLSelectElement).value).toBe("");
  });

  it("opens on the record's next step when told one, so the key act is one tap on Save (D-WD33)", async () => {
    const save = vi.fn(async () => true);
    const w = mount(AppDecisionForm, { props: { actions: ACTIONS, outcomes: OUTCOMES, save, initialAction: "called" } });
    expect((w.get("[data-decision-action]").element as HTMLSelectElement).value).toBe("called");
    await w.get("form").trigger("submit");
    await flushPromises();
    expect(save).toHaveBeenCalledWith({ action: "called", outcome: null, note: "" });
  });

  it("ignores a next step that is not one of its choices", () => {
    const w = mount(AppDecisionForm, { props: { actions: ACTIONS, save: vi.fn(), initialAction: "deleted" as never } });
    expect((w.get("[data-decision-action]").element as HTMLSelectElement).value).toBe("");
  });

  it("asks a choice's own second list, with its own label, and clears it when the choice changes (C2)", async () => {
    const save = vi.fn(async () => true);
    const actions = [
      { value: "no_answer", label: "No answer", outcomes: [{ value: "1h", label: "In 1 hour" }], outcomeLabel: "Call back", outcomeRequired: "Choose when to call back." },
      { value: "called", label: "Called" },
    ];
    const w = mount(AppDecisionForm, { props: { actions, save } });
    await w.get("[data-decision-action]").setValue("no_answer");
    expect(w.text()).toContain("Call back");
    await w.get("form").trigger("submit");
    await flushPromises();
    expect(w.text()).toContain("Choose when to call back.");
    await w.get("[data-decision-outcome]").setValue("1h");
    await w.get("[data-decision-action]").setValue("called");
    await w.get("[data-decision-action]").setValue("no_answer");
    expect((w.get("[data-decision-outcome]").element as HTMLSelectElement).value).toBe("");
    await w.get("[data-decision-outcome]").setValue("1h");
    await w.get("form").trigger("submit");
    await flushPromises();
    expect(save).toHaveBeenCalledWith({ action: "no_answer", outcome: "1h", note: "" });
  });

  it("draws the parent's field for the chosen choice only", async () => {
    const w = mount(AppDecisionForm, {
      props: { actions: [{ value: "a", label: "A" }, { value: "b", label: "B" }], save: vi.fn() },
      slots: { fields: `<template #fields="{ action }"><p v-if="action === 'b'" data-test="extra">extra</p></template>` },
    });
    await w.get("[data-decision-action]").setValue("a");
    expect(w.find("[data-test='extra']").exists()).toBe(false);
    await w.get("[data-decision-action]").setValue("b");
    expect(w.find("[data-test='extra']").exists()).toBe(true);
  });
});
