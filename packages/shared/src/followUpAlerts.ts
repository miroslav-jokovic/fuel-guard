import type { AlertScope } from "./alertRouting.js";
import {
  categorySection,
  FOLLOW_UP_DESK_SECTIONS,
  FOLLOW_UP_DESK_SURFACES,
  FOLLOW_UP_ON_CALL_DESK,
  followUpDeskWords,
  type FollowUpDeskSection,
} from "./followUpDesks.js";
import { FOLLOW_UP_ON_CALL_ROLES } from "./followUpEscalation.js";
import type { FollowUpCategory, FollowUpSeverity } from "./followUpRules.js";

/**
 * The escalation ladder's alert (OPERATIONS-ORCHESTRATOR-PLAN D-ORC22, D-ORC12, Q-ORC8, Q-ORC12; ORC-C3),
 * spread into `ALERT_CATALOGUE` (alertRouting.ts) beside broker mail's and the briefings' — one catalogue,
 * written in a second file because that one sits near its line budget.
 *
 * ── WHY A ROUTED ALERT, AND WHY TWO RELATIONS ───────────────────────────────────────────────────────
 * D-ORC22: "recipients come from the section × role matrix and the existing notification routes (0598),
 * never a hand-written list". A rung names a ROLE (`{ afterMin, toRole }`, playbookContract.ts), and which
 * role differs per playbook and per rung, so no static default route can say it. The rung's role is
 * therefore a RELATION the sender resolves per event (`escalation_role`: the carrier's active members with
 * that role), and the on-call list of Q-ORC12 is a second one (`on_call`: safety managers and admins, only
 * for a critical case — `severity = 'urgent'`, D-ORC7). Everything else is the one resolver's
 * (`resolveAlertRecipients`): a person who cannot open the desk is never told, whatever their role, and
 * Settings › Notifications can add a person or a channel to it like any alert.
 *
 * ── WHY MANDATORY ────────────────────────────────────────────────────────────────────────────────────
 * Q-ORC8 gave the owner the MINUTES per rung, not the people: who climbs the ladder is derived. And D-ORC12
 * says a critical case skips quiet hours for the office ("urgent bell + SMS to the on-call list"). A
 * mandatory alert's defaults cannot be saved off and its text ignores the quiet window (Q-BM11's mechanism,
 * alertTexts.ts); a STOP reply is still honoured. The text reaches only a number its owner confirmed
 * (`notification_contacts`, 0598). That is NOT what Q-ORC12's ruling says — "phones from the roster" — and
 * it is not routed around: a roster phone was never confirmed by the person or consented to for alerts, so
 * texting it would bypass the confirmation and STOP ledger 0598 exists for. Recorded as Q-ORC20 in the
 * plan's open questions, with the candidates and a recommendation, for the owner to rule.
 *
 * ── THE SAME BELL CATEGORY AS THE WARNING DESK'S ─────────────────────────────────────────────────────
 * `follow_up_urgent` is also what the warning desk's own bell rings for an urgent Samsara warning
 * (`orchestration/warningDeskBell.ts`, WD6), to everyone who holds the desk that lists the line, unrouted. The plan names this
 * category for the ladder (D-ORC22). The description says both, so the Settings card does not claim to
 * steer the warning desk's bell.
 *
 * ── WHOSE ALERT: THE DESK THAT LISTS THE CASE (D-ORC41, 2026-12-03 fix) ──────────────────────────────
 * Until this fix the alert declared ONE audience, `maintenance` and `maintenance.follow-ups`, written when
 * the shop's desk listed every category. ORC-C4 (#2936) gave each section its own desk, and the audience was
 * not moved with them: a safety manager holds `maintenance: none` (SECTION_ACCESS), so the resolver dropped
 * the on-call list down to its admins, and a rung naming a safety manager or a dispatcher reached nobody
 * (orchestrator-log 2026-12-03-ORC-C4.md, finding 1). The audience is now the case's, per event
 * (`AlertDefinition.scopes`, alertRouting.ts): the desk of the section that owns its category
 * (`FOLLOW_UP_CATEGORY_SECTION`, followUpDesks.ts) and, for an urgent case, the on-call desk to the on-call
 * roles — exactly who `canSeeCase` lets open it. Both are read from the desk map; no desk is named here.
 * Option (b) of that finding, one alert per desk, was not taken: three keys would need a migration widening
 * the notification category CHECK and would split a carrier's saved routes (0598) three ways.
 *
 * Literal routes, not alertRouting.ts's `on()`: that file imports this one.
 */
/** One desk as an alert's audience: its section and its screen, from the desk map. */
const deskScope = (desk: FollowUpDeskSection): AlertScope => ({ section: desk, surface: FOLLOW_UP_DESK_SURFACES[desk] });

/**
 * Who may be told about one case: whoever holds the desk that lists it, and for an URGENT case also the
 * on-call roles who hold the on-call desk, where it is listed to them (D-ORC41, Q-ORC12). The same two
 * answers `canSeeCase` gives the drawer, so nobody is told about a case they would then be refused.
 */
export function followUpCaseScopes(c: { category: FollowUpCategory; severity: FollowUpSeverity }): AlertScope[] {
  const own = deskScope(categorySection(c.category));
  return c.severity === "urgent" ? [own, { ...deskScope(FOLLOW_UP_ON_CALL_DESK), roles: FOLLOW_UP_ON_CALL_ROLES }] : [own];
}

/** The alert as a whole — the Settings page's roles and people: the holders of any desk. */
const ALL_DESK_SCOPES: readonly AlertScope[] = FOLLOW_UP_DESK_SECTIONS.map(deskScope);

/** The email's and text's last line, naming every desk by the catalogue's own words (`followUpDeskWords`). */
const deskLabels = FOLLOW_UP_DESK_SECTIONS.map(followUpDeskWords);
const DESK_ACTION = `Open ${deskLabels.slice(0, -1).join(", ")} or ${deskLabels[deskLabels.length - 1]} in Silvicom 360, whichever lists the case.`;

const bell = (key: "escalation_role" | "on_call") => ({ recipientKind: "relation", recipientKey: key, channel: "bell", enabled: true }) as const;

export const FOLLOW_UP_ALERTS = [
  {
    key: "follow_up_urgent",
    label: "Urgent follow-ups",
    description:
      "A follow-up an automatic check opened is still unresolved and climbs a rung of its escalation ladder: the role that rung names is told, and for a critical one the safety managers and admins on call, by text too, day or night. An urgent Samsara warning rings everyone on the desk on its own.",
    action: DESK_ACTION,
    // Per event: the case's desk (`followUpCaseScopes`). The link opens the first desk the reader holds,
    // with the case's drawer (notificationRoute.ts); the drawer opens any case the reader may see (D-ORC41).
    section: null,
    scopes: ALL_DESK_SCOPES,
    plural: "follow-ups",
    relations: ["escalation_role", "on_call"],
    defaults: [bell("escalation_role"), bell("on_call"), { recipientKind: "relation", recipientKey: "on_call", channel: "sms", enabled: true }],
    mandatory: true,
  },
] as const;
