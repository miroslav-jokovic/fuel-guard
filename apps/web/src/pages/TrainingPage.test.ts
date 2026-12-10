import { describe, it, expect, vi } from "vitest";
import { mount, flushPromises } from "@vue/test-utils";
import { createRouter, createMemoryHistory } from "vue-router";
import { createPinia, setActivePinia } from "pinia";
import { ref } from "vue";
import { trainingProgressToQuery, type TrainingAssignmentRow, type TrainingCourseSummary, type TrainingSendOutcome, type TrainingVersionSummary } from "@silvicom/shared";
import TrainingPage from "./TrainingPage.vue";

/**
 * Safety › Training (SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS §8–§9), mounted with its data stubbed:
 *   · Videos lists each course's films with the state of the version being worked on.
 *   · A film's drawer says what still blocks publishing, and publishes only when nothing does.
 *   · Send shows the office a link to copy ONLY for the driver it must reach itself (D-TR11).
 *   · Progress reads a past due date as late, and a viewer without `safety: manage` gets no act.
 * `useMediaQuery` is stubbed so DataTable renders a table, not cards.
 */
vi.mock("@vueuse/core", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, useMediaQuery: () => ref(true) };
});

const FULL = [0, 1].flatMap((chapter) => [0, 1, 2].flatMap((point) => [{ chapter, point }, { chapter, point }]));
const v = (o: Partial<TrainingVersionSummary>): TrainingVersionSummary => ({
  id: "v1", versionNo: 1, language: "en", state: "ready", durationMs: 204_000, chapters: [{ title: "The rule", startMs: 0 }, { title: "Turns", startMs: 69_000 }],
  serveCount: 3, passCount: 3, questionCount: 12, questions: FULL, processError: null, posterUrl: null, publishedAt: null, ...o,
});
const COURSES: TrainingCourseSummary[] = [{
  id: "c1", title: "Defensive driving, Act I", description: null, position: 0, retiredAt: null,
  lessons: [
    { id: "l1", title: "Following distance", position: 0, retiredAt: null, versions: [v({ id: "v1", state: "published" })] },
    { id: "l2", title: "Eyes up", position: 1, retiredAt: null, versions: [v({ id: "v2", state: "ready", questions: FULL.slice(1) })] },
  ],
}];

const state = vi.hoisted(() => ({
  manage: true,
  courses: [] as unknown[],
  assignments: [] as unknown[],
  published: [] as string[],
  retired: [] as string[],
  sendReturns: [] as unknown[],
  sentBodies: [] as unknown[],
  phoneBodies: [] as unknown[],
}));
vi.mock("@/features/training/useTraining", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  const q = (data: unknown) => ({ data: ref(data), isLoading: ref(false), isFetching: ref(false), isError: ref(false), error: ref(null), refetch: vi.fn() });
  const m = (fn: (a: unknown) => unknown = () => undefined) => ({ isPending: ref(false), mutateAsync: async (a: unknown) => fn(a) });
  return {
    ...actual,
    useTrainingCatalogue: () => q(state.courses),
    useTrainingAssignments: () => q(state.assignments),
    useTrainingReach: () => q({ d1: { sms: false, smsReason: "Not agreed to texts yet.", smsIfAgreed: true, email: null }, d2: { sms: false, smsReason: null, smsIfAgreed: false, email: "ana@example.test" } }),
    useTrainingQuestions: () => q([]),
    useTrainingPreview: () => q(null),
    useCreateCourse: () => m(),
    useCreateLesson: () => m(() => ({ id: "new" })),
    useUpdateVersion: () => m(),
    usePublishVersion: () => m((id) => void state.published.push(id as string)),
    useWithdrawVersion: () => m(),
    useRetireCourse: () => m((id) => void state.retired.push(`course:${id as string}`)),
    useRetireLesson: () => m((id) => void state.retired.push(`film:${id as string}`)),
    useDeleteQuestion: () => m(),
    useSaveQuestion: () => m(),
    useUploadFilm: () => m(),
    useSendTraining: () => m((b) => (state.sentBodies.push(b), state.sendReturns)),
    useSendTrainingToPhone: () =>
      m((b) => (state.phoneBodies.push(b), { driverId: null, assignmentId: "ap", via: "copy", ok: true, detail: null, link: "https://360.example.test/t/bbbbbbbbbbbbbbbbbbbbbbbb" })),
    useResendTraining: () => m(),
    useCancelTraining: () => m(),
  };
});
vi.mock("@/composables/useDrivers", () => ({
  useDriversQuery: () => ({
    data: ref([
      { id: "d1", full_name: "Marko Petrovic", phone: "+13125550141", employee_id: "811", archived_at: null },
      { id: "d2", full_name: "Ana Morales", phone: null, employee_id: "812", archived_at: null },
      { id: "d3", full_name: "Old Driver", phone: null, employee_id: "1", archived_at: "2026-01-01" },
    ]),
    isLoading: ref(false), isFetching: ref(false), isError: ref(false), refetch: vi.fn(),
  }),
}));
vi.mock("@/stores/session", () => ({ useSessionStore: () => ({ can: (s: string) => s === "safety" && state.manage, canView: () => true }) }));
vi.mock("@/composables/useOrgTimezone", () => ({ useOrgTimezone: () => ({ zone: ref("America/Chicago") }) }));
vi.mock("@silvicom/ui", async (orig) => {
  const actual = (await orig()) as Record<string, unknown>;
  return { ...actual, useConfirm: () => async () => true };
});

async function mountPage(url = "/training") {
  state.courses = COURSES;
  state.published.length = 0;
  state.sentBodies.length = 0;
  state.phoneBodies.length = 0;
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/training", component: TrainingPage }] });
  await router.push(url);
  await router.isReady();
  setActivePinia(createPinia());
  const w = mount(TrainingPage, { global: { plugins: [router] }, attachTo: document.body });
  await flushPromises();
  return { w, router };
}
const body = () => document.body;

describe("TrainingPage › Videos", () => {
  it("lists each course's films, numbered, with where the version being worked on stands", async () => {
    const { w } = await mountPage();
    const rows = w.findAll("tbody tr").map((r) => r.text());
    expect(rows[0]).toContain("1. Following distance");
    expect(rows[0]).toContain("3:24");
    expect(rows[0]).toContain("Published");
    expect(rows[1]).toContain("2. Eyes up");
    expect(rows[1]).toContain("Ready to publish");
    w.unmount();
  });

  it("names what blocks publishing a film, and keeps the button off until nothing does", async () => {
    const { w } = await mountPage("/training?film=l2");
    const blockers = body().querySelector('[data-test="publish-blockers"]');
    expect(blockers?.textContent).toContain('"The rule", point 1 has one version: write a second, so a retry asks something different.');
    expect((body().querySelector('[data-test="film-publish"]') as HTMLButtonElement).disabled).toBe(true);
    w.unmount();

    state.courses = [{ ...COURSES[0]!, lessons: [{ ...COURSES[0]!.lessons[1]!, versions: [v({ id: "v2", state: "ready" })] }] }];
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: "/training", component: TrainingPage }] });
    await router.push("/training?film=l2");
    const w2 = mount(TrainingPage, { global: { plugins: [router] }, attachTo: document.body });
    await flushPromises();
    (body().querySelector('[data-test="film-publish"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(state.published).toEqual(["v2"]);
    w2.unmount();
  });
});

describe("TrainingPage › removing", () => {
  it("removes a course, and a film from its drawer, by retiring them — and offers neither to a viewer", async () => {
    state.retired.length = 0;
    const { w } = await mountPage();
    await w.find('[data-test="training-remove-course-c1"]').trigger("click");
    await flushPromises();
    w.unmount();
    const { w: w2 } = await mountPage("/training?film=l2");
    (body().querySelector('[data-test="film-remove"]') as HTMLButtonElement).click();
    await flushPromises();
    expect(state.retired).toEqual(["course:c1", "film:l2"]);
    w2.unmount();
    state.manage = false;
    const { w: w3 } = await mountPage();
    expect(w3.find('[data-test="training-remove-course-c1"]').exists()).toBe(false);
    w3.unmount();
    state.manage = true;
  });
});

describe("TrainingPage › Send to drivers", () => {
  it("leaves archived drivers off, and hands the office a link only for the driver it must reach itself", async () => {
    const out: TrainingSendOutcome[] = [
      { driverId: "d1", assignmentId: "a1", via: "copy", ok: true, detail: null, link: "https://360.example.test/t/aaaaaaaaaaaaaaaaaaaaaaaa", heldUntil: null },
      { driverId: "d2", assignmentId: "a2", via: "email", ok: true, detail: null, link: null, heldUntil: null },
    ];
    state.sendReturns = out;
    const { w } = await mountPage("/training?view=send");
    expect(w.text()).not.toContain("Old Driver");
    expect(w.find('[data-test="send-texting-note"]').text()).toContain("We text a driver only after they agree");

    for (const box of w.findAll('tbody input[type="checkbox"]')) await box.setValue(true);
    await flushPromises();
    expect(w.find('[data-test="send-summary"]').text()).toBe("2 drivers picked.");
    const cells = w.findAll("tbody tr").map((r) => r.text());
    expect(cells[0]).toContain("You send the link");
    expect(cells[1]).toContain("Email");

    await w.find('[data-test="send-go"]').trigger("click");
    await flushPromises();
    expect(state.sentBodies[0]).toMatchObject({ driverIds: ["d1", "d2"], courseId: "c1", lessonIds: null, textsAgreed: false });
    expect(w.find('[data-test="send-copy-d1"]').exists()).toBe(true);
    expect(w.find('[data-test="send-copy-d2"]').exists()).toBe(false);
    w.unmount();
  });

  it("asks the office to confirm a picked driver agreed to texts, and sends that word only when ticked (D-TR19)", async () => {
    state.sendReturns = [];
    state.sentBodies.length = 0;
    const { w } = await mountPage("/training?view=send");
    expect(w.find('[data-test="send-agreed"]').exists()).toBe(false);
    await w.findAll('tbody input[type="checkbox"]')[0]!.setValue(true);
    await flushPromises();
    const box = w.find('[data-test="send-agreed"]');
    expect(box.text()).toContain("they agreed to get texts from us at this number");
    expect(box.find('[data-test="send-script"]').text()).toContain("Do you agree?");
    expect(w.findAll("tbody tr")[0]!.text()).toContain("You send the link");
    await box.find('input[type="checkbox"]').setValue(true);
    await flushPromises();
    expect(w.findAll("tbody tr")[0]!.text()).toContain("Text");
    await w.find('[data-test="send-go"]').trigger("click");
    await flushPromises();
    expect(state.sentBodies[0]).toMatchObject({ driverIds: ["d1"], textsAgreed: true });
    w.unmount();
  });

  it("makes a link for a person by phone number, outside the list, and hands it to the office to copy (0663)", async () => {
    const { w } = await mountPage("/training?view=send");
    await w.find('[data-test="send-to"] input[value="phone"]').setValue(true);
    await flushPromises();
    expect(w.find('[data-test="send-summary"]').exists()).toBe(false);
    const go = () => w.find('[data-test="send-go"]').element as HTMLButtonElement;
    expect(go().textContent?.trim()).toBe("Make the link");
    expect(go().disabled).toBe(true);
    await w.find('[data-test="send-phone-name"]').setValue("Jordan Reyes");
    expect(go().disabled).toBe(true);
    await w.find('[data-test="send-phone-number"]').setValue("312 555 0188");
    expect(go().disabled).toBe(false);
    await w.find('[data-test="send-go"]').trigger("click");
    await flushPromises();
    expect(state.phoneBodies[0]).toMatchObject({ name: "Jordan Reyes", phone: "312 555 0188", courseId: "c1", lessonIds: null, textsAgreed: false });
    expect(state.sentBodies).toEqual([]);
    expect(w.find('[data-test="send-copy-ap"]').exists()).toBe(true);
    expect(w.find('[data-test="send-results"]').text()).toContain("Jordan Reyes");
    w.unmount();
  });
});

describe("TrainingPage › Progress", () => {
  it("marks a person sent by phone number as not on the driver list, with their number (0663)", async () => {
    state.assignments = [
      {
        id: "ap", driverId: null, driverName: "Jordan Reyes", recipientPhone: "+13125550188", courseId: "c1", courseTitle: "Act I", sentAt: "2026-11-27T15:00:00Z", lastSentVia: "copy",
        textHeldUntil: null, textNote: null, dueOn: null, firstOpenedAt: null, completedAt: null, revokedAt: null, lessons: [],
      },
    ];
    const { w } = await mountPage("/training?view=progress");
    const tag = w.find('[data-test="progress-outside-roster"]');
    expect(tag.text()).toContain("Not on the driver list");
    expect(tag.text()).toContain("(312) 555-0188");
    w.unmount();
    state.assignments = [];
  });

  const a = (o: Partial<TrainingAssignmentRow>): TrainingAssignmentRow => ({
    id: "a1", driverId: "d1", driverName: "Marko Petrovic", recipientPhone: null, courseId: "c1", courseTitle: "Act I", sentAt: "2026-11-20T15:00:00Z", lastSentVia: "copy",
    textHeldUntil: null, textNote: null, dueOn: null, firstOpenedAt: null, completedAt: null, revokedAt: null,
    lessons: [{ lessonId: "l1", title: "Following distance", status: "rewatch", watchedMs: 0, durationMs: 1, firstTry: { correct: 2, total: 3 }, tries: [2, 0, 0], fast: 0, attempts: 2 }], ...o,
  });

  it("marks a past due date late, shows each film's best score, and gives a viewer no acts", async () => {
    state.assignments = [a({ dueOn: "2000-01-01" })];
    state.manage = false;
    const { w } = await mountPage("/training?view=progress");
    const row = w.find("tbody tr").text();
    expect(row).toContain("Overdue");
    expect(row).toContain("Watching again · 2/3 first try · stop 1: 2 tries");
    expect(w.findComponent({ name: "KebabMenu" }).exists()).toBe(false);
    state.manage = true;
    w.unmount();
  });
});

describe("TrainingPage › Progress for one driver (Q-SB5)", () => {
  it("opens Progress on the driver a link names by id — not every name holding theirs, nor a phone recipient", async () => {
    const row = (id: string, driverId: string | null, driverName: string): TrainingAssignmentRow => ({
      id, driverId, driverName, recipientPhone: driverId ? null : "+13125550188", courseId: "c1", courseTitle: "Act I",
      sentAt: "2026-11-20T15:00:00Z", lastSentVia: "copy", textHeldUntil: null, textNote: null, dueOn: null, firstOpenedAt: null, completedAt: null, revokedAt: null, lessons: [],
    });
    state.assignments = [row("a1", "d1", "Ana Petrovic"), row("a2", "d2", "Anabel Ruiz"), row("a3", null, "Ana P.")];
    const { w } = await mountPage(`/training?${new URLSearchParams(trainingProgressToQuery({ driverIds: ["d1"] }))}`);
    expect(w.text()).toContain("Ana Petrovic");
    expect(w.text()).not.toContain("Anabel Ruiz");
    expect(w.text()).not.toContain("Ana P.");
    w.unmount();
    state.assignments = [];
  });
});
