/**
 * RES-8 `source_own`, the read half (DISPATCH-WORKERS-PLAN §5.2, D-DSW66): our own open loads with no truck, read
 * through the loads module's own list (`listUncoveredLoads`, E49) and answered by the shared pure half
 * (`sourceOwn`), which turns each load into a posting of the one contract every source shares (D-DSW112).
 *
 * It lives in orchestration, not in `modules/loads`, by the coordinator's D-DSW86 ruling of 2026-12-11: the
 * research units read six modules between them, and a chain across modules belongs here. Being in `playbooks/`
 * is not being listed in `opsPlaybooks` (D-DSW96).
 *
 * A failed read is the unit's one unknown ("the source failed", §5.2): it is caught here and answered, so the
 * flow records the reason and the other sources carry on, rather than the whole flow throwing.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { sourceOwn, type OwnOpenLoadsRead, type SourceOwnAnswer, type UnitAnswer } from "@silvicom/shared";
import { listUncoveredLoads } from "../../../../modules/loads/index.js";

export async function readSourceOwn(admin: SupabaseClient, orgId: string, now: Date): Promise<UnitAnswer<SourceOwnAnswer>> {
  let read: OwnOpenLoadsRead;
  try {
    const { loads, truncated } = await listUncoveredLoads(admin, orgId);
    read = { ok: true, loads, truncated };
  } catch (e) {
    read = { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
  return sourceOwn(read, now.toISOString());
}
