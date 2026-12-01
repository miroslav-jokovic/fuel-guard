import { describe, expect, it } from "vitest";
import { mount } from "@vue/test-utils";
import { AppCombobox, AppRadioGroup, AppTypedDate } from "@silvicom/ui";
import PartOneOtherLicences from "./PartOneOtherLicences.vue";
import { emptyPartOneAnswers, type PartOneAnswers } from "./partOneScreens";
import { APPLY_COPY } from "@/features/apply/strings";

/**
 * Screen 6's add-a-licence form (Q-AW35 (a)). Pinned: the expiry date is asked as a required answer,
 * with the hint that says a surrendered licence has one too, and "Add this licence" refuses an entry
 * without it — filing refuses such a licence, and after Part 1 nothing can supply the date.
 */
const copy = APPLY_COPY.partOne.otherLicences;

function mountIt() {
  const answers: PartOneAnswers = { ...emptyPartOneAnswers(), otherHeld: true };
  answers.cdl = { state_code: "IL", licence_number: "D1", cdl_class: "A", expires_on: "2029-01-01", endorsements: [] };
  const w = mount(PartOneOtherLicences, {
    props: { errors: {}, answers, "onUpdate:answers": () => {} },
  });
  return { w, answers };
}
/** The type's radio group — the screen's Yes/No question is one too, and comes first. */
const kindGroup = (w: ReturnType<typeof mount>) => w.findAllComponents(AppRadioGroup).at(-1)!;
const button = (w: ReturnType<typeof mount>, label: string) => w.findAll("button").find((b) => b.text() === label)!;

async function typeEntry(w: ReturnType<typeof mount>, expiry: string | null, kind: string | null = "non_cdl") {
  await button(w, copy.add).trigger("click");
  w.findComponent(AppCombobox).vm.$emit("update:modelValue", "OH");
  await w.find("#p1-other-number").setValue("OH-555");
  if (kind) await kindGroup(w).vm.$emit("update:modelValue", kind);
  if (expiry) await w.findComponent(AppTypedDate).vm.$emit("update:modelValue", expiry);
  await button(w, copy.save).trigger("click");
}

describe("adding another licence", () => {
  it("says the date printed on it is wanted even for a licence given up", async () => {
    const { w } = mountIt();
    await button(w, copy.add).trigger("click");
    expect(w.text()).toContain(copy.expiresOn);
    // The owner's words (Q-AW35 (a)), under the date the driver fills in.
    expect(w.find("#p1-other-expires-description").text()).toBe("The date printed on it — even if you gave it up.");
    expect(copy.expiresOn).not.toMatch(/if you know/i);
  });

  it("refuses an entry with no expiry date, in words, and adds nothing", async () => {
    const { w, answers } = mountIt();
    await typeEntry(w, null);
    expect(answers.others).toEqual([]);
    expect(w.text()).toContain(copy.missingExpiry);
  });

  it("adds an entry whose date has passed", async () => {
    const { w, answers } = mountIt();
    await typeEntry(w, "2020-12-31");
    expect(answers.others).toEqual([{ state_code: "OH", agency: "", licence_number: "OH-555", expires_on: "2020-12-31", kind: "non_cdl" }]);
    expect(w.text()).not.toContain(copy.missingExpiry);
  });

  /** P3 (F2c part 2): the paper's licence grid asks STATE | LICENSE NO. | TYPE | EXPIRATION DATE. */
  it("asks the licence's type in four answers, refuses an entry without one, and lists it in words", async () => {
    const { w, answers } = mountIt();
    await typeEntry(w, "2020-12-31", null);
    expect(answers.others).toEqual([]);
    expect(w.text()).toContain(copy.missingKind);
    expect(kindGroup(w).props("options").map((o) => o.value)).toEqual(["cdl", "clp", "non_cdl", "other"]);
    kindGroup(w).vm.$emit("update:modelValue", "clp");
    await button(w, copy.save).trigger("click");
    expect(answers.others[0]?.kind).toBe("clp");
    expect(w.text()).toContain(copy.kindOptions.clp);
  });
});

/** Phone audit 2026-12-01: every box filled, then Continue, held the driver with the only way on a second button. */
describe("Continue with a licence typed in and not yet added", () => {
  async function fill(w: ReturnType<typeof mount>, expiry: string | null) {
    await button(w, copy.add).trigger("click");
    w.findComponent(AppCombobox).vm.$emit("update:modelValue", "OH");
    await w.find("#p1-other-number").setValue("OH-555");
    await kindGroup(w).vm.$emit("update:modelValue", "non_cdl");
    if (expiry) await w.findComponent(AppTypedDate).vm.$emit("update:modelValue", expiry);
  }
  const commit = (w: ReturnType<typeof mount>) => (w.vm as unknown as { commitPending: () => boolean }).commitPending();

  it("adds a complete entry itself, so Continue goes on", async () => {
    const { w, answers } = mountIt();
    await fill(w, "2020-12-31");
    expect(commit(w)).toBe(true);
    expect(answers.others).toHaveLength(1);
  });

  it("holds an incomplete entry, with its own reason", async () => {
    const { w, answers } = mountIt();
    await fill(w, null);
    expect(commit(w)).toBe(false);
    await w.vm.$nextTick();
    expect(answers.others).toEqual([]);
    expect(w.text()).toContain(copy.missingExpiry);
  });

  it("no longer shows 'Add the license, or answer No.' once a licence is listed", async () => {
    const answers: PartOneAnswers = { ...emptyPartOneAnswers(), otherHeld: true };
    const w = mount(PartOneOtherLicences, { props: { errors: { otherHeld: copy.needOne }, answers, "onUpdate:answers": () => {} } });
    expect(w.text()).toContain(copy.needOne);
    answers.others.push({ state_code: "OH", agency: "", licence_number: "OH-555", expires_on: "2020-12-31", kind: "non_cdl" });
    await w.setProps({ answers: { ...answers } });
    expect(w.text()).not.toContain(copy.needOne);
  });
});
