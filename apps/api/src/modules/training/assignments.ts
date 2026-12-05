import type { SupabaseClient } from "@supabase/supabase-js";
import {
  segmentsOf,
  coveredMs,
  normaliseUsPhone,
  TRAINING_LINK_DAYS,
  trainingLinkPath,
  trainingLinkText,
  type TrainingAssign,
  type TrainingAssignmentRow,
  type TrainingReach,
  type TrainingSendOutcome,
  type TrainingSendToPhone,
  type TrainingSendVia,
} from "@silvicom/shared";
import type { Env } from "../../env.js";
import { sendEmail } from "../../lib/mailer.js";
import { mintLinkToken } from "./media.js";
import { refuse, type TrainingRefusal } from "./refusal.js";
import { ASSIGNMENT_COLS, standings, type AssignmentRow, type AttemptRow, type FilmStanding } from "./standing.js";

/**
 * Sending films to drivers, and the office's view of how they are doing (D-TR3, D-TR11).
 *
 * ── HOW A LINK REACHES A DRIVER (D-TR11) ───────────────────────────────────────────────────────
 *   · An applicant who agreed to texts → a text, on the applicants' number and consent (the texter
 *     recruiting hands in; this module never texts by itself).
 *   · A hired driver, or a person sent the link by phone number (0663), whose number agreed to texts
 *     on the driver-operations number → a text on that number (D-TR19, Q-TR9 (a); 0666). The office
 *     confirms the agreement at Send (`textsAgreed`); a number that replied STOP stays stopped. Never
 *     on the applicant number, whose filing covers applicants only (Q-TR9 (c), refused).
 *   · Anybody with an email address → an email.
 *   · Otherwise → the office gets the link to copy and send themselves.
 * The link is in the response ONLY for "copy": a link that went by text or email exists in that
 * message and nowhere else, as the applicant links do.
 */

/** Applicants, on their own number and consent: recruiting's texter (this module may not import recruiting). */
export interface ApplicantTexter {
  canText(admin: SupabaseClient, env: Env, orgId: string, driverId: string, status: string): Promise<{ ok: boolean; reason: string | null }>;
  send(admin: SupabaseClient, env: Env, orgId: string, driverId: string, carrier: string, link: string): Promise<{ ok: boolean; detail: string | null }>;
}

/** Everybody else, on the driver-operations number: messaging's `driverLineTexter` (D-TR19), handed in by app.ts. */
export interface DriverLineTexter {
  available(env: Env): boolean;
  state(admin: SupabaseClient, orgId: string, phone: string): Promise<"agreed" | "stopped" | "none">;
  /** Records the office's word that the number agreed — and, for a roster driver, the driver's texts grant (`driverId`, null = a phone-number recipient). */
  agree(admin: SupabaseClient, orgId: string, phone: string, actorId: string, now: Date, driverId: string | null): Promise<"agreed" | "stopped" | "none">;
  send(admin: SupabaseClient, env: Env, orgId: string, phone: string, body: string, now: Date): Promise<{ ok: boolean; detail: string | null }>;
}

export interface TrainingTexter {
  applicants: ApplicantTexter;
  drivers: DriverLineTexter;
}

/**
 * Text a link on the driver-operations number, recording the office's word first when it was given.
 * `null` = this path does not apply (texting not set up, no usable number): fall through to email/copy.
 */
async function textOnDriverLine(
  admin: SupabaseClient,
  env: Env,
  line: DriverLineTexter,
  orgId: string,
  rawPhone: string | null,
  agreedBy: string | null,
  carrier: string,
  link: string,
  driverId: string | null,
): Promise<{ ok: boolean; detail: string | null } | null> {
  const phone = normaliseUsPhone(rawPhone);
  if (!phone || !line.available(env)) return null;
  const now = new Date();
  const state = agreedBy ? await line.agree(admin, orgId, phone, agreedBy, now, driverId) : await line.state(admin, orgId, phone);
  if (state === "none") return null;
  if (state === "stopped") return { ok: false, detail: "They replied STOP to our texts, so this was not texted." };
  return line.send(admin, env, orgId, phone, trainingLinkText(carrier, link), now);
}

interface DriverRow { id: string; full_name: string | null; email: string | null; phone: string | null; status: string }

const fail = (what: string, e: { message: string }): never => {
  throw new Error(`[training] ${what}: ${e.message}`);
};

async function driversOf(admin: SupabaseClient, orgId: string, ids: readonly string[]): Promise<DriverRow[]> {
  if (!ids.length) return []; // every row a phone-number recipient: nothing to look up
  const { data, error } = await admin.from("drivers").select("id, full_name, email, phone, status").eq("org_id", orgId).in("id", [...ids]);
  if (error) fail("drivers not read", error);
  return (data ?? []) as DriverRow[];
}

async function carrierName(admin: SupabaseClient, orgId: string): Promise<string> {
  const { data } = await admin.from("organizations").select("name").eq("id", orgId).maybeSingle();
  return ((data as { name: string } | null)?.name ?? "Your carrier").trim();
}

/** How each driver can be reached, for the Send tab's "Can we text?" column. */
export async function reachOf(admin: SupabaseClient, env: Env, texter: TrainingTexter, orgId: string, driverIds: readonly string[]): Promise<Record<string, TrainingReach>> {
  const out: Record<string, TrainingReach> = {};
  for (const d of await driversOf(admin, orgId, driverIds)) {
    const email = d.email?.trim() || null;
    if (!d.phone) {
      out[d.id] = { sms: false, smsReason: "No phone number on file.", smsIfAgreed: false, email };
    } else if (d.status === "applicant") {
      const t = await texter.applicants.canText(admin, env, orgId, d.id, d.status);
      out[d.id] = { sms: t.ok, smsReason: t.reason, smsIfAgreed: false, email };
    } else {
      out[d.id] = { ...(await driverLineReach(admin, env, texter.drivers, orgId, d.phone)), email };
    }
  }
  return out;
}

async function driverLineReach(admin: SupabaseClient, env: Env, line: DriverLineTexter, orgId: string, rawPhone: string): Promise<Omit<TrainingReach, "email">> {
  if (!line.available(env)) return { sms: false, smsReason: "Texting drivers is not set up yet. Send by email or copy the link.", smsIfAgreed: false };
  const phone = normaliseUsPhone(rawPhone);
  if (!phone) return { sms: false, smsReason: "The phone number on file is not a US or Canada number.", smsIfAgreed: false };
  const state = await line.state(admin, orgId, phone);
  if (state === "stopped") return { sms: false, smsReason: "They replied STOP to our texts.", smsIfAgreed: false };
  if (state === "none") return { sms: false, smsReason: "Not agreed to texts yet. Tick that they agreed to text them.", smsIfAgreed: true };
  return { sms: true, smsReason: null, smsIfAgreed: false };
}

/**
 * The email says "training videos", not "safety videos": the platform carries more than one course since
 * the Samsara Driver app course (SAMSARA-DRIVER-APP-TRAINING-PLAN §10.1, "the same platform"), and the
 * course's own title says which. The TEXT (`trainingLinkText`) still says "safety videos" on purpose: it
 * is quoted word for word in the driver number's toll-free filing (927fc6df…, refiled 2026-12-01), and a
 * message that differs from the filing while it is under review risks the approval. It changes after the
 * number reads Verified, in its own PR.
 */
export function trainingEmail(carrier: string, firstName: string, courseTitle: string, link: string, dueOn: string | null) {
  const due = dueOn ? ` Please finish by ${dueOn}.` : "";
  const text =
    `Hi ${firstName},\n\n${carrier} has sent you training videos: ${courseTitle}. Each one is a few minutes, with a short quiz after it.${due}\n\n` +
    `Watch them only when you are parked:\n${link}\n\nThe link is yours; please do not share it.\n`;
  const html =
    `<p>Hi ${esc(firstName)},</p><p>${esc(carrier)} has sent you training videos: <b>${esc(courseTitle)}</b>. Each one is a few minutes, with a short quiz after it.${esc(due)}</p>` +
    `<p><a href="${esc(link)}" style="display:inline-block;padding:12px 18px;background:#1f4e8c;color:#fff;border-radius:8px;text-decoration:none;font-weight:600">Open my training videos</a></p>` +
    `<p>Watch them only when you are parked. The link is yours; please do not share it.</p>`;
  return { subject: `${carrier}: your training videos`, text, html };
}
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Send a course (or some of its films) to drivers: one assignment and one link each. */
export async function assign(
  admin: SupabaseClient,
  env: Env,
  texter: TrainingTexter,
  orgId: string,
  userId: string,
  body: TrainingAssign,
): Promise<TrainingSendOutcome[] | TrainingRefusal> {
  const course = await sendableCourse(admin, orgId, body.courseId, body.lessonIds);
  if ("refused" in course) return course;
  const drivers = await driversOf(admin, orgId, body.driverIds);
  if (drivers.length !== new Set(body.driverIds).size) return refuse(404, "not_found", "One of the picked drivers is not in this company.");
  const carrier = await carrierName(admin, orgId);
  const title = course.title;
  const out: TrainingSendOutcome[] = [];
  for (const d of drivers) {
    const { token, hash } = mintLinkToken();
    const { data: row, error } = await admin
      .from("training_assignments")
      .insert({
        org_id: orgId,
        driver_id: d.id,
        course_id: body.courseId,
        lesson_ids: body.lessonIds,
        due_on: body.dueOn,
        token_hash: hash,
        link_expires_at: new Date(Date.now() + TRAINING_LINK_DAYS * 86_400_000).toISOString(),
        created_by: userId,
      })
      .select("id")
      .single();
    if (error || !row) fail("assignment not made", error ?? { message: "no row" });
    out.push(await deliver(admin, env, texter, orgId, (row as { id: string }).id, d, carrier, title, body.dueOn, token, body.textsAgreed ? userId : null));
  }
  return out;
}

/** The course a send names, live and in this carrier, with every picked film in it. */
async function sendableCourse(admin: SupabaseClient, orgId: string, courseId: string, lessonIds: string[] | null): Promise<{ title: string } | TrainingRefusal> {
  const { data: course, error: ce } = await admin.from("training_courses").select("id, title, retired_at").eq("org_id", orgId).eq("id", courseId).maybeSingle();
  if (ce) fail("course not read", ce);
  if (!course || (course as { retired_at: string | null }).retired_at) return refuse(404, "not_found", "No such course.");
  if (lessonIds) {
    const { data: ls, error } = await admin.from("training_lessons").select("id").eq("org_id", orgId).eq("course_id", courseId).in("id", lessonIds);
    if (error) fail("films not read", error);
    if ((ls ?? []).length !== new Set(lessonIds).size) return refuse(422, "lessons", "One of the picked films is not in this course.");
  }
  return { title: (course as { title: string }).title };
}

const linkOf = (env: Env, token: string) => `${env.WEB_APP_URL.replace(/\/+$/, "")}${trainingLinkPath(token)}`;

/**
 * Send a course to a person by name and phone number, outside the roster (0663): texted on the
 * driver-operations number when the number agreed (now or before, D-TR19), otherwise the link comes
 * back for the office to send.
 */
export async function assignToPhone(
  admin: SupabaseClient,
  env: Env,
  texter: TrainingTexter,
  orgId: string,
  userId: string,
  body: TrainingSendToPhone,
): Promise<TrainingSendOutcome | TrainingRefusal> {
  const phone = normaliseUsPhone(body.phone);
  if (!phone) return refuse(422, "phone", "That is not a US or Canada phone number. Write it with its area code, like (312) 555-0188.");
  const course = await sendableCourse(admin, orgId, body.courseId, body.lessonIds);
  if ("refused" in course) return course;
  const { token, hash } = mintLinkToken();
  const now = new Date().toISOString();
  const { data: row, error } = await admin
    .from("training_assignments")
    .insert({
      org_id: orgId,
      driver_id: null,
      recipient_name: body.name,
      recipient_phone: phone,
      course_id: body.courseId,
      lesson_ids: body.lessonIds,
      due_on: body.dueOn,
      token_hash: hash,
      link_expires_at: new Date(Date.now() + TRAINING_LINK_DAYS * 86_400_000).toISOString(),
      created_by: userId,
      last_sent_at: now,
      last_sent_via: "copy",
    })
    .select("id")
    .single();
  if (error || !row) fail("assignment not made", error ?? { message: "no row" });
  const assignmentId = (row as { id: string }).id;
  return textOrCopy(admin, env, texter, orgId, assignmentId, phone, body.textsAgreed ? userId : null, token);
}

/** A phone-number recipient's link: texted when the number agreed, otherwise back to the office to copy. */
async function textOrCopy(
  admin: SupabaseClient,
  env: Env,
  texter: TrainingTexter,
  orgId: string,
  assignmentId: string,
  phone: string,
  agreedBy: string | null,
  token: string,
): Promise<TrainingSendOutcome> {
  const link = linkOf(env, token);
  const r = await textOnDriverLine(admin, env, texter.drivers, orgId, phone, agreedBy, await carrierName(admin, orgId), link, null);
  if (r?.ok) {
    const { error } = await admin.from("training_assignments").update({ last_sent_at: new Date().toISOString(), last_sent_via: "sms" }).eq("org_id", orgId).eq("id", assignmentId);
    if (error) fail("send not recorded", error);
    return { driverId: null, assignmentId, via: "sms", ok: true, detail: null, link: null };
  }
  return { driverId: null, assignmentId, via: "copy", ok: true, detail: r?.detail ?? null, link };
}

/** Deliver one link by the best way open, and stamp how it went. */
async function deliver(
  admin: SupabaseClient,
  env: Env,
  texter: TrainingTexter,
  orgId: string,
  assignmentId: string,
  d: DriverRow,
  carrier: string,
  courseTitle: string,
  dueOn: string | null,
  token: string,
  agreedBy: string | null,
): Promise<TrainingSendOutcome> {
  const link = linkOf(env, token);
  let via: TrainingSendVia = "copy";
  const ok = true;
  let detail: string | null = null;
  if (d.status === "applicant") {
    const text = d.phone ? await texter.applicants.canText(admin, env, orgId, d.id, d.status) : { ok: false, reason: null };
    if (text.ok) {
      const r = await texter.applicants.send(admin, env, orgId, d.id, carrier, link);
      if (r.ok) via = "sms";
      else detail = r.detail;
    }
  } else {
    const r = await textOnDriverLine(admin, env, texter.drivers, orgId, d.phone, agreedBy, carrier, link, d.id);
    if (r?.ok) via = "sms";
    else if (r) detail = r.detail;
  }
  if (via === "copy" && d.email?.trim()) {
    const first = (d.full_name ?? "").trim().split(/\s+/)[0] || "there";
    const r = await sendEmail(env, { to: [d.email.trim()], ...trainingEmail(carrier, first, courseTitle, link, dueOn) });
    if (r.ok) via = "email";
    else detail = detail ?? `Email not sent${r.detail ? `: ${r.detail}` : ""}.`;
  }
  const { error } = await admin
    .from("training_assignments")
    .update({ last_sent_at: new Date().toISOString(), last_sent_via: via })
    .eq("org_id", orgId)
    .eq("id", assignmentId);
  if (error) fail("send not recorded", error);
  return { driverId: d.id, assignmentId, via, ok, detail, link: via === "copy" ? link : null };
}

/** Send again: a NEW link replaces the old one (the old one stops working), delivered the same way. */
export async function resend(admin: SupabaseClient, env: Env, texter: TrainingTexter, orgId: string, assignmentId: string): Promise<TrainingSendOutcome | TrainingRefusal> {
  const { data, error } = await admin.from("training_assignments").select(`${ASSIGNMENT_COLS}`).eq("org_id", orgId).eq("id", assignmentId).maybeSingle();
  if (error) fail("assignment not read", error);
  const a = data as AssignmentRow | null;
  if (!a) return refuse(404, "not_found", "No such assignment.");
  if (a.revoked_at) return refuse(409, "revoked", "This link was cancelled. Send the training again.");
  const [d] = a.driver_id ? await driversOf(admin, orgId, [a.driver_id]) : [];
  if (a.driver_id && !d) return refuse(404, "not_found", "The driver is no longer in this company.");
  const { token, hash } = mintLinkToken();
  const expires = new Date(Date.now() + TRAINING_LINK_DAYS * 86_400_000).toISOString();
  if (!d) {
    // A phone-number recipient: texted again if the number agreed and has not said STOP, else to copy.
    const { error: pe } = await admin
      .from("training_assignments")
      .update({ token_hash: hash, link_expires_at: expires, last_sent_at: new Date().toISOString(), last_sent_via: "copy" })
      .eq("org_id", orgId)
      .eq("id", assignmentId);
    if (pe) fail("link not replaced", pe);
    return textOrCopy(admin, env, texter, orgId, assignmentId, a.recipient_phone ?? "", null, token);
  }
  const { error: ue } = await admin
    .from("training_assignments")
    .update({ token_hash: hash, link_expires_at: expires })
    .eq("org_id", orgId)
    .eq("id", assignmentId);
  if (ue) fail("link not replaced", ue);
  const { data: c } = await admin.from("training_courses").select("title").eq("org_id", orgId).eq("id", a.course_id).maybeSingle();
  return deliver(admin, env, texter, orgId, assignmentId, d, await carrierName(admin, orgId), (c as { title: string } | null)?.title ?? "Safety training", a.due_on, token, null);
}

export async function revoke(admin: SupabaseClient, orgId: string, userId: string, assignmentId: string): Promise<true | TrainingRefusal> {
  const { data, error } = await admin
    .from("training_assignments")
    .update({ revoked_at: new Date().toISOString(), revoked_by: userId })
    .eq("org_id", orgId)
    .eq("id", assignmentId)
    .is("revoked_at", null)
    .select("id");
  if (error) fail("not cancelled", error);
  return (data ?? []).length ? true : refuse(409, "revoked", "This link is already cancelled, or does not exist.");
}

/** The Progress tab: every assignment, newest first, with each film's status, watch time and best quiz. */
export async function progressRows(admin: SupabaseClient, orgId: string): Promise<TrainingAssignmentRow[]> {
  const { data, error } = await admin.from("training_assignments").select(ASSIGNMENT_COLS).eq("org_id", orgId).order("created_at", { ascending: false }).limit(500);
  if (error) fail("assignments not read", error);
  const rows = (data ?? []) as AssignmentRow[];
  if (!rows.length) return [];
  const [stand, drivers, courses] = await Promise.all([
    standings(admin, orgId, rows),
    driversOf(admin, orgId, [...new Set(rows.flatMap((r) => (r.driver_id ? [r.driver_id] : [])))]),
    admin.from("training_courses").select("id, title").eq("org_id", orgId),
  ]);
  if (courses.error) fail("courses not read", courses.error);
  const names = new Map(drivers.map((d) => [d.id, d.full_name ?? "Unnamed driver"]));
  const titles = new Map(((courses.data ?? []) as Array<{ id: string; title: string }>).map((c) => [c.id, c.title]));
  return rows.map((a) => {
    const films = stand.get(a.id) ?? [];
    return {
      id: a.id,
      driverId: a.driver_id,
      driverName: a.driver_id ? (names.get(a.driver_id) ?? "Unnamed driver") : (a.recipient_name ?? "Unnamed"),
      recipientPhone: a.driver_id ? null : a.recipient_phone,
      courseId: a.course_id,
      courseTitle: titles.get(a.course_id) ?? "",
      sentAt: a.last_sent_at ?? a.created_at,
      lastSentVia: a.last_sent_via,
      dueOn: a.due_on,
      firstOpenedAt: a.first_opened_at,
      completedAt: a.completed_at,
      revokedAt: a.revoked_at,
      lessons: films.map((f) => {
        const submitted = f.attempts.filter((x) => x.submitted_at);
        return {
          lessonId: f.lessonId,
          title: f.title,
          status: f.status,
          watchedMs: coveredMs(f.progress?.watched ?? [], 0, f.version.duration_ms),
          durationMs: f.version.duration_ms,
          ...stopScores(f, submitted),
          attempts: submitted.length,
        };
      }),
    };
  });
}

/** An answer this soon after the one before it (or after the stop opened) is a tap-through (§3.1). */
export const FAST_ANSWER_MS = 2000;

/**
 * The office's view of one film's stops (D-TR16): right on the first try out of every stop's questions,
 * tries per stop in stop order, and answers that came too fast to have been read. A stop's attempts are
 * told apart by the chapter of the questions they served.
 */
export function stopScores(f: FilmStanding, submitted: readonly AttemptRow[]): { firstTry: { correct: number; total: number } | null; tries: number[]; fast: number } {
  const chapterOf = new Map(f.bank.map((q) => [q.id, q.chapter]));
  const answerOf = new Map(f.bank.map((q) => [q.id, q.answer]));
  const stops = segmentsOf(f.version.chapters ?? [], f.version.duration_ms, f.bank).map((s) => s.chapter);
  const byStop = new Map<number, AttemptRow[]>();
  for (const x of submitted) {
    const c = chapterOf.get(x.served[0]?.questionId ?? "");
    if (c !== undefined) byStop.set(c, [...(byStop.get(c) ?? []), x]);
  }
  let correct = 0;
  let total = 0;
  for (const c of stops) {
    const first = byStop.get(c)?.[0];
    if (!first) continue;
    total += first.served.length;
    correct += first.served.filter((s) => first.answers?.[s.questionId] === answerOf.get(s.questionId)).length;
  }
  let fast = 0;
  for (const x of submitted) {
    const times = x.served.map((s) => x.answered_at?.[s.questionId]).filter((t): t is string => !!t).map((t) => Date.parse(t)).sort((a, b) => a - b);
    let prev = Date.parse(x.started_at);
    for (const t of times) {
      if (t - prev < FAST_ANSWER_MS) fast++;
      prev = t;
    }
  }
  return { firstTry: total ? { correct, total } : null, tries: stops.map((c) => byStop.get(c)?.length ?? 0), fast };
}
