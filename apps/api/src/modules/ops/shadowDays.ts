// D-ORC59 (2)'s count: how many carrier days a worker has stood in Shadow on production (OPERATIONS-ORCHESTRATOR-PLAN
// v2 ORC-I2; asked for by lane R for the weekly briefing's line, and added to lane K's module beside `weekReads.ts`
// because only this module names an `ops_*` table). Read from the engine's own records, never from a calendar:
//
// ── WHAT COUNTS AS A SHADOW DAY ────────────────────────────────────────────────────────────────────────────────────
// A carrier day (the org's zone) counts when ALL four hold:
//  · it began at or after `since`, the instant the release D-ORC111 names went live on production — the caller's,
//    declared once beside the worker (orchestration/opsRegistry.ts `OPS_SHADOW_COUNTS_FROM`). A turn alone is not
//    proof: v2026.12.04.1 carried W1's turn WITHOUT its recorder (#3036) and A2's checks (#3043), and wrote 21 turns
//    on 12-04 that D-ORC111 does not count. So the release's own day, begun under the old one, never counts;
//  · the worker took at least one model turn that day (a `turn` step), so a day the host was down or the worker
//    never woke does not count;
//  · the playbook's switch stood at Shadow (`watch`) when the day began, under the org cap (`orgPlaybookMode`),
//    read from `ops_promotions` — every mode change is written there in the same transaction (0701). No row before
//    the day is the default, Watch (D-ORC11);
//  · nobody changed the playbook's switch or the org cap during the day. A day switched On at noon, or Off for an
//    hour, is not a day of Shadow; the count is conservative on purpose, because it gates the switch (D-ORC111:
//    "the date moves, it is not waived").
// The days are returned, not only counted, so the line can say which ones they were.
//
// Every read names its org and is paged to the end; a failed read throws (a count read as zero would say "no Shadow
// yet", which is a figure — D-ORC25).
import type { SupabaseClient } from "@supabase/supabase-js";
import { dayRangeInstants, fetchAllPaged, orgPlaybookMode, shiftDay, todayInZone, type CalendarDay, type OpsMode } from "@silvicom/shared";

const fail = (what: string, e: Error): never => {
  throw new Error(`ops shadow days: ${what} failed: ${e.message}`);
};

type Promotion = { playbook_key: string; to_mode: OpsMode; created_at: string };

/** The carrier days in [from, to] (inclusive) on which `playbookKey`'s worker stood in Shadow all day, oldest first. */
export async function readShadowDays(admin: SupabaseClient, orgId: string, playbookKey: string, from: CalendarDay, to: CalendarDay, zone: string, since: string): Promise<CalendarDay[]> {
  const range = dayRangeInstants(from, to, zone);
  const sinceMs = Date.parse(since);
  if (Number.isNaN(sinceMs)) throw new Error(`ops shadow days: "${since}" is not an instant`);
  const [turns, promotions] = await Promise.all([
    fetchAllPaged<{ created_at: string }>((a, b) =>
      admin
        .from("ops_playbook_steps")
        .select("created_at")
        .eq("org_id", orgId)
        .eq("detail->>playbook", playbookKey)
        .eq("kind", "turn")
        .gte("created_at", range.start)
        .lt("created_at", range.endExclusive)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(a, b),
    ).catch((e: Error) => fail("turns", e)),
    // Every change before the window's end: the mode at a day's start is the last change before it.
    fetchAllPaged<Promotion>((a, b) =>
      admin
        .from("ops_promotions")
        .select("playbook_key, to_mode, created_at")
        .eq("org_id", orgId)
        .in("playbook_key", [playbookKey, "*"])
        .lt("created_at", range.endExclusive)
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(a, b),
    ).catch((e: Error) => fail("switch changes", e)),
  ]);

  const turnDays = new Set(turns.map((t) => todayInZone(new Date(t.created_at), zone)));
  // Instants compared as numbers: PostgREST writes `+00:00` where `dayRangeInstants` writes `Z`.
  const changes = promotions.map((p) => ({ key: p.playbook_key, to: p.to_mode, at: Date.parse(p.created_at) }));
  const modeAt = (key: string, instant: number): OpsMode | null => changes.filter((p) => p.key === key && p.at < instant).at(-1)?.to ?? null;

  const out: CalendarDay[] = [];
  for (let day = from; day <= to; day = shiftDay(day, 1)) {
    if (!turnDays.has(day)) continue;
    const bounds = dayRangeInstants(day, day, zone);
    const start = Date.parse(bounds.start);
    const end = Date.parse(bounds.endExclusive);
    if (start < sinceMs) continue;
    if (orgPlaybookMode(modeAt(playbookKey, start), modeAt("*", start)) !== "watch") continue;
    if (changes.some((p) => p.at >= start && p.at < end)) continue;
    out.push(day);
  }
  return out;
}
