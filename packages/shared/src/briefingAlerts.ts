/**
 * The two operations briefings (OPERATIONS-ORCHESTRATOR-PLAN D-ORC25, ORC-R1), spread into `ALERT_CATALOGUE`
 * (alertRouting.ts) beside broker mail's — one catalogue, written in a second file only because that one
 * sits at its line budget.
 *
 * ── WHY A BRIEFING IS AN ALERT ROUTE AND NOT A RECIPIENT LIST ───────────────────────────────────────
 * Q-ORC11 (ruled 2026-12-02): the daily briefing goes to admins and fleet managers, the weekly one to the
 * owner and Miki. The first is a role default and is written here once, as every alert's default is. The
 * second names two PEOPLE, and no column anywhere says who "the owner" is — `org_member_directory()` carries
 * role, name and email, nothing more. Writing two addresses into code or an environment variable would be
 * the hand-written list CLAUDE.md's "no workarounds" names; Settings › Notifications already lets an admin
 * name people on an alert (a `user` route beats a role's, D-NR2). So the weekly default is the admins, and
 * the owner's ruling is carried out by switching the owner and Miki on there and the Admin role off — a
 * setting, audited by that page, not a deploy.
 *
 * Readers are the alert routing ALONE (no `surface`), since ORC-W0 (2026-12-04). Until then only people who could
 * open the Briefings page (`ops.briefings`) received them; D-ORC57 took that page out of the product (owner
 * 2026-12-03: results show on the desk, the bell and this email, never on a page), so a page grant can no longer
 * decide who reads the email the owner kept. The shipped defaults are unchanged — admins and fleet managers
 * daily, admins weekly — and a carrier that routes it to another role now reaches them. Email only by default:
 * the briefing IS the email; a carrier may add the bell (its link opens the old page for an admin, else stays).
 * Literal routes, not alertRouting.ts's `on()`: that file imports this one.
 */
const E = (role: "admin" | "fleet_manager") => ({ recipientKind: "role", recipientKey: role, channel: "email", enabled: true }) as const;

export const BRIEFING_ALERTS = [
  {
    key: "ops_briefing_daily",
    label: "Daily operations briefing",
    description: "Every morning at 7:00: yesterday's idling, fuel problems, open follow-ups and data feeds, with a short summary.",
    action: "Read it in the email; each one is kept in your mailbox.",
    section: null,
    relations: [],
    defaults: [E("admin"), E("fleet_manager")],
  },
  {
    key: "ops_briefing_weekly",
    label: "Weekly operations briefing",
    description: "Mondays at 7:00: last week's figures against the week before. The owner's report — choose the people here.",
    action: "Read it in the email; each one is kept in your mailbox.",
    section: null,
    relations: [],
    defaults: [E("admin")],
  },
] as const;
