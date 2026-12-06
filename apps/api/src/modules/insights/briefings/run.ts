import type { SupabaseClient } from "@supabase/supabase-js";
import {
  BRIEFING_ALERT,
  briefingDedupeKey,
  briefingFacts,
  briefingPeriod,
  briefingTitle,
  briefingViewFor,
  briefingViewSignature,
  organizationTimezone,
  renderBriefingEmail,
  todayInZone,
  type AlertMember,
  type BriefingKind,
  type BriefingRecord,
} from "@silvicom/shared";
import type { Env } from "../../../env.js";
import { emailOnRoute, keysAlreadySent, notify, readAlertAudience, recipientsFor } from "../../messaging/index.js";
import { BriefingFiguresError, readBriefingFigures, type BriefingWorker } from "./figures.js";
import { readBriefingSendingOn } from "./sending.js";
import type { BriefingProseResult } from "./prose.js";

/**
 * One operations briefing for one carrier (OPERATIONS-ORCHESTRATOR-PLAN D-ORC25, ORC-R1, Q-ORC11).
 *
 *   0. ON? — the briefing's own switch (`briefing_settings`, 0727). No row = off: owner ruling 2026-12-06, "stop
 *      sending these emails by default". Read before anything else, so an off briefing costs one row read.
 *   1. WHO — the alert's route (`ops_briefing_daily` / `_weekly`, Settings › Notifications): the same
 *      resolver every routed alert uses, so nobody outside the Briefings page is ever mailed and a person
 *      the carrier named by hand is. Email only goes to a member with a login address.
 *   2. ALREADY SENT? — the delivery ledger's key for this period. The scheduler ticks hourly from 07:00;
 *      once anybody has it, the later ticks stop here without reading a figure.
 *   3. FIGURES — read once (figures.ts). A failed figure sends NOTHING: each recipient gets a bell saying
 *      which figure failed, once per period, and the next hourly tick tries again until noon.
 *   4. VIEW — per person, what their own sign-in may see (`briefingViewFor`): a reader without
 *      `accounting` gets hours and counts and no dollars, a reader who cannot open the Follow-ups desk
 *      gets no follow-up line.
 *   5. PROSE — once per distinct view, not once per person; the plain text when the model is unavailable.
 *   6. SEND — one email per person through the delivery ledger, which keeps what was sent for the
 *      Briefings page. A person whose route also asks for the bell gets "your briefing is ready".
 *
 * Every read is org-scoped by the functions it calls; this file adds one (the carrier's timezone).
 */

export type BriefingRunStatus = "off" | "no_recipients" | "already_sent" | "figures_failed" | "sent";

export interface BriefingRunResult {
  status: BriefingRunStatus;
  periodLabel: string;
  sent: number;
  failed: number;
  /** The figure that stopped the briefing, when `figures_failed`. */
  failedFigure?: string;
}

export interface BriefingRunDeps {
  writeProse: (kind: BriefingKind, facts: readonly string[]) => Promise<BriefingProseResult>;
  /** The runner's AI workers, for D-ORC58's figures (ORC-R5): orchestration/opsRegistry.ts `opsWorkers`. */
  workers?: () => readonly BriefingWorker[];
}

/** Where the Briefings page lives — the email's last link and the bell's deep link (web `notificationRoute.ts`). */
export const BRIEFINGS_PATH = "/operations/briefings";

async function orgTimezone(admin: SupabaseClient, orgId: string): Promise<string> {
  const { data } = await admin.from("organizations").select("operating_hours").eq("id", orgId).maybeSingle();
  return organizationTimezone((data as { operating_hours?: object | null } | null)?.operating_hours);
}

export async function runBriefing(
  admin: SupabaseClient,
  env: Env,
  orgId: string,
  kind: BriefingKind,
  deps: BriefingRunDeps,
  now: Date = new Date(),
): Promise<BriefingRunResult> {
  const period = briefingPeriod(kind, todayInZone(now, await orgTimezone(admin, orgId)));
  const alert = BRIEFING_ALERT[kind];
  const result = (status: BriefingRunStatus, extra: Partial<BriefingRunResult> = {}): BriefingRunResult => ({ status, periodLabel: period.label, sent: 0, failed: 0, ...extra });

  if (!(await readBriefingSendingOn(admin, orgId, kind))) return result("off");

  const audience = await readAlertAudience(admin, env, orgId, alert);
  const routed = recipientsFor(alert, audience, {});
  const members = new Map(audience.directory.members.map((m) => [m.userId, m]));
  const recipients = [...routed]
    .filter(([userId, channels]) => channels.has("email") && members.has(userId))
    .map(([userId, channels]) => ({ member: members.get(userId) as AlertMember, email: audience.directory.emailOf.get(userId)!, bell: channels.has("bell") }));
  if (recipients.length === 0) return result("no_recipients");

  const key = briefingDedupeKey(kind, orgId, period);
  if ((await keysAlreadySent(admin, orgId, [`email:${key}`])).size > 0) return result("already_sent");

  let figures;
  try {
    figures = await readBriefingFigures(admin, env, orgId, period, recipients.map((r) => r.member.role), now, deps.workers?.() ?? []);
  } catch (e) {
    const figure = e instanceof BriefingFiguresError ? e.figure : "a figure";
    console.error(`[briefings] org ${orgId}: ${kind} briefing for ${period.label} not sent — ${e instanceof Error ? e.message : String(e)}`);
    const title = `The ${kind} operations briefing was not sent`;
    for (const r of recipients) {
      await notify(admin, {
        orgId,
        userId: r.member.userId,
        category: alert,
        title,
        body: `The ${figure} figures for ${period.label} could not be read, so nothing was emailed. It is tried again every hour until noon.`,
        severity: "warning",
        dedupeKey: `${key}:not_sent`,
      });
    }
    return result("figures_failed", { failedFigure: figure });
  }

  const generatedAt = now.toISOString();
  const prose = new Map<string, Promise<BriefingProseResult>>();
  let sent = 0;
  let failed = 0;
  for (const r of recipients) {
    const view = briefingViewFor(r.member, figures);
    const facts = briefingFacts(period, view);
    const signature = briefingViewSignature(view);
    if (!prose.has(signature)) prose.set(signature, deps.writeProse(kind, facts));
    const written = await prose.get(signature)!;
    const record: BriefingRecord = {
      version: 1,
      kind,
      period: { from: period.from, to: period.to, label: period.label },
      view,
      facts,
      paragraphs: written.paragraphs,
      prose: written.source,
      generatedAt,
    };
    const email = renderBriefingEmail(record, env.WEB_APP_URL, BRIEFINGS_PATH);
    try {
      const outcome = await emailOnRoute(admin, env, orgId, alert, { userId: r.member.userId, email: r.email }, {
        item: { key, line: `${briefingTitle(record)} — ${period.label}`, briefing: record },
        title: briefingTitle(record),
        ...email,
      });
      if (outcome === "sent") sent += 1;
      else if (outcome === "failed") failed += 1;
      if (outcome !== "already_sent" && r.bell) {
        await notify(admin, { orgId, userId: r.member.userId, category: alert, title: `Your ${kind} operations briefing is ready`, body: period.label, dedupeKey: key });
      }
    } catch (e) {
      failed += 1;
      console.error(`[briefings] org ${orgId}: ${kind} briefing to one recipient failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return result("sent", { sent, failed });
}
