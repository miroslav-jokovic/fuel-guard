import { followUpAlertDoors } from "./followUpDesks.js";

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
 * texting it would bypass the confirmation and STOP ledger 0598 exists for. Recorded as Q-ORC21 in the
 * plan's open questions, with the candidates and a recommendation, for the owner to rule.
 *
 * ── THE SAME BELL CATEGORY AS THE WARNING DESK'S ─────────────────────────────────────────────────────
 * `follow_up_urgent` is also what the warning desk's own bell rings for an urgent Samsara warning
 * (`orchestration/warningDeskBell.ts`, WD6), to everyone who holds the desk, unrouted. The plan names this
 * category for the ladder (D-ORC22). The description says both, so the Settings card does not claim to
 * steer the warning desk's bell.
 *
 * ── THE TRUCK'S OWN DISPATCHER FIRST (D-ORC117, coordinator ruling 2026-12-05) ──────────────────────
 * A third relation, `truck_dispatcher` (the catalogue's own, home time's): the case's own person, named by the
 * playbook (idling: `idlingEscalationTarget`), told alone on the owner rung (`ownerFirst`, followUpEscalation.ts).
 * The role hears only if that person does not act within the rung's minutes. By bell, like the role.
 *
 * Literal routes, not alertRouting.ts's `on()`: that file imports this one.
 */
const bell = (key: "escalation_role" | "on_call" | "truck_dispatcher") => ({ recipientKind: "relation", recipientKey: key, channel: "bell", enabled: true }) as const;

export const FOLLOW_UP_ALERTS = [
  {
    key: "follow_up_urgent",
    label: "Urgent follow-ups",
    description:
      "A follow-up an automatic check opened is still unresolved and climbs a rung of its escalation ladder: the truck's own dispatcher first where there is one, then the role that rung names, and for a critical one the safety managers and admins on call, by text too, day or night. An urgent Samsara warning rings everyone on the desk on its own.",
    action: "Open the case's Follow-ups desk in Silvicom 360.",
    // Each EVENT names its case's own desk — and for an urgent case the on-call desk — as its audience
    // (`followUpAlertAudience`, ORC-K6b), and its link opens that desk (`followUpEntityType`, notificationRoute.ts).
    // The alert as a whole is every desk (`doors`): until 2026-12-03 it was Maintenance's, so the Settings card
    // and "My alerts" left out the safety managers and dispatchers its events reach.
    section: null,
    doors: followUpAlertDoors(),
    plural: "follow-ups",
    relations: ["truck_dispatcher", "escalation_role", "on_call"],
    defaults: [bell("truck_dispatcher"), bell("escalation_role"), bell("on_call"), { recipientKind: "relation", recipientKey: "on_call", channel: "sms", enabled: true }],
    mandatory: true,
  },
] as const;

