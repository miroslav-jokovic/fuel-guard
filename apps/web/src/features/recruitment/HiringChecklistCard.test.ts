import { describe, it, expect } from "vitest";
import { mount } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import { hiringChecklist, withHow, type HiringChecklistInputs } from "@silvicom/shared";
import { APPLICATION_RELEASE_ORDER } from "@silvicom/shared";
import { packetDriverMarkCount } from "@silvicom/shared";
import HiringChecklistCard from "@/features/recruitment/HiringChecklistCard.vue";

/**
 * The office's checklist (B5, `HIRING-UI-PLAN.md` §5).
 *
 * ── THE FIXTURE IS THE REAL FOLD, NOT A HAND-WRITTEN CHECKLIST OBJECT ─────────────────────────
 * ⚠ Every case below calls `hiringChecklist()` with evidence rows and renders whatever comes back.
 * A hand-built `{ steps: [...] }` literal would let this file keep passing while the fold and the
 * component disagreed about what a row means — which is the whole failure D-HM2 exists to prevent,
 * asserted on the wrong side of the seam. It also means the fixtures are built from
 * `APPLICATION_RELEASE_ORDER` and `packetDriverMarkCount(null)` rather than from `4` and `22`, so they
 * cannot pass through the change they exist to catch.
 */

const routes = [
  { path: "/recruitment/:id", name: "applicant-record", component: { template: "<div />" } },
  { path: "/drivers/:id", name: "driver-detail", component: { template: "<div />" } },
];

const DRIVER = "driver-1";

async function mountWith(input: HiringChecklistInputs, how = false) {
  const router = createRouter({ history: createMemoryHistory(), routes });
  await router.push(`/recruitment/${DRIVER}`);
  await router.isReady();
  return mount(HiringChecklistCard, {
    props: { driverId: DRIVER, checklist: how ? withHow(hiringChecklist(input), input) : hiringChecklist(input), loading: false, error: null },
    global: { plugins: [router] },
  });
}

/** Just invited, and Part 1 finished (§7): the permissions are the applicant's next move. */
const JUST_INVITED: HiringChecklistInputs = {
  invitedAt: "2026-09-01T00:00:00Z",
  intake: { v2: true, completedAt: "2026-09-01T06:00:00Z" },
};

/** Everything this schema can see is done. */
const COMPLETE: HiringChecklistInputs = {
  invitedAt: "2026-09-01T00:00:00Z",
  intake: { v2: true, completedAt: "2026-09-01T06:00:00Z" },
  travelBooked: true,
  phases: {
    applicationSentAt: "2026-09-01T12:00:00Z",
    reviewRequestedAt: "2026-09-02T00:00:00Z",
    approvedAt: "2026-09-03T00:00:00Z",
    signingOpenedAt: "2026-09-08T00:00:00Z",
    submittedAt: null,
  },
  authorizations: APPLICATION_RELEASE_ORDER.map((purpose) => ({
    id: `${purpose}-1`,
    purpose,
    accepted_at: "2026-09-01T00:00:00Z",
    revokes: null,
  })),
  qualificationKinds: [
    "mvr", "clearinghouse_full", "drug_test", "medical_registry_verification", "road_test",
  ],
  psp: { requested: true, reportReceived: true },
  packetMarks: packetDriverMarkCount(null),
  hiredAt: "2026-09-10",
};

describe("a finished row says how it was done (AS-6, §4.5)", () => {
  it("names the link or the office, with the date, from the same evidence as the tick", async () => {
    const paper: HiringChecklistInputs = { ...COMPLETE, paperApplicationAt: "2026-11-30T09:00:00Z" };
    const wrapper = await mountWith(paper, true);
    const lines = wrapper.findAll("[data-step-how]").map((n) => n.text());
    expect(lines.some((t) => t.startsWith("In the office"))).toBe(true);
    expect(lines.some((t) => t.startsWith("On the link"))).toBe(true);
  });

  it("adds the office user's name when the API sends one", async () => {
    const router = createRouter({ history: createMemoryHistory(), routes });
    await router.push(`/recruitment/${DRIVER}`);
    await router.isReady();
    const input: HiringChecklistInputs = { ...COMPLETE, paperApplicationAt: "2026-11-30T09:00:00Z" };
    const checklist = withHow(hiringChecklist(input), input);
    checklist.how.application_filled = { via: "office", at: "2026-11-30T09:00:00Z", by: "Dana Office" };
    const wrapper = mount(HiringChecklistCard, { props: { driverId: DRIVER, checklist, loading: false, error: null }, global: { plugins: [router] } });
    const line = wrapper.findAll("[data-step-how]").map((n) => n.text()).find((t) => t.startsWith("In the office"));
    expect(line).toMatch(/· Dana Office$/);
  });

  it("says nothing when the checklist carries no 'how' (the fold alone)", async () => {
    const wrapper = await mountWith(COMPLETE);
    expect(wrapper.findAll("[data-step-how]")).toHaveLength(0);
  });
});

describe("a row answers D-HUI3's three questions", () => {
  /**
   * ⚠ The defect B5 exists to fix. `spec.evidence` is `"qualification_records.mvr"` and it was what
   * the artifact column rendered — a database identifier on a recruiter's screen. The fix is in the
   * catalogue rather than in a map here, so this asserts the OUTCOME: no row on this card may show
   * a table name, whatever the fold hands over.
   */
  it("never puts a database table name on the screen", async () => {
    const wrapper = await mountWith(COMPLETE);
    const text = wrapper.text();
    expect(text).not.toContain("qualification_records");
    expect(text).not.toContain("application_packet_marks");
    expect(text).not.toContain("driver_authorizations");
    expect(text).not.toContain("hire_date");
  });

  it("states the step, the state and the artifact, and links the artifact where there is one", async () => {
    const wrapper = await mountWith(COMPLETE);
    const text = wrapper.text();
    expect(text).toContain("Driving record");
    expect(text).toContain("Done");
    expect(text).toContain("MVR report");

    // The §391.51 file is where that report is filed, so that is where the row goes.
    const link = wrapper
      .findAll("a")
      .find((a) => a.text().includes("MVR report"));
    expect(link?.attributes("href")).toBe(`/drivers/${DRIVER}?section=qualification`);
  });

  /**
   * ⚠ Words with no link, never a link to somewhere nearby. Nothing in the office's half of the
   * product shows a signed authorization (Q-HUI6), and a row that says "Authorizations" and opens
   * the wrong document is worse than one that does not open.
   */
  // §14 D-OF2: the permissions are drawn inside the Part 1 row, whose artifact is Part 1 — on this page.
  it("states an artifact it cannot reach, without inventing a destination for it", async () => {
    const wrapper = await mountWith(COMPLETE);
    const row = wrapper.findAll("li").find((li) => li.text().includes("Part 1 finished"))!;
    expect(row.text()).toContain("Part 1");
    expect(row.findAll("a")).toHaveLength(0);
  });

  /** ⚠ The artifact is null until the step is done — showing it early names a proof that is not there. */
  it("shows no artifact before the step is done", async () => {
    const wrapper = await mountWith(JUST_INVITED);
    expect(wrapper.text()).not.toContain("MVR report");
  });

  /**
   * ⚠ A blocked row NAMES its blocker in words — NN/g's *label and highlight*, and the difference
   * between a checklist and a wall. A greyed row with no explanation is the failure.
   */
  it("says what a blocked row is blocked by", async () => {
    const wrapper = await mountWith(JUST_INVITED);
    expect(wrapper.text()).toContain("Needs: Permissions signed");
  });

  /**
   * ⚠ AF7: a driver licensed in two states with one state's MVR on file. The row must say WHICH
   * record to pull, and must not render the green step's artifact while it is still owed.
   */
  it("names the licensing state an MVR is still needed from", async () => {
    const wrapper = await mountWith({
      ...COMPLETE,
      licenceJurisdictions: ["IL", "Indiana BMV"],
      mvrs: [{ jurisdiction: "IL", occurredOn: "2026-09-10" }],
    });
    const row = wrapper.findAll("li").find((li) => li.text().includes("Driving record"))!;
    // §14: the medical card is in this row and done, so the MVR leads and its missing state is named.
    expect(row.text()).toContain("Still needed from: Indiana BMV");
    expect(row.text()).not.toContain("MVR report");
  });
});

/** §14 D-OF1/D-OF2 (owner, 2026-11-03): the office reads one row per act. */
describe("the owner's rows", () => {
  it("draws Part 1 with its permissions, the driving record with the medical card, the application with its approval", async () => {
    const wrapper = await mountWith(COMPLETE);
    const labels = wrapper.findAll("li").map((li) => li.find("button span span").text());
    expect(labels).not.toContain("Permissions signed");
    expect(labels).not.toContain("Medical certificate verified");
    expect(labels).not.toContain("Office approved it");
    expect(labels).not.toContain("Previous employers checked");
    expect(labels.at(-1)).toBe("Application closed");
  });

  it("names the half that is left when one half of a row is done", async () => {
    const wrapper = await mountWith({ ...COMPLETE, qualificationKinds: ["mvr", "clearinghouse_full", "drug_test", "road_test"] });
    const row = wrapper.findAll("li").find((li) => li.text().includes("Driving record"))!;
    expect(row.text()).toContain("Still to do: Medical certificate verified");
    expect(row.text()).not.toContain("MVR report");
  });
});

describe("state is never colour alone (D-HUI4)", () => {
  /**
   * ⚠ Every state badge carries a glyph as well as its word. `AppIcon` renders an `<svg>`, so the
   * count of badges and the count of glyphs inside them must match — a badge that lost its icon
   * would still read correctly here and fail this.
   */
  it("gives every step badge an icon and a word", async () => {
    const wrapper = await mountWith(JUST_INVITED);
    const rows = wrapper.findAll("li");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const badge = row.find("span.inline-flex");
      expect(badge.exists()).toBe(true);
      expect(badge.find("svg").exists()).toBe(true);
      expect(badge.text().length).toBeGreaterThan(0);
    }
  });

  /**
   * ⚠ *"A board where everything shouts is a board nobody reads."* Only `waiting_on_us` is toned at
   * all, and the number of rows in that state is bounded by the catalogue's `requires` rather than
   * by taste: an applicant who has just finished Part 1 has exactly ONE — (since §7, D-AW4) the
   * medical certificate, whose card came in with Part 1. The Clearinghouse query, the one measurable
   * step with no prerequisite, was the second until C2b3: it now waits on the driver's own portal
   * consent (D-AW5), which is their move, not ours.
   */
  it("shouts on exactly the rows that are the office's own move", async () => {
    const wrapper = await mountWith(JUST_INVITED);
    const loud = wrapper.findAll("li").filter((row) => row.html().includes("bg-warning-50"));
    // §9 P4: since only the hire, the MVR and PSP are blocked, more rows are the office's move on a
    // just-invited applicant — the loud rows are exactly those, by label. §14 D-OF2: the driving-record
    // row holds the blocked MVR AND the medical card the office can check now, so it is the office's.
    const ours = hiringChecklist(JUST_INVITED).rows.filter((r) => r.state === "waiting_on_us").map((r) => r.label);
    expect(ours).toContain("Driving record");
    expect(loud.map((row) => row.text())).toEqual(ours.map((label) => expect.stringContaining(label)));
  });
});

describe("the row is where the work starts (B6)", () => {
  /**
   * ⚠ The card emits and does not open. Q-HUI3 names the DQF page as the second consumer that
   * promotes this component out of `features/` under D-DS18, and a drawer wired in here would bake a
   * recruitment-shaped assumption into it before that move — so the contract asserted is the EVENT.
   */
  it("emits the step a reader chose, not its key or its index", async () => {
    const wrapper = await mountWith(JUST_INVITED);
    const rows = wrapper.findAll("li");
    await rows[4]!.find("button").trigger("click");
    const emitted = wrapper.emitted("open");
    expect(emitted).toHaveLength(1);
    expect((emitted![0]![0] as { key: string }).key).toBe(
      hiringChecklist(JUST_INVITED).rows[4]!.key,
    );
  });

  /**
   * ⚠ The lead action and the row must land in the SAME place. Before B6 the card said what to do
   * next and left the reader to find where, which is the gap between a checklist and a board — and
   * a second destination for one instruction would be worse than the sentence it replaced.
   */
  it("leads with a button that opens the same step the next action names", async () => {
    const wrapper = await mountWith(JUST_INVITED);
    const c = hiringChecklist(JUST_INVITED);
    const lead = wrapper.findAll("button").find((b) => b.text().includes("Sign the permissions"));
    expect(lead, "the next action is not a button").toBeTruthy();
    await lead!.trigger("click");
    expect((wrapper.emitted("open")![0]![0] as { key: string }).key).toBe(c.next);
  });

  /**
   * ⚠ The artifact link stays OUTSIDE the row button. A link nested inside a button is invalid
   * markup and a target a keyboard cannot reach separately — two destinations in one row have to be
   * two siblings, and this is the assertion that keeps them apart.
   */
  it("keeps the artifact link out of the row button", async () => {
    const wrapper = await mountWith(COMPLETE);
    for (const button of wrapper.findAll("li button")) {
      expect(button.find("a").exists(), "an artifact link is nested inside a row button").toBe(false);
    }
    expect(wrapper.findAll("li a").length).toBeGreaterThan(0);
  });
});

describe("the header and the summary", () => {
  /**
   * ⚠ Progress is a percentage of STEPS and the count never renumbers under somebody — completed
   * steps stay counted rather than being filtered out (`usePacketCeremony`'s ruling).
   */
  it("counts rows, keeps the completed ones, and says the count in words", async () => {
    const wrapper = await mountWith(COMPLETE);
    const c = hiringChecklist(COMPLETE);
    expect(wrapper.text()).toContain(`${c.done} of ${c.total} done`);
    expect(wrapper.find('[role="status"]').text()).toBe(`${c.done} of ${c.total} hiring steps done.`);
    expect(wrapper.findAll("li")).toHaveLength(c.total);
  });

  /** ⚠ The bar is `aria-hidden` and the heading carries the number — `ApplyProgress`'s ruling. */
  it("hides the bar from the reader who is being told the number in words", async () => {
    const wrapper = await mountWith(COMPLETE);
    const bar = wrapper.find('[aria-hidden="true"].shrink-0');
    expect(bar.exists()).toBe(true);
    expect(bar.text()).toContain("%");
  });

  /**
   * The one action to lead with is an INSTRUCTION, never the step's label as a completed fact.
   *
   * ⚠ B4 shipped that defect on the board's own Next-action column — *"Next action: Office approved
   * it"* — and it was found by looking at the screen, not by a test. `action` is the field that
   * fixed it and this is the assertion that keeps it fixed here. The step is `permissions_signed`
   * rather than the office's own next move: `next` is the first step in D-HM9's order that is
   * neither done nor blocked, which is what stops the card recommending a Clearinghouse query the
   * carrier pays for on somebody who has signed nothing.
   */
  it("leads with the next action as something to do", async () => {
    const wrapper = await mountWith(JUST_INVITED);
    expect(wrapper.text()).toContain("Next: Sign the permissions");
    expect(wrapper.text()).not.toContain("Next: Permissions signed");
  });

  /**
   * ⚠ Until §7 (2026-09-26) this was "refuses to call an applicant ready to travel while a step
   * cannot be checked at all": the orientation videos sat in the travel range with no evidence table,
   * so NOBODY could be ready — and D-AW7's writer refuses on this answer, so no trip could ever be
   * recorded. They left the range (Q-AW23's default). What must not change is that they do not
   * vanish: a step nobody can tick is named on screen, never swallowed.
   */
  // §14 D-OF3: the live orientation day is off the owner's list, so nothing is "not built yet" any more.
  it("calls a screened applicant ready to travel, and names no unlisted step as not built", async () => {
    const wrapper = await mountWith(COMPLETE);
    expect(hiringChecklist(COMPLETE).readyToTravel.ok).toBe(true);
    expect(wrapper.text()).toContain("Everything before the office day is done.");
    expect(wrapper.text()).not.toContain("Not built yet");
    // HW8a: the videos are built; a carrier with no required video is told where to set them up.
    expect(wrapper.get('[data-testid="unconfigured-steps"]').text()).toContain("Orientation videos: not set up yet.");
    expect(wrapper.text()).toContain("Settings → Recruiting");
  });

  it("names what is still open before travel, by count", async () => {
    const wrapper = await mountWith({ ...COMPLETE, qualificationKinds: ["mvr"] });
    expect(wrapper.text()).toContain("Not ready to travel — 3 steps outstanding.");
  });
});

/**
 * D-US5: the card does not own the query (the page does, by the same boundary as `open`), so a failure
 * is said in the page's sentence with a Retry that asks the PAGE to refetch.
 */
describe("when the checklist cannot be read (D-US5)", () => {
  it("says the page's sentence, and Retry asks the page to fetch it again", async () => {
    const router = createRouter({ history: createMemoryHistory(), routes });
    await router.push(`/recruitment/${DRIVER}`);
    await router.isReady();
    const w = mount(HiringChecklistCard, {
      props: { driverId: DRIVER, checklist: null, loading: false, error: "Could not load the hiring checklist." },
      global: { plugins: [router] },
    });
    expect(w.get("[role=alert]").text()).toContain("Could not load the hiring checklist.");
    await w.findAll("button").find((b) => b.text().trim() === "Retry")!.trigger("click");
    expect(w.emitted("retry")).toHaveLength(1);
  });
});
