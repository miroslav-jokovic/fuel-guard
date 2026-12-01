import { describe, expect, it } from "vitest";
import { lessonStatuses } from "./course.js";
import { answeredRight, drawSegment, gradeQuiz, TAP_ANSWERED, type PoolQuestion } from "./quiz.js";

/** SAMSARA-DRIVER-APP-TRAINING-PLAN §11 (0678): tap questions in a stop, and the practice step of a lesson. */
const TAP: PoolQuestion = {
  id: "t1",
  chapter: 1,
  point: 0,
  prompt: "Start adding your truck.",
  kind: "tap",
  choices: [],
  answer: null,
  steps: [{ img: "s/home.jpg", w: 800, h: 1226, target: [141, 223, 227, 310] }],
  why: "Vehicles opens the Assets sheet.",
};
const CHOICE: PoolQuestion = {
  id: "c1",
  chapter: 1,
  point: 1,
  prompt: "What goes in the Shipping ID?",
  choices: [{ id: "a", text: "The BOL number" }, { id: "b", text: "Your truck number" }],
  answer: "a",
  why: "49 CFR 395.8(d)(11).",
};

describe("tap questions in a stop", () => {
  it("are right only when answered by tapping the target", () => {
    expect(answeredRight(TAP, TAP_ANSWERED, [{ x: 184, y: 266 }])).toBe(true);
    expect(answeredRight(TAP, TAP_ANSWERED, [{ x: 600, y: 900 }])).toBe(false);
    expect(answeredRight(TAP, TAP_ANSWERED, undefined)).toBe(false);
    expect(answeredRight(TAP, "a", [{ x: 184, y: 266 }])).toBe(false);
  });

  it("leave choice questions graded by their letter", () => {
    expect(answeredRight(CHOICE, "a", undefined)).toBe(true);
    expect(answeredRight(CHOICE, "b", undefined)).toBe(false);
    expect(answeredRight(CHOICE, undefined, undefined)).toBe(false);
  });

  it("are drawn with no choice order, mixed with choice questions in one stop", () => {
    const served = drawSegment([TAP, CHOICE], 1, [0, 1], new Map(), () => 0.5);
    expect(served).toEqual([{ questionId: "t1", order: [] }, { questionId: "c1", order: expect.any(Array) }]);
  });

  it("are graded with where the driver tapped; a miss sends them back to the chapter", () => {
    const served = [{ questionId: "t1", order: [] }, { questionId: "c1", order: ["a", "b"] }];
    expect(gradeQuiz(served, [TAP, CHOICE], { t1: TAP_ANSWERED, c1: "a" }, { t1: [{ x: 184, y: 266 }] })).toEqual({ correct: 2, total: 2, passed: true, missedChapters: [] });
    expect(gradeQuiz(served, [TAP, CHOICE], { t1: TAP_ANSWERED, c1: "a" }, { t1: [{ x: 10, y: 10 }] })).toEqual({ correct: 1, total: 2, passed: false, missedChapters: [1] });
  });
});

describe("a lesson with a practice (D-ST11)", () => {
  const passed = { kind: "passed" as const };
  it("is 'practice' once every stop is passed and the practice is not", () => {
    expect(lessonStatuses([{ lessonId: "l1", film: passed, practice: "open" }])).toEqual([{ lessonId: "l1", status: "practice" }]);
  });
  it("is passed only when both are", () => {
    expect(lessonStatuses([{ lessonId: "l1", film: passed, practice: "passed" }])).toEqual([{ lessonId: "l1", status: "passed" }]);
  });
  it("keeps the next lesson locked until the practice is done", () => {
    expect(lessonStatuses([{ lessonId: "l1", film: passed, practice: "open" }, { lessonId: "l2", film: { kind: "watch", stop: 0 } }]).map((s) => s.status)).toEqual(["practice", "locked"]);
  });
  it("does not open the practice before the film's stops are passed", () => {
    expect(lessonStatuses([{ lessonId: "l1", film: { kind: "quiz", stop: 1, points: [0] }, practice: "open" }])[0]?.status).toBe("quiz");
  });
  it("leaves a lesson with no practice as before", () => {
    expect(lessonStatuses([{ lessonId: "l1", film: passed }])[0]?.status).toBe("passed");
  });
});
