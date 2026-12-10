import { z } from "zod";
import { recordId } from "./recordId.js";
import type { LessonStatus } from "./training/course.js";
import type { TrainingChapter, WatchedRanges } from "./training/watching.js";

export * from "./training/watching.js";
export * from "./training/quiz.js";
export * from "./training/course.js";
export * from "./training/segments.js";
export * from "./training/sim.js";

/**
 * Driver safety training — the API's contract with the office's Training page and the driver's link
 * page (SAFETY-VIDEOS-AND-QUIZZES-ANALYSIS-2026-11-24.md §8–§9; tables 0648).
 *
 * ⚠ The lengths below are 0648's CHECKs, restated so a form can say so before a round trip; the
 * database stays the authority (the `orientationVideosContract.ts` rule).
 */

export const TRAINING_TITLE_MAX = 120;
export const TRAINING_MEDIA_MAX_BYTES = 100 * 1024 * 1024;
/**
 * The renditions made from every upload (§8.2): small for weak signal, then normal, then sharp. Each is
 * the size of the film's SHORT side, so a portrait film (the Samsara Driver course, 800×1226) is as
 * sharp across a phone as a landscape one; a rendition's `height` in `training_versions.renditions`
 * is this size, its label, not always its pixel height.
 *
 * Was [360, 540, 720] by height until 2026-12-02. Measured that day on film 01: the 540p copy a
 * Safari phone plays was visibly soft and smeared around the cars, and a portrait film's "720p" came
 * out 470 px wide on a 1,170 px screen. 1080 at CRF 22 is 4.4 MB for 3:24 — the old 720p's size.
 */
export const TRAINING_RENDITION_HEIGHTS = [480, 720, 1080] as const;
/** How long a sent link works. Long enough for a driver out two weeks to get home and watch. */
export const TRAINING_LINK_DAYS = 28;
/** The link page's path; short, because a text message counts characters. */
export const trainingLinkPath = (token: string): string => `/t/${token}`;
/**
 * A link token as it can appear in a URL: 18 random bytes in base64url, so exactly 24 characters of
 * that alphabet (the API's `mintLinkToken`). The portal refuses anything else before a lookup, and the
 * server sends the link page only for a path of this shape — one pattern, read by both.
 */
export const TRAINING_LINK_TOKEN = /^[A-Za-z0-9_-]{24}$/;
/** `trainingLinkPath`'s shape as a route: `/t/<token>`, a trailing slash allowed (a texted link gets one). */
export const TRAINING_LINK_ROUTE = new RegExp(`^/t/${TRAINING_LINK_TOKEN.source.slice(1, -1)}/?$`);

const title = z.string().trim().min(1, "Give it a title.").max(TRAINING_TITLE_MAX, `At most ${TRAINING_TITLE_MAX} characters.`);

// ── the office: catalogue ──────────────────────────────────────────────────────────────────────

export const trainingCourseCreateSchema = z.object({
  title,
  description: z.string().trim().max(600).nullable().optional().default(null),
});
export type TrainingCourseCreate = z.infer<typeof trainingCourseCreateSchema>;

export const trainingCourseUpdateSchema = z
  .object({ title: title.optional(), description: z.string().trim().max(600).nullable().optional(), position: z.number().int().min(0).max(1000).optional(), retire: z.literal(true).optional() })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change." });
export type TrainingCourseUpdate = z.infer<typeof trainingCourseUpdateSchema>;

export const trainingLessonCreateSchema = z.object({ courseId: recordId(), title });
export type TrainingLessonCreate = z.infer<typeof trainingLessonCreateSchema>;

export const trainingLessonUpdateSchema = z
  .object({ title: title.optional(), position: z.number().int().min(0).max(1000).optional(), retire: z.literal(true).optional() })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change." });
export type TrainingLessonUpdate = z.infer<typeof trainingLessonUpdateSchema>;

/** Step 1 of an upload: what the browser is about to send. The API answers with a signed upload URL. */
export const trainingUploadStartSchema = z.object({
  lessonId: recordId(),
  fileName: z.string().trim().min(1).max(200),
  bytes: z.number().int().min(1).max(TRAINING_MEDIA_MAX_BYTES, "The video is larger than 100 MB. Export it smaller first."),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  language: z.enum(["en", "es"]).optional().default("en"),
});
export type TrainingUploadStart = z.infer<typeof trainingUploadStartSchema>;

const chapter = z.object({ title: z.string().trim().min(1).max(80), startMs: z.number().int().min(0) });
export const trainingVersionUpdateSchema = z
  .object({
    chapters: z.array(chapter).max(20).optional(),
    serveCount: z.number().int().min(1).max(20).optional(),
    passCount: z.number().int().min(1).max(20).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change." });
export type TrainingVersionUpdate = z.infer<typeof trainingVersionUpdateSchema>;

export const trainingQuestionSchema = z.object({
  chapter: z.number().int().min(0).max(50),
  /** Which of its segment's points it tests (0650): two questions with one point are two versions (D-TR15). */
  point: z.number().int().min(0).max(9),
  prompt: z.string().trim().min(3, "Write the question.").max(400),
  choices: z.array(z.string().trim().min(1).max(200)).min(2, "A question has at least 2 answers.").max(5, "A question has at most 5 answers."),
  answerIndex: z.number().int().min(0).max(4),
  why: z.string().trim().min(3, "Say why it is right.").max(400),
});
export type TrainingQuestionInput = z.infer<typeof trainingQuestionSchema>;

// ── tap questions and practices (0678, SAMSARA-DRIVER-APP-TRAINING-PLAN §11) ─────────────────────

const px = z.number().min(0).max(4000);
const box = z.tuple([px, px, px, px]).refine(([x1, y1, x2, y2]) => x2 > x1 && y2 > y1, "An area has no size.");
/** A path inside the version's own folder of the training bucket: no climbing out, no absolute path. */
const assetPath = z.string().trim().min(3).max(300).regex(/^[A-Za-z0-9][A-Za-z0-9._/-]*$/, "Not a file of this video.").refine((p) => !p.includes(".."), "Not a file of this video.");

export const trainingTapStepSchema = z
  .object({ img: assetPath, w: z.number().int().min(100).max(4000), h: z.number().int().min(100).max(4000), target: box, label: z.string().trim().max(120).optional() })
  .refine((st) => st.target[2] <= st.w && st.target[3] <= st.h, "The right area is outside the screen.");

/**
 * A tap question, as the loader sends it: its screens come from a take, never drawn on the page (§11.5).
 * Images are paths in the version's folder, uploaded first.
 */
export const trainingTapQuestionSchema = z.object({
  kind: z.literal("tap"),
  chapter: z.number().int().min(0).max(50),
  point: z.number().int().min(0).max(9),
  prompt: z.string().trim().min(3, "Write the question.").max(400),
  steps: z.array(trainingTapStepSchema).min(1).max(5),
  why: z.string().trim().min(3, "Say why it is right.").max(400),
});
export type TrainingTapQuestionInput = z.infer<typeof trainingTapQuestionSchema>;

const simValue = z.union([z.string().max(64), z.number(), z.boolean(), z.null()]);
const simVars = z.record(z.string().min(1).max(40), simValue);
const simElement = z.object({
  id: z.string().min(1).max(200),
  box,
  label: z.string().max(120).optional(),
  go: z.string().min(1).max(60).optional(),
  set: simVars.optional(),
  input: z.object({ field: z.string().min(1).max(40), on: z.record(z.string().max(64), z.string().min(1).max(60)).optional() }).optional(),
  critical: z.string().min(3).max(200).optional(),
});
const simScreen = z.object({
  img: assetPath,
  w: z.number().int().min(100).max(4000),
  h: z.number().int().min(100).max(4000),
  els: z.array(simElement).max(80),
  variants: z.array(z.object({ when: simVars, img: assetPath, els: z.array(simElement).max(80).optional() })).max(10).optional(),
});
export const simGraphSchema = z.object({
  start: z.string().min(1).max(60),
  screens: z.record(z.string().min(1).max(60), simScreen).refine((x) => Object.keys(x).length >= 1 && Object.keys(x).length <= 120, "A practice has 1 to 120 screens."),
});
export const simTaskSchema = z.object({
  text: z.string().trim().min(3).max(300),
  start: simVars.optional(),
  goal: simVars.refine((g) => Object.keys(g).length > 0, "A task needs a goal."),
  forbid: z.array(z.object({ key: z.string().min(1).max(40), equals: simValue.optional(), not: simValue.optional(), reason: z.string().trim().min(3).max(200) })).max(20).optional(),
});

/** `POST /training/versions/:id/sim-assets` — a signed upload URL for one captured screen (`sim/<name>`). */
export const trainingSimAssetSchema = z.object({
  name: z.string().trim().regex(/^sim\/[A-Za-z0-9][A-Za-z0-9._-]{0,120}\.(jpg|jpeg|png|webp)$/, "A screen is named sim/<name>.jpg, .png or .webp."),
  bytes: z.number().int().min(1).max(1024 * 1024, "A screen is at most 1 MB."),
});

/** `PUT /training/versions/:id/practice` — the lesson's practice, built by the authoring tools (§11.3). */
export const trainingPracticeSchema = z.object({
  afterChapter: z.number().int().min(0).max(50),
  title: z.string().trim().min(3).max(120),
  graph: simGraphSchema,
  tasks: z.array(simTaskSchema).min(2, "A practice needs 2 task versions, so a retry is a different task.").max(10),
  sourceAppVersion: z.string().trim().max(60).optional(),
});
export type TrainingPracticeInput = z.infer<typeof trainingPracticeSchema>;

// ── the office: sending ────────────────────────────────────────────────────────────────────────

export const TRAINING_SEND_VIA = ["sms", "email", "copy"] as const;
export type TrainingSendVia = (typeof TRAINING_SEND_VIA)[number];

export const trainingAssignSchema = z.object({
  driverIds: z.array(recordId()).min(1, "Pick at least one driver.").max(200),
  courseId: recordId(),
  /** Null/absent = the whole course. */
  lessonIds: z.array(recordId()).min(1).max(100).nullable().optional().default(null),
  dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().default(null),
  /**
   * The office member confirms every picked driver agreed to texts at the number on file
   * (`DRIVER_TEXT_CONSENT`, D-TR19). Without it a hired driver who never agreed gets email or a link to copy.
   */
  textsAgreed: z.boolean().optional().default(false),
});
export type TrainingAssign = z.infer<typeof trainingAssignSchema>;

/**
 * Send a course to a person who is not on the roster, by name and phone number (0663; owner
 * 2026-11-27). The number is typed by the office in any common shape; the API keeps it as +1 and ten
 * digits (`normaliseUsPhone`) and refuses anything else, and 0663's CHECK is the authority. It is
 * texted on the driver-operations number when the office confirms the person agreed (`textsAgreed`,
 * D-TR19) or the number agreed before; otherwise the link comes back for the office to send.
 */
export const trainingSendToPhoneSchema = z.object({
  name: z.string().trim().min(1, "Write the person's name.").max(120, "At most 120 characters."),
  phone: z.string().trim().min(7, "Write a phone number.").max(30),
  courseId: recordId(),
  lessonIds: z.array(recordId()).min(1).max(100).nullable().optional().default(null),
  dueOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().default(null),
  textsAgreed: z.boolean().optional().default(false),
});
export type TrainingSendToPhone = z.infer<typeof trainingSendToPhoneSchema>;

/**
 * How one driver can be reached, decided by the API (D-TR11): a text only when a number AND a consent
 * that covers it exist — today that is an applicant with SMS consent; email when there is an address;
 * otherwise the office copies the link.
 */
export interface TrainingReach {
  sms: boolean;
  /** Why not, in the office's words, when `sms` is false. */
  smsReason: string | null;
  /** Not texted yet, but would be once the office confirms they agreed (`textsAgreed`, D-TR19). */
  smsIfAgreed: boolean;
  email: string | null;
}

/**
 * How one send went, for the office. `held` (0764, owner 2026-12-10) is a text that waits for texting hours
 * where the person is and goes out by itself at `heldUntil` — an answer, never a stored `last_sent_via`
 * (its CHECK knows sms/email/copy only; the held row lives in `training_held_texts`).
 */
export type TrainingOutcomeVia = TrainingSendVia | "held";

/** One driver's outcome of a send. `link` is present only when the office must deliver it (copy). */
export interface TrainingSendOutcome {
  /** Null when the link went to a person by phone number (0663) rather than a roster driver. */
  driverId: string | null;
  assignmentId: string;
  via: TrainingOutcomeVia;
  ok: boolean;
  /** Why it did not go the way the office asked (no text: STOP, not agreed, …), in the office's words; null when it did. */
  detail: string | null;
  link: string | null;
  /** When `via` is `held`: the instant the text goes (ISO). Null otherwise. */
  heldUntil: string | null;
}

// The driver-operations texting line's words (consent, script, link text, HELP) live in driverTexts.ts.

// ── the office: reading ────────────────────────────────────────────────────────────────────────

export type TrainingVersionState = "draft" | "processing" | "failed" | "ready" | "published" | "withdrawn";

export interface TrainingVersionSummary {
  id: string;
  versionNo: number;
  language: "en" | "es";
  state: TrainingVersionState;
  durationMs: number | null;
  chapters: TrainingChapter[];
  serveCount: number;
  passCount: number;
  questionCount: number;
  /** Where each question belongs, so the office page can say per segment what still blocks a publish. */
  questions: Array<{ chapter: number; point: number }>;
  processError: string | null;
  posterUrl: string | null;
  publishedAt: string | null;
}

export interface TrainingLessonSummary {
  id: string;
  title: string;
  position: number;
  retiredAt: string | null;
  /** Newest first. */
  versions: TrainingVersionSummary[];
}

export interface TrainingCourseSummary {
  id: string;
  title: string;
  description: string | null;
  position: number;
  retiredAt: string | null;
  lessons: TrainingLessonSummary[];
}

/** A question as the office edits it — with its answer, never sent to a driver's page. */
export interface TrainingQuestionView {
  id: string;
  chapter: number;
  point: number;
  prompt: string;
  /** 0678: a tap question has no choices (answerIndex -1); its steps carry signed screen URLs and the right area. */
  kind: "choice" | "tap";
  steps: Array<{ imgUrl: string; w: number; h: number; target: [number, number, number, number]; label?: string }> | null;
  choices: string[];
  answerIndex: number;
  why: string;
  position: number;
}

/** One row of the Progress tab. */
export interface TrainingAssignmentRow {
  id: string;
  /** Null for a person sent the link by phone number, outside the roster (0663). */
  driverId: string | null;
  /** The driver's name, or the name the office gave a phone-number recipient. */
  driverName: string;
  /** A phone-number recipient's number (+1 form); null for a roster driver. */
  recipientPhone: string | null;
  courseId: string;
  courseTitle: string;
  sentAt: string;
  lastSentVia: TrainingSendVia | null;
  /** A text waiting for texting hours (0764): the instant it goes. Null when none waits. */
  textHeldUntil: string | null;
  /**
   * Why the last held text did not go when its window opened (STOP since, consent gone, provider refused), in the
   * office's words — kept on the row so the reason is not only in a toast. Null when nothing to say.
   */
  textNote: string | null;
  dueOn: string | null;
  firstOpenedAt: string | null;
  completedAt: string | null;
  revokedAt: string | null;
  lessons: Array<{
    lessonId: string;
    title: string;
    status: LessonStatus;
    watchedMs: number;
    durationMs: number;
    /** Right on the first try, out of every stop's questions (D-TR16); null before the first stop is answered. */
    firstTry: { correct: number; total: number } | null;
    /** Tries per stop, in stop order: [1, 3, 1] = stop 2 needed two retries. */
    tries: number[];
    /** Answers that came under 2 s after the one before: a tap-through rather than a read (§3.1). */
    fast: number;
    attempts: number;
  }>;
}

// ── the driver's link page ─────────────────────────────────────────────────────────────────────

export interface TrainingPortalLesson {
  lessonId: string;
  versionId: string;
  title: string;
  durationMs: number;
  posterUrl: string;
  status: LessonStatus;
  /** Where the driver stopped, so the list can say "Continue from 1:24" (D-TR20). 0 = not started. */
  positionMs: number;
}

/** `GET /api/public/training/:token` — the list. */
export interface TrainingPortalHome {
  carrier: string;
  firstName: string;
  courseTitle: string;
  dueOn: string | null;
  lessons: TrainingPortalLesson[];
  complete: boolean;
}

/** `GET …/films/:versionId` — one film, ready to play. URLs are signed for minutes. */
export interface TrainingPortalFilm {
  versionId: string;
  title: string;
  durationMs: number;
  chapters: TrainingChapter[];
  renditions: Array<{ height: number; url: string; bytes: number }>;
  posterUrl: string;
  captionsUrl: string | null;
  positionMs: number;
  watched: WatchedRanges;
  status: LessonStatus;
  /** The chapters to watch again after a missed stop. */
  rewatch: number[];
  /**
   * Where the next stop is (D-TR13): the segment whose end pauses the film, or — `status` "quiz" — the
   * segment whose questions are open now, or — "rewatch" — the one to watch again. Null once passed.
   */
  stop: { chapter: number; title: string; startMs: number; endMs: number } | null;
}

/** `POST …/progress` — one span the page played. */
export const trainingProgressSchema = z.object({
  versionId: recordId(),
  fromMs: z.number().int().min(0),
  toMs: z.number().int().min(0),
  positionMs: z.number().int().min(0),
});
export type TrainingProgress = z.infer<typeof trainingProgressSchema>;

/** `POST …/quiz` — start (or resume) the quiz. No answers in it. */
export interface TrainingPortalQuiz {
  attemptId: string;
  /** The stop these questions are about (D-TR13). */
  chapter: number;
  chapterTitle: string;
  /**
   * A tap question (0678) has no choices and carries its screens instead — never the right area: the
   * server grades where the driver tapped.
   */
  questions: Array<{ id: string; prompt: string; kind: "choice" | "tap"; choices: Array<{ id: string; text: string }>; steps: Array<{ imgUrl: string; w: number; h: number; label?: string }> | null }>;
  /** Already answered on this attempt (a resumed quiz), with their feedback. */
  answered: Record<string, TrainingAnswerFeedback>;
}

export const trainingAnswerSchema = z
  .object({
    attemptId: recordId(),
    questionId: recordId(),
    choiceId: z.enum(["a", "b", "c", "d", "e"]).optional(),
    /** A tap question's answer: one tap per step, in the screen's own pixels (0678). */
    taps: z.array(z.object({ x: px, y: px })).min(1).max(5).optional(),
  })
  .refine((a) => (a.choiceId === undefined) !== (a.taps === undefined), { message: "Answer with a choice or with taps." });
export type TrainingAnswer = z.infer<typeof trainingAnswerSchema>;

/** The answer to one question, after it is given. */
export interface TrainingAnswerFeedback {
  right: boolean;
  /** The right answer and why — sent ONLY after a right answer. After a miss both are null (D-TR15). */
  answer: string | null;
  why: string | null;
  chapter: number;
}

/** `POST …/answer` — the feedback, and the result once the last question is answered. */
export interface TrainingAnswerResult {
  feedback: TrainingAnswerFeedback;
  result: { correct: number; total: number; passed: boolean; missedChapters: number[] } | null;
}

// ── the practice step (0678, §11.4) ────────────────────────────────────────────────────────────

/**
 * `POST …/films/:versionId/practice` — start (or resume) the lesson's practice. The graph's images are
 * signed URLs. The whole task is sent, rules included: the page runs the same engine to draw the next
 * screen and stop at a critical error, and the SERVER replays the taps to decide (§11.1).
 */
export interface TrainingPortalPractice {
  runId: string;
  title: string;
  task: { text: string; start?: Record<string, string | number | boolean | null>; goal: Record<string, string | number | boolean | null>; forbid?: Array<{ key: string; equals?: string | number | boolean | null; not?: string | number | boolean | null; reason: string }> };
  graph: z.infer<typeof simGraphSchema>;
  /** The run's taps so far (a driver who lost signal mid-practice continues where they were). */
  inputs: z.infer<typeof simInputSchema>[];
}

export const simInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("tap"), s: z.string().min(1).max(60), x: px, y: px }),
  z.object({ kind: z.literal("type"), s: z.string().min(1).max(60), field: z.string().min(1).max(40), text: z.string().max(64) }),
  z.object({ kind: z.literal("back"), s: z.string().min(1).max(60) }),
]);

/** `POST …/practice-runs/:runId` — the whole tap log so far; `finish` asks for the verdict. */
export const trainingPracticeSubmitSchema = z.object({
  inputs: z.array(simInputSchema).max(400),
  finish: z.boolean(),
});
export type TrainingPracticeSubmit = z.infer<typeof trainingPracticeSubmitSchema>;

/** The server's verdict on a run, from its own replay. `open` = not finished yet (the log is kept). */
export interface TrainingPracticeResult {
  outcome: "open" | "passed" | "failed";
  /** One sentence on what went wrong — the reason, never the fix (D-TR15, D-ST13). */
  reason: string | null;
  status: LessonStatus;
}
