import type { SupabaseClient } from "@supabase/supabase-js";
import { TRAINING_LINK_DAYS } from "@silvicom/shared";
import type { Env } from "../../env.js";
import { writeAudit } from "../../lib/audit.js";
import { mintLinkToken } from "./media.js";
import { carrierName, linkOf, textOnDriverLine, type DriverLineSender } from "./textLine.js";

/**
 * Training texts that wait for texting hours (0769; owner 2026-12-10, "proceed as proposed").
 *
 * ── WHY ────────────────────────────────────────────────────────────────────────────────────────
 * The driver line texts only 9 am–8 pm where the person's truck is, and 1–6 pm Central for a person whose
 * location is unknown — every phone-number recipient (D-ORC74). Until this, the office's Send outside those
 * hours was REFUSED: a toast said so for a few seconds and the link came back to copy. On 2026-12-10 the office
 * sent a course at 11:01 CT, the toast went unread, and the text "never came". The applicant outbox (A-11)
 * and the idle texts already wait for the window; now training's do too.
 *
 * ── THE LINK IS MINTED WHEN THE TEXT GOES ──────────────────────────────────────────────────────
 * Nothing here stores a link: a plaintext bearer token in the database is what 0232/Q-AX5 refused. When the
 * window opens the drain mints a new token, writes its hash to the assignment (as Send again does), then texts
 * — rotate first, then send (0232's order: a failure between the two costs a text, never a dead link that went
 * out). A held send hands the office no link, so no copied link is killed by the rotation.
 *
 * ── WHEN THE WINDOW OPENS ──────────────────────────────────────────────────────────────────────
 * The line is asked again, with every gate (STOP, consent, hours). A text it still refuses for hours (the truck
 * crossed into another zone) waits again until its new opening; any other refusal settles the row `refused`
 * with the line's sentence, which the Progress tab shows on the row (`textNote`). A cancelled link or a
 * finished course settles it `cancelled` without a text.
 *
 * Every query names its org: the service role bypasses RLS. The drain walks each org's own queue in turn, as
 * the applicant outbox does (`runSmsOutboxOnce`).
 */

/** A single drain takes at most this many due texts per org; the rest go on the next tick, minutes later. */
const BATCH = 50;

const fail = (what: string, e: { message: string }): never => {
  throw new Error(`[training-held-texts] ${what}: ${e.message}`);
};

/** Settle the assignment's open held text, if any, as cancelled — Send again and Cancel link call this first. */
export async function cancelHeldText(admin: SupabaseClient, orgId: string, assignmentId: string, now: Date = new Date()): Promise<void> {
  const { error } = await admin
    .from("training_held_texts")
    .update({ settled_at: now.toISOString(), outcome: "cancelled" })
    .eq("org_id", orgId)
    .eq("assignment_id", assignmentId)
    .is("settled_at", null);
  if (error) fail("not cancelled", error);
}

/** Hold the assignment's text until `notBefore`. One open row per assignment (0769's unique index): any older one is cancelled first. */
export async function holdText(admin: SupabaseClient, orgId: string, assignmentId: string, notBefore: string, userId: string | null, now: Date = new Date()): Promise<void> {
  await cancelHeldText(admin, orgId, assignmentId, now);
  const { error } = await admin.from("training_held_texts").insert({ org_id: orgId, assignment_id: assignmentId, not_before: notBefore, created_by: userId });
  if (error) fail("not held", error);
}

/** What the Progress tab says about each assignment's text: when a held one goes, or why the last one did not. */
export async function heldTextsOf(admin: SupabaseClient, orgId: string, assignmentIds: readonly string[]): Promise<Map<string, { until: string | null; note: string | null }>> {
  const out = new Map<string, { until: string | null; note: string | null }>();
  if (!assignmentIds.length) return out;
  const { data, error } = await admin
    .from("training_held_texts")
    .select("assignment_id, not_before, settled_at, outcome, detail, created_at")
    .eq("org_id", orgId)
    .in("assignment_id", [...assignmentIds])
    .order("created_at", { ascending: false });
  if (error) fail("not read", error);
  for (const r of (data ?? []) as HeldRow[]) {
    if (out.has(r.assignment_id)) continue; // newest first: the latest row speaks for the assignment
    if (!r.settled_at) out.set(r.assignment_id, { until: r.not_before, note: null });
    else if (r.outcome === "refused") out.set(r.assignment_id, { until: null, note: r.detail });
  }
  return out;
}

interface HeldRow { id: string; assignment_id: string; not_before: string; settled_at: string | null; outcome: string | null; detail: string | null; created_at: string }

export interface HeldDrainResult { sent: number; refused: number; cancelled: number; waiting: number }

/** Every org's due held texts, one org at a time; an org that fails is logged and the next one still runs. */
export async function drainHeldTrainingTexts(admin: SupabaseClient, env: Env, line: DriverLineSender, now: Date): Promise<HeldDrainResult> {
  const total: HeldDrainResult = { sent: 0, refused: 0, cancelled: 0, waiting: 0 };
  if (!line.available(env)) return total; // nothing could go; the rows wait, untouched, for the line to be set up
  const { data: orgs, error } = await admin.from("organizations").select("id");
  if (error) fail("organizations not read", error);
  for (const o of (orgs ?? []) as Array<{ id: string }>) {
    try {
      const r = await drainOrg(admin, env, line, o.id, now);
      total.sent += r.sent; total.refused += r.refused; total.cancelled += r.cancelled; total.waiting += r.waiting;
    } catch (e) {
      console.error(`[training-held-texts] org ${o.id} failed:`, e instanceof Error ? e.message : e);
    }
  }
  return total;
}

async function drainOrg(admin: SupabaseClient, env: Env, line: DriverLineSender, orgId: string, now: Date): Promise<HeldDrainResult> {
  const r: HeldDrainResult = { sent: 0, refused: 0, cancelled: 0, waiting: 0 };
  const { data, error } = await admin
    .from("training_held_texts")
    .select("id, assignment_id, not_before, settled_at, outcome, detail, created_at")
    .eq("org_id", orgId)
    .is("settled_at", null)
    .lte("not_before", now.toISOString())
    .order("not_before", { ascending: true })
    .limit(BATCH);
  if (error) fail("queue not read", error);
  const due = (data ?? []) as HeldRow[];
  if (!due.length) return r;
  const carrier = await carrierName(admin, orgId);
  for (const h of due) r[await sendOne(admin, env, line, orgId, h, carrier, now)]++;
  return r;
}

interface AssignmentForText { id: string; driver_id: string | null; recipient_phone: string | null; revoked_at: string | null; completed_at: string | null }

/** Settle a claimed-or-open row. `sent` is written first as the claim (below), so a second drain never texts twice. */
async function settle(admin: SupabaseClient, orgId: string, id: string, outcome: "sent" | "refused" | "cancelled", detail: string | null, now: Date, onlyOpen: boolean): Promise<boolean> {
  let q = admin.from("training_held_texts").update({ settled_at: now.toISOString(), outcome, detail: detail?.slice(0, 500) ?? null }).eq("org_id", orgId).eq("id", id);
  if (onlyOpen) q = q.is("settled_at", null);
  const { data, error } = await q.select("id");
  if (error) fail("not settled", error);
  return ((data ?? []) as unknown[]).length > 0;
}

async function sendOne(admin: SupabaseClient, env: Env, line: DriverLineSender, orgId: string, h: HeldRow, carrier: string, now: Date): Promise<keyof HeldDrainResult> {
  const { data, error } = await admin
    .from("training_assignments")
    .select("id, driver_id, recipient_phone, revoked_at, completed_at")
    .eq("org_id", orgId)
    .eq("id", h.assignment_id)
    .maybeSingle();
  if (error) fail("assignment not read", error);
  const a = data as AssignmentForText | null;
  if (!a || a.revoked_at || a.completed_at) {
    await settle(admin, orgId, h.id, "cancelled", null, now, true);
    return "cancelled";
  }
  const phone = a.driver_id ? await driverPhone(admin, orgId, a.driver_id) : a.recipient_phone;
  // The claim: only the drain whose update finds the row still open sends.
  if (!(await settle(admin, orgId, h.id, "sent", null, now, true))) return "cancelled";
  try {
    return await textClaimed(admin, env, line, orgId, h, a, phone, carrier, now);
  } catch (e) {
    // A claimed row must not read `sent` for a text that did not go: the office sees why and sends again.
    await settle(admin, orgId, h.id, "refused", "Not texted: the server hit an error when texting hours opened. Send again, or copy the link.", now, false);
    throw e;
  }
}

async function textClaimed(
  admin: SupabaseClient, env: Env, line: DriverLineSender, orgId: string, h: HeldRow, a: AssignmentForText, phone: string | null, carrier: string, now: Date,
): Promise<keyof HeldDrainResult> {
  const { token, hash } = mintLinkToken();
  const { data: rotated, error: re } = await admin
    .from("training_assignments")
    .update({ token_hash: hash, link_expires_at: new Date(now.getTime() + TRAINING_LINK_DAYS * 86_400_000).toISOString() })
    .eq("org_id", orgId)
    .eq("id", a.id)
    .is("revoked_at", null)
    .select("id");
  if (re) fail("link not replaced", re);
  if (!((rotated ?? []) as unknown[]).length) {
    await settle(admin, orgId, h.id, "cancelled", null, now, false); // cancelled in the seconds since it was read
    return "cancelled";
  }
  const ans = await textOnDriverLine(admin, env, line, orgId, phone, null, carrier, linkOf(env, token), a.driver_id, now);
  if (ans?.ok) {
    const { error: se } = await admin.from("training_assignments").update({ last_sent_at: now.toISOString(), last_sent_via: "sms" }).eq("org_id", orgId).eq("id", a.id);
    if (se) fail("send not recorded", se);
    await writeAudit(admin, { orgId, actorId: null, action: "training.held_text_sent", entity: "training_assignments", entityId: a.id, meta: { heldId: h.id } });
    return "sent";
  }
  if (ans?.opensAt) return waitAgain(admin, orgId, h, ans.opensAt);
  const detail = ans?.detail ?? "Not texted: they have not agreed to texts at this number, or texting is not set up. Send again, or copy the link.";
  await settle(admin, orgId, h.id, "refused", detail, now, false);
  await writeAudit(admin, { orgId, actorId: null, action: "training.held_text_refused", entity: "training_assignments", entityId: a.id, meta: { heldId: h.id } });
  return "refused";
}

/**
 * Still outside the hours (the person's truck moved zones): the claimed row opens again with the new time. A
 * newer held row for the same assignment (the office sent again meanwhile) owns the assignment, so this one
 * stays settled, as cancelled.
 */
async function waitAgain(admin: SupabaseClient, orgId: string, h: HeldRow, opensAt: string): Promise<"waiting" | "cancelled"> {
  const { error } = await admin.from("training_held_texts").update({ settled_at: null, outcome: null, not_before: opensAt }).eq("org_id", orgId).eq("id", h.id);
  if (!error) return "waiting";
  if ((error as { code?: string }).code !== "23505") fail("not held again", error);
  const { error: ce } = await admin.from("training_held_texts").update({ outcome: "cancelled" }).eq("org_id", orgId).eq("id", h.id);
  if (ce) fail("not settled", ce);
  return "cancelled";
}

async function driverPhone(admin: SupabaseClient, orgId: string, driverId: string): Promise<string | null> {
  const { data, error } = await admin.from("drivers").select("phone").eq("org_id", orgId).eq("id", driverId).maybeSingle();
  if (error) fail("driver not read", error);
  return (data as { phone: string | null } | null)?.phone ?? null;
}
