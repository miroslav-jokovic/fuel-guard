import { afterEach, describe, expect, it, vi } from "vitest";
import { mount } from "@vue/test-utils";
import { nextTick, reactive, ref } from "vue";
import { AppButton } from "@silvicom/ui";
import type { ApplicationSection, PartOneFactsView } from "@silvicom/shared";
import { emptyDraft, type ApplicationDraft } from "@/features/apply/draft";
import { setApplyLanguage } from "@/features/apply/language";
import { APPLY_COPY } from "@/features/apply/strings";
import type { SectionIssue } from "@/features/apply/useApplicationWizard";
import SsnField from "@/features/apply/SsnField.vue";
import TaskWalk from "./TaskWalk.vue";
import { useTaskWalk } from "./useTaskWalk";

/**
 * A click as the browser reports it: `detail` counts a pointer's presses, and is 0 for a click made by
 * Space or Enter on the button. Dispatched for real, because test-utils cannot set `detail`.
 */
const click = (el: Element, detail: number): void => {
  el.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
};

/** The open task drawn one screen at a time (F4 PR 1b-1): where the driver is, whose row, and its removal. */
async function walking(section: ApplicationSection = "safety", partOne: PartOneFactsView | null = null) {
  const draft = reactive<ApplicationDraft>(emptyDraft());
  const inTask = ref(false);
  const issues = ref<SectionIssue[]>([]);
  const walk = useTaskWalk(
    draft,
    { section: ref<ApplicationSection>(section), issues, setIssues: (v) => { issues.value = v; }, focusIssue: vi.fn() },
    { inTask, finish: vi.fn(), leave: vi.fn() },
    () => "2026-11-13",
    () => partOne !== null,
  );
  inTask.value = true;
  await nextTick();
  return { draft, walk, w: mount(TaskWalk, { props: { walk, token: "tok", modelValue: draft, partOne, asOf: "2026-11-13" } }) };
}

/** Continue until the step with this key is on show. */
async function walkTo(walk: Awaited<ReturnType<typeof walking>>["walk"], key: string) {
  for (let i = 0; i < 20 && walk.current.value?.key !== key; i += 1) walk.next();
  await nextTick();
  expect(walk.current.value?.key).toBe(key);
}

afterEach(() => setApplyLanguage("en"));

describe("the open task, one screen at a time", () => {
  it("says where the driver is, and asks the screen's question", async () => {
    const { w } = await walking();
    expect(w.text()).toContain(APPLY_COPY.hub.question(1, 4));
    expect(w.text()).toContain(APPLY_COPY.safety.accidentsQuestion);
  });

  it("names the row a loop screen is about and offers its removal, in the page's language", async () => {
    setApplyLanguage("es");
    const { w, walk, draft } = await walking();
    walk.binding.write("application.declares_no_accidents", true);
    walk.next();
    await nextTick();
    expect(w.text()).toContain(APPLY_COPY.safety.walk.accidentRow(1));
    expect(w.text()).toContain(APPLY_COPY.safety.walk.accidentDate);
    const remove = w.findAllComponents(AppButton).find((b) => b.text() === APPLY_COPY.safety.walk.removeAccident);
    expect(remove).toBeDefined();
    await remove!.trigger("click");
    expect(draft.accidents).toEqual([]);
  });

  it("offers a conviction's quick picks, filing the English word whatever the page's language", async () => {
    setApplyLanguage("es");
    const { w, walk, draft } = await walking();
    walk.binding.write("application.declares_no_accidents", false);
    walk.binding.write("application.declares_no_violations", true);
    walk.next(); walk.next();
    await nextTick();
    // The conviction's date is its first screen, and a blank one is refused there (phone audit, 2026-12-01).
    expect(walk.current.value?.screen?.id).toBe("safety.violation_date");
    walk.next();
    await nextTick();
    expect(walk.current.value?.screen?.id).toBe("safety.violation_date");
    draft.violations[0]!.occurred_on = "2025-03-01";
    walk.next();
    await nextTick();
    expect(walk.current.value?.screen?.id).toBe("safety.violation_offence");
    const pick = w.findAllComponents(AppButton).find((b) => b.text() === APPLY_COPY.quickPicks.violation_offence.Speeding);
    expect(pick?.text()).toBe("Exceso de velocidad");
    await pick!.trigger("click");
    expect(draft.violations[0]!.offence).toBe("Speeding");
    // The box reads in the page's language, and typing a pick's own words files the pick.
    const box = w.find("input#" + walk.binding.id("application.violations[].offence", 0));
    expect((box.element as HTMLInputElement).value).toBe("Exceso de velocidad");
    await box.setValue("multa ");
    expect(draft.violations[0]!.offence).toBe("multa ");
    await box.setValue("Exceso de velocidad");
    expect(draft.violations[0]!.offence).toBe("Speeding");
  });

  it("asks \"Any other?\" at a list's end, and says so when Continue is pressed with nothing chosen", async () => {
    const { w, walk, draft } = await walking();
    walk.binding.write("application.declares_no_accidents", true);
    Object.assign(draft.accidents[0]!, { occurred_on: "2025-04-02", nature: "Rear-ended", fatalities: "0", injuries: "0", hazmat_spill: false });
    for (let i = 0; i < 5; i += 1) walk.next();
    walk.next();
    await nextTick();
    expect(w.text()).toContain(APPLY_COPY.safety.walk.anotherAccident);
    expect(w.text()).toContain(APPLY_COPY.hub.chooseYesOrNo);
  });
});

/** "About you" (F4 PR 1b-2): the screens that are not the binding's, and the list of other names. */
describe("About you, one screen at a time", () => {
  const PART_ONE = {
    intake: { phone: "+13125550142" },
    licences: [],
    asOf: "2026-11-13",
  } as unknown as PartOneFactsView;

  it("keeps other names as a list: a box per name, added and removed on the one screen", async () => {
    const { w, walk, draft } = await walking("identity");
    Object.assign(draft, { first_name: "Ana", last_name: "Diaz" });
    walk.next();
    await nextTick();
    const add = w.findAllComponents(AppButton).find((b) => b.text() === APPLY_COPY.identity.addOtherName)!;
    await add.trigger("click");
    await add.trigger("click");
    const boxes = w.findAll("input");
    expect(boxes).toHaveLength(2);
    await boxes[0]!.setValue("Ana Lopez");
    await boxes[1]!.setValue("Ana Ruiz");
    expect(draft.other_names.map((n) => n.name)).toEqual(["Ana Lopez", "Ana Ruiz"]);
    const kept = draft.other_names[0]!.key;
    // The second name's own Remove takes that name, and no other.
    await w.findAllComponents(AppButton).filter((b) => b.text() === APPLY_COPY.identity.remove)[1]!.trigger("click");
    // Q-AM22 (b): each name keeps its own key — an office correction follows the name, not the place.
    expect(draft.other_names).toEqual([{ name: "Ana Lopez", key: kept }]);
  });

  it("asks the SSN with its own control and its own save, never through the draft's answers", async () => {
    const { w, walk, draft } = await walking("identity");
    Object.assign(draft, { first_name: "Ana", last_name: "Diaz", email: "ana@example.com" });
    await walkTo(walk, "identity.ssn");
    expect(w.findComponent(SsnField).exists()).toBe(true);
    expect(w.findComponent(SsnField).props("token")).toBe("tok");
  });

  it("offers how-did-you-hear quick picks in the page's language, filing the English words", async () => {
    setApplyLanguage("es");
    const { w, walk, draft } = await walking("identity");
    Object.assign(draft, { first_name: "Ana", last_name: "Diaz", email: "ana@example.com" });
    draft.questionnaire = { position: "Chofer", applying_as: "company_driver" };
    await walkTo(walk, "questionnaire_answers.heard_from");
    const pick = w.findAllComponents(AppButton).find((b) => b.text() === "Un amigo o un chofer");
    expect(pick).toBeDefined();
    await pick!.trigger("click");
    expect(draft.questionnaire.heard_from).toBe("A friend or a driver");
    expect((w.find("input").element as HTMLInputElement).value).toBe("Un amigo o un chofer");
  });

  /**
   * The owner's ruling after the 2026-11-15 walk: one of the CARRIER's Yes/No questions moves on at a tap,
   * as the regulation's do (U3). Only a tap: a Yes reached with the keyboard waits for Continue.
   */
  it("moves on at a tap on one of the carrier's Yes/No questions, and waits for Continue when it is keyed", async () => {
    vi.useFakeTimers();
    const { w, walk, draft } = await walking("identity");
    Object.assign(draft, { first_name: "Ana", last_name: "Diaz", email: "ana@example.com" });
    draft.questionnaire = { position: "Driver", applying_as: "company_driver", heard_from: "Indeed" };
    await walkTo(walk, "questionnaire_answers.legally_work");
    const yes = () => w.findAll('[role="radio"]').find((b) => b.text() === APPLY_COPY.carrierQuestions.yes)!;

    click(yes().element, 0);
    vi.runAllTimers();
    await nextTick();
    expect(draft.questionnaire.legally_work).toBe(true);
    expect(walk.current.value?.key).toBe("questionnaire_answers.legally_work");

    click(yes().element, 1);
    vi.runAllTimers();
    await nextTick();
    expect(walk.current.value?.key).not.toBe("questionnaire_answers.legally_work");
    vi.useRealTimers();
  });

  it("ends on Part 1's answers, read-only with \"Something wrong? Tell us\"", async () => {
    const { w, walk, draft } = await walking("identity", PART_ONE);
    draft.date_of_birth = "1980-04-01";
    Object.assign(draft, { first_name: "Ana", last_name: "Diaz", email: "ana@example.com" });
    draft.questionnaire = { position: "Driver", applying_as: "company_driver", heard_from: "Indeed", legally_work: true, proof_of_age: true };
    await walkTo(walk, "identity.part_one");
    expect(w.find("[data-part-one-facts]").text()).toContain("(312) 555-0142");
    expect(walk.atEnd.value).toBe(true);
  });
});

describe("where you have lived, drawn", () => {
  const PART_ONE = { intake: {}, licences: [], asOf: "2026-11-13" } as unknown as PartOneFactsView;
  async function atHome(movedIn: string) {
    const made = await walking("addresses", PART_ONE);
    made.draft.addresses = [{ ...made.draft.addresses[0]!, line1: "1 Road", city: "Joliet", state: "IL", postal_code: "60432", from: movedIn }];
    await nextTick();
    return made;
  }

  it("shows the home Part 1 holds above the one question asked about it, with no removal and a way to say it is wrong", async () => {
    const { w } = await atHome("");
    const home = w.find("[data-current-home]");
    expect(home.text()).toContain("1 Road");
    expect(home.text()).toContain("Joliet, IL 60432");
    expect(w.text()).toContain(APPLY_COPY.addresses.walk.movedIn);
    expect(w.text()).toContain(APPLY_COPY.partOneFacts.tellUs);
    expect(w.text()).not.toContain(APPLY_COPY.addresses.walk.remove);
  });

  it("meters the three years as the months are given, and names what is missing", async () => {
    const { w, walk } = await atHome("2025-02");
    const meter = () => w.find("[data-address-coverage]").text();
    // 2023-11 → 2025-01 is 15 months missing of 36.
    expect(meter()).toContain(APPLY_COPY.addresses.walk.covered(1, 9));
    expect(meter()).toContain("11/2023");
    walk.binding.write("application.addresses[].from", "2020-01", 0);
    await nextTick();
    expect(meter()).toBe(APPLY_COPY.addresses.walk.coveredAll);
  });

  it("numbers an earlier home from one, asks where it was, and offers its removal", async () => {
    const { w, walk } = await atHome("2025-02");
    walk.next();
    await nextTick();
    expect(w.text()).toContain(APPLY_COPY.addresses.walk.earlierRow(1));
    expect(w.text()).toContain(APPLY_COPY.addresses.walk.homeIntro);
    expect(w.find("[data-current-home]").exists()).toBe(false);
    const remove = w.findAllComponents(AppButton).find((b) => b.text() === APPLY_COPY.addresses.walk.remove);
    expect(remove).toBeDefined();
  });
});
