import type { SupabaseClient } from "@supabase/supabase-js";
import { BRIEFING_KINDS, type BriefingKind, type BriefingSending } from "@silvicom/shared";

/**
 * Whether each operations briefing is sent at all (`briefing_settings`, 0727; owner ruling 2026-12-06:
 * "stop sending these emails by default"). No row = OFF. Who receives a briefing that is on is its alert
 * route alone (briefingAlerts.ts) — this file never names a person.
 *
 * Every read here is org-scoped: one carrier's switch, or (for the scheduler) the rows that are on.
 */

/** Is this carrier's briefing of this kind switched on? */
export async function readBriefingSendingOn(admin: SupabaseClient, orgId: string, kind: BriefingKind): Promise<boolean> {
  const { data, error } = await admin.from("briefing_settings").select("sending_on").eq("org_id", orgId).eq("kind", kind).maybeSingle();
  if (error) throw new Error(`briefing_settings: ${error.message}`);
  return (data as { sending_on: boolean } | null)?.sending_on === true;
}

/** Both switches for the Settings card, with who moved each last. */
export async function readBriefingSending(admin: SupabaseClient, orgId: string): Promise<BriefingSending> {
  const { data, error } = await admin.from("briefing_settings").select("kind, sending_on, updated_by, updated_at").eq("org_id", orgId);
  if (error) throw new Error(`briefing_settings: ${error.message}`);
  const rows = (data ?? []) as { kind: string; sending_on: boolean; updated_by: string | null; updated_at: string }[];
  const authors = [...new Set(rows.map((r) => r.updated_by).filter((id): id is string => !!id))];
  const names = new Map<string, string | null>();
  if (authors.length > 0) {
    // `user_profiles` is keyed by person; the ids come from this carrier's own rows.
    const { data: people, error: peopleError } = await admin.from("user_profiles").select("user_id, full_name").in("user_id", authors);
    if (peopleError) throw new Error(`user_profiles: ${peopleError.message}`);
    for (const p of (people ?? []) as { user_id: string; full_name: string | null }[]) names.set(p.user_id, p.full_name);
  }
  const one = (kind: BriefingKind) => {
    const row = rows.find((r) => r.kind === kind);
    return { on: row?.sending_on === true, updatedAt: row?.updated_at ?? null, updatedByName: row?.updated_by ? (names.get(row.updated_by) ?? null) : null };
  };
  return Object.fromEntries(BRIEFING_KINDS.map((k) => [k, one(k)])) as BriefingSending;
}

/** Switch one briefing on or off. The full row every time: `lint:upserts`' rule holds. */
export async function saveBriefingSendingOn(admin: SupabaseClient, orgId: string, actorId: string, kind: BriefingKind, on: boolean, now: Date): Promise<void> {
  const { error } = await admin
    .from("briefing_settings")
    .upsert({ org_id: orgId, kind, sending_on: on, updated_by: actorId, updated_at: now.toISOString() }, { onConflict: "org_id,kind" });
  if (error) throw new Error(`briefing_settings: ${error.message}`);
}
