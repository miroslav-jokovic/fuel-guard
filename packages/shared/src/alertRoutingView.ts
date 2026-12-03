import { z } from "zod";
import { alertTextQuietSchema } from "./alertTexts.js";
import { onCallTextGapSchema } from "./onCallNumbers.js";
import {
  ALERT_CHANNELS,
  ALERT_RELATIONS,
  alertDefinition,
  isAlertKey,
  resolveAlertRecipients,
  alertRouteSchema,
  type AlertChannel,
  type AlertKey,
  type AlertMember,
  type AlertRelation,
  type AlertRoute,
} from "./alertRouting.js";

/**
 * Alert routing's Settings page and "My alerts" (HOME-TIME-PLAN HT5, NOTIFICATION-ROUTING-PLAN NR4): the
 * request and response shapes, and the pure checks the page and the API both ask. Split from alertRouting.ts
 * (2026-12-03) when the follow-up alert's doors (OPERATIONS-ORCHESTRATOR-PLAN D-ORC41, `AlertDoor`) took that
 * file past its line budget; the catalogue and the ONE resolver stay there, and every
 * answer below is still asked of them.
 */

/** `PUT /api/alert-routing/:alert` — the alert's whole set of switches, replacing what was saved. */
export const alertRoutesSaveSchema = z.object({ routes: z.array(alertRouteSchema).max(300) });
export type AlertRoutesSave = z.infer<typeof alertRoutesSaveSchema>;

/** One switch's identity: a set of routes holds each (recipient, channel) once. */
export const alertRouteId = (r: Pick<AlertRoute, "recipientKind" | "recipientKey" | "channel">): string => `${r.recipientKind}:${r.recipientKey}:${r.channel}`;

/**
 * Why a set of routes cannot be saved for an alert, in words for the page, or null when it can.
 *
 * `memberIds` are the carrier's active members who can view the alert's section — the only people a
 * `user` row may name (anybody else would never be reached, and the page would say they are).
 * `roleKeys` are the roles that can (`alertRolesFor`). Both are the CARRIER's answer, so the caller
 * passes them: the API from its override tables, the page from what the API listed.
 * The last rule is the plan's: an alert addressed to nobody is a failure, so a set with every switch
 * off is refused rather than saved and then quietly sent to everyone who manages the section.
 */
export function alertRoutesProblem(key: AlertKey, routes: readonly AlertRoute[], memberIds: ReadonlySet<string>, roleKeys: ReadonlySet<string>): string | null {
  const def = alertDefinition(key);
  const viewers = roleKeys;
  const seen = new Set<string>();
  for (const r of routes) {
    const id = alertRouteId(r);
    if (seen.has(id)) return "The same recipient and channel is listed twice.";
    seen.add(id);
    if (r.recipientKind === "role" && !viewers.has(r.recipientKey)) return "That role cannot open the page this alert is about, so it cannot receive it.";
    if (r.recipientKind === "relation" && !(def.relations as readonly string[]).includes(r.recipientKey)) return "This alert does not have that recipient.";
    if (r.recipientKind === "user" && !memberIds.has(r.recipientKey)) return "One of the people listed is not an active member who can open the page this alert is about.";
  }
  if (!routes.some((r) => r.enabled)) return "An alert cannot be sent to nobody. Leave at least one recipient switched on.";
  if (def.mandatory && def.defaults.some((d) => routes.some((r) => alertRouteId(r) === alertRouteId(d) && !r.enabled))) return "This alert's own recipients cannot be switched off.";
  return null;
}

const alertKeySchema = z.string().refine(isAlertKey);

/** `GET /api/alert-routing` — every alert the carrier can route, the switches in force, and who can be added. */
export const alertRoutingViewSchema = z.object({
  alerts: z.array(
    z.object({
      key: alertKeySchema,
      label: z.string(),
      description: z.string(),
      /** The relations this alert has, with their words. */
      relations: z.array(z.object({ key: z.enum(ALERT_RELATIONS), label: z.string() })),
      /** The roles that can view the alert's section — the only ones that can receive it. */
      roles: z.array(z.object({ key: z.string(), label: z.string() })),
      /** The switches in force: the carrier's saved set, or the defaults. */
      routes: z.array(alertRouteSchema),
      /** True when the carrier has saved nothing for this alert, so `routes` are the defaults. */
      usesDefaults: z.boolean(),
      /**
       * The members who can receive THIS alert — the only people its editor may offer. Alerts differ
       * (home time is the Dispatch section's; the lumper reminders are a screen accounting holds without
       * Dispatch), so one list for the page would offer a person a save then refuses.
       */
      memberIds: z.array(z.string()),
      /**
       * Q-ORC21: for an alert with an `on_call` relation, every on-call person without a confirmed,
       * unstopped number (`onCallTextGaps`) — named until each confirms. Empty for every other alert.
       */
      onCallWithoutNumber: z.array(onCallTextGapSchema).default([]),
    }),
  ),
  /** Active members, with their role, so the page can add a person and say who a role reaches. */
  members: z.array(
    z.object({
      userId: z.string(),
      name: z.string(),
      role: z.string(),
      /** Has a mobile number they confirmed and have not stopped: a Text switch reaches them. */
      textReady: z.boolean(),
    }),
  ),
  /** Texting: whether this server can send one at all, and the hours a text is held (D-HT18). */
  texts: z.object({ available: z.boolean(), quiet: alertTextQuietSchema }),
});
export type AlertRoutingView = z.infer<typeof alertRoutingViewSchema>;

/**
 * `GET /api/me/alerts` — what the caller receives (D-HT17's read-only half). `always` is by their role
 * or their own row; each relation is what they get when the event is theirs.
 */
export const myAlertsSchema = z.object({
  alerts: z.array(
    z.object({
      key: alertKeySchema,
      label: z.string(),
      description: z.string(),
      always: z.array(z.enum(ALERT_CHANNELS)),
      whenMine: z.array(z.object({ relation: z.enum(ALERT_RELATIONS), label: z.string(), channels: z.array(z.enum(ALERT_CHANNELS)) })),
    }),
  ),
});
export type MyAlerts = z.infer<typeof myAlertsSchema>;

/**
 * What one member receives of one alert, from the ONE resolver — so "My alerts" cannot say something
 * the sender would not do. A relation is listed only when it adds a channel `always` does not have.
 */
export function alertsForMember(key: AlertKey, saved: readonly AlertRoute[], member: AlertMember): { always: AlertChannel[]; whenMine: { relation: AlertRelation; channels: AlertChannel[] }[] } {
  const order = (set: Set<AlertChannel> | undefined) => ALERT_CHANNELS.filter((c) => set?.has(c));
  const always = order(resolveAlertRecipients(key, saved, [member], {}).get(member.userId));
  const whenMine = alertDefinition(key).relations.flatMap((relation) => {
    const channels = order(resolveAlertRecipients(key, saved, [member], { [relation]: member.userId }).get(member.userId)).filter((c) => !always.includes(c));
    return channels.length > 0 ? [{ relation, channels }] : [];
  });
  return { always, whenMine };
}

/**
 * A saved set, less what can no longer receive the alert: a role the carrier has since taken the
 * section from, a person who left or lost it. The page shows this and its next save writes it, so a
 * permission change never leaves a set the page then refuses to save. The DEFAULTS pass through here
 * too — a default naming a role this carrier removed from the section is not shown as a switch.
 */
export function receivableRoutes(routes: readonly AlertRoute[], memberIds: ReadonlySet<string>, roleKeys: ReadonlySet<string>): AlertRoute[] {
  return routes.filter((r) => (r.recipientKind === "role" ? roleKeys.has(r.recipientKey) : r.recipientKind === "user" ? memberIds.has(r.recipientKey) : true));
}
