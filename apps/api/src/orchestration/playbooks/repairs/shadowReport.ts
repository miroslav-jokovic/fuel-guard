// RW-R5 / Q12 (board orders-v 17–18): the road worker's Shadow comparison, in the idling report's shape, for the
// briefing (`opsShadowComparisons`). Idling compares the worker with the RULE it replaces; the road worker replaces no
// rule but a PERSON's handling of the case, so its other side is what a person did with the same case.
//
// ── PER CASE ─────────────────────────────────────────────────────────────────────────────────────────────────
// The worker's side: its newest run's `decide` on the case in the window, counted through `repairsShadowChoice`
// (D-RW82: a hand-off whose send step was `would_act` counts as the would-be `shop_now` it completes; reporting only).
// The person's side: `personOutcomeOf` over the case's acts by a PERSON (`actor_id` set; a policy's acts are the
// worker's own and never count). Mapped to the briefing's three:
//  · agreed      both chose the same outcome, or neither chose one;
//  · workerOnly  the worker chose an outcome the person did not (a different one, or none yet);
//  · ruleOnly    the person chose an outcome while the worker handed the case to a person (the "old rule" here IS
//                the person).
// D-RW13's one-sided bar — a `can_wait` on a case the person sent to a shop or a tow — is the comparison's
// `dangerousMisses` (Q14), shown beside the three like `wrongFacts`, bar zero, never folded into another figure.
//
// Reads only, every one filtered on the org (the service role bypasses RLS); `.in()` lists in slices of 100 (the
// 2026-12-03 outage was an unchunked `.in()`). A failed read throws: the briefing then names the comparison (D-ORC25).
import type { SupabaseClient } from "@supabase/supabase-js";
import { REPAIRS_PLAYBOOK_KEY, REPAIRS_SEND_DRIVER_STEP, repairsShadowChoice, type OpsDecide, type RepairsChoice, type RepairsOutcome, type ShadowComparison } from "@silvicom/shared";

type PersonEvent = { kind: string; payload: Record<string, unknown> | null };

/**
 * What a person did with a case, as one of the four outcomes, or null when no person has decided (still open with no
 * person's act, or closed by a policy). PROPOSED mapping (lane R status, Q12 follow-up), first match wins:
 *   a person closed it `towed_in`                                 → tow
 *   a person chose a shop, sent the driver or linked a FleetPal WO → shop_now
 *   a person approved the FleetPal issue ("can wait")             → can_wait
 *   a person closed it repaired (in the shop or on the road)      → shop_now (it was repaired now, not on a later visit)
 *   a person closed it `not_needed` or `duplicate`                → not_a_repair
 */
export function personOutcomeOf(events: readonly PersonEvent[]): RepairsOutcome | null {
  const closedAs = (reasons: readonly string[]) => events.some((e) => e.kind === "closed" && reasons.includes(String(e.payload?.reason ?? "")));
  if (closedAs(["towed_in"])) return "tow";
  if (events.some((e) => e.kind === "chosen" || e.kind === "sent_to_driver" || e.kind === "linked_work_order")) return "shop_now";
  if (events.some((e) => e.kind === "issue_approved")) return "can_wait";
  if (closedAs(["repaired_in_shop", "repaired_on_road"])) return "shop_now";
  if (closedAs(["not_needed", "duplicate"])) return "not_a_repair";
  return null;
}

const decided = (c: RepairsChoice): c is RepairsOutcome => c !== "person" && c !== "undecided";

/** The briefing's three figures, plus D-RW13's one-sided count, from each case's two sides. */
export function repairsComparisonCounts(cases: ReadonlyArray<{ worker: RepairsChoice; person: RepairsOutcome | null }>): Required<Pick<ShadowComparison, "agreed" | "workerOnly" | "ruleOnly" | "dangerousMisses">> {
  let agreed = 0;
  let workerOnly = 0;
  let ruleOnly = 0;
  let dangerousMisses = 0;
  for (const { worker, person } of cases) {
    if (worker === "can_wait" && (person === "shop_now" || person === "tow")) dangerousMisses += 1;
    if (decided(worker) ? worker === person : person === null) agreed += 1;
    else if (decided(worker)) workerOnly += 1;
    else ruleOnly += 1;
  }
  return { agreed, workerOnly, ruleOnly, dangerousMisses };
}

async function inChunks<T>(ids: readonly string[], read: (slice: string[]) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await read(ids.slice(i, i + 100));
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

/** The repairs Shadow comparison for [start, endExclusive): one entry per case a run decided on in the window. */
export async function readRepairsShadowComparison(admin: SupabaseClient, orgId: string, start: string, endExclusive: string): Promise<Required<Pick<ShadowComparison, "agreed" | "workerOnly" | "ruleOnly" | "dangerousMisses">>> {
  const runsRead = await admin
    .from("ops_playbook_runs")
    .select("id, subject_id, created_at")
    .eq("org_id", orgId)
    .eq("playbook_key", REPAIRS_PLAYBOOK_KEY)
    .gte("created_at", start)
    .lt("created_at", endExclusive)
    .order("created_at", { ascending: true });
  if (runsRead.error) throw new Error(runsRead.error.message);
  const runs = (runsRead.data ?? []) as Array<{ id: string; subject_id: string; created_at: string }>;
  if (runs.length === 0) return { agreed: 0, workerOnly: 0, ruleOnly: 0, dangerousMisses: 0 };

  // `run_created_at` bounds the partitioned steps table to the window's partitions.
  const steps = await inChunks<{ run_id: string; step_key: string; outcome: string; detail: { decision?: OpsDecide } | null }>(runs.map((r) => r.id), (ids) =>
    admin
      .from("ops_playbook_steps")
      .select("run_id, step_key, outcome, detail")
      .eq("org_id", orgId)
      .in("run_id", ids)
      .in("step_key", ["decide", REPAIRS_SEND_DRIVER_STEP])
      .gte("run_created_at", start)
      .lt("run_created_at", endExclusive),
  );
  // Per case, its newest run that decided — runs come oldest first, so a later one replaces an earlier.
  const workerByCase = new Map<string, RepairsChoice>();
  for (const r of runs) {
    const own = steps.filter((s) => s.run_id === r.id);
    const decision = own.find((s) => s.step_key === "decide")?.detail?.decision;
    if (!decision) continue;
    workerByCase.set(r.subject_id, repairsShadowChoice(decision, own.map((s) => ({ stepKey: s.step_key, outcome: s.outcome }))));
  }
  const caseIds = [...workerByCase.keys()];
  const events = await inChunks<{ breakdown_id: string; kind: string; payload: Record<string, unknown> | null; actor_id: string | null }>(caseIds, (ids) =>
    admin.from("breakdown_events").select("breakdown_id, kind, payload, actor_id").eq("org_id", orgId).in("breakdown_id", ids),
  );
  // A PERSON's acts only: a policy's (`actor_id` null) are the worker's own and never its other side.
  const byPerson = events.filter((e) => e.actor_id !== null);
  return repairsComparisonCounts(caseIds.map((id) => ({ worker: workerByCase.get(id)!, person: personOutcomeOf(byPerson.filter((e) => e.breakdown_id === id)) })));
}
