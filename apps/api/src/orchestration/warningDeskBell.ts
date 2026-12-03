// The warning desk's bell (WARNING-DESK-PLAN WD6, D-WD14). Only an URGENT follow-up rings it — a crash, a
// red STOP lamp, a panic button; everything else waits on the list, because a desk is a list, not an alarm.
//
// WHO hears it is everyone who can open the follow-up's OWN desk today (ORC-K6b: its category's desk,
// `FOLLOW_UP_DESK_SURFACES[categorySection(category)]` — a safety warning on Safety › Follow-ups, no longer
// Maintenance's for every category): `surfaceHolders`, the same resolver the Permissions page's "Who has access"
// tab reads, so the people the bell reaches and the people the page opens for are one list rather than a role
// list written beside the matrix. Each follow-up rings once per person (`follow_up:<id>` dedupe), so a retried
// tick or a queued and in-process run racing cannot ring twice. The web bell opens that desk with the line's
// drawer open (`followUpEntityType`, notificationRoute.ts).
//
// It lives here, not in followups, because it composes three owners — followups' row, org's access tables,
// messaging's one sender — through their indexes; no table is named in this file.
import type { SupabaseClient } from "@supabase/supabase-js";
import { categorySection, FOLLOW_UP_DESK_SURFACES, followUpEntityType, SURFACES, type FollowUpDeskSection, type FollowUpRule } from "@silvicom/shared";
import { readFollowUpsByIds } from "../modules/followups/index.js";
import { surfaceHolders } from "../modules/org/index.js";
import { notify } from "../modules/messaging/index.js";

export interface BellDeps {
  holders: (admin: SupabaseClient, orgId: string, surfaceKey: string) => Promise<string[]>;
  send: typeof notify;
  read: typeof readFollowUpsByIds;
}

const DEFAULT_DEPS: BellDeps = { holders: surfaceHolders, send: notify, read: readFollowUpsByIds };

/** Rings the bell for each follow-up opened urgent this pass. Returns how many notifications were written. */
export async function ringUrgentFollowUps(
  admin: SupabaseClient,
  orgId: string,
  followUpIds: readonly string[],
  rules: readonly FollowUpRule[],
  deps: BellDeps = DEFAULT_DEPS,
): Promise<number> {
  if (followUpIds.length === 0) return 0;
  const rows = await deps.read(admin, orgId, followUpIds);
  const holders = new Map<FollowUpDeskSection, Promise<string[]>>();
  const holdersOf = (desk: FollowUpDeskSection) => {
    if (!holders.has(desk)) holders.set(desk, deps.holders(admin, orgId, FOLLOW_UP_DESK_SURFACES[desk]));
    return holders.get(desk)!;
  };
  const labels = new Map(rules.map((r) => [r.key, r.label]));
  let sent = 0;
  for (const f of rows) {
    const desk = categorySection(f.category);
    const people = await holdersOf(desk);
    const label = labels.get(f.rule_key) ?? "Samsara warning";
    const what = f.subject_name ? `${f.subject_kind === "driver" ? "" : f.subject_kind === "trailer" ? "Trailer " : "Truck "}${f.subject_name}` : null;
    const call = `Call the driver from ${deskName(desk)}.`;
    for (const userId of people) {
      const id = await deps.send(admin, {
        orgId,
        userId,
        category: "follow_up_urgent",
        title: `Urgent: ${label}`,
        body: what ? `${what}. ${call}` : call,
        severity: "critical",
        entityType: followUpEntityType(f.category),
        entityId: f.id,
        dedupeKey: `follow_up:${f.id}`,
      });
      if (id) sent += 1;
    }
  }
  return sent;
}

/** "Safety › Safety follow-ups": the desk's screen as the menu groups and names it, from the screen catalogue. */
function deskName(desk: FollowUpDeskSection): string {
  const s = SURFACES.find((x) => x.key === FOLLOW_UP_DESK_SURFACES[desk])!;
  return `${s.group.charAt(0).toUpperCase()}${s.group.slice(1)} › ${s.label}`;
}
