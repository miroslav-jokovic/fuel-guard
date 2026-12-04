// Who gets an idling problem the worker escalates (OPERATIONS-ORCHESTRATOR-PLAN §5, Q-ORC32 as measured, D-ORC84):
// the truck's own dispatcher when McLeod names one who has a 360 login — through `placardApproverFor`, the one
// reader of truck → load → McLeod dispatcher → `tms_dispatchers.user_id`, never a copy of it — else nobody by name,
// and the card's rung (`toRole: "dispatcher"`) reaches the people the section × role matrix derives (D-ORC22).
//
// Measured 2026-12-04 (I0 log): 103 of 208 open loads (50%) resolve to a person; linking the 9 dispatchers without a
// 360 login takes it to ~75%. New logins link themselves when the email's name is the McLeod login
// (`autoLinkDispatchers`), else the office links them in Settings. No list of people is kept here.
import type { SupabaseClient } from "@supabase/supabase-js";
import { placardApproverFor, readTruckLoadPlans } from "../../../modules/loads/index.js";

export type IdlingEscalationTarget = { kind: "user"; userId: string; via: "own_dispatcher" } | { kind: "role"; via: "no_linked_dispatcher" | "no_load" };

/** The truck's current load first, else its next one: the dispatcher who runs the truck now. */
export async function idlingEscalationTarget(admin: SupabaseClient, orgId: string, vehicleId: string): Promise<IdlingEscalationTarget> {
  const plan = (await readTruckLoadPlans(admin, orgId)).byVehicleId.get(vehicleId);
  const loadId = plan?.current?.loadId ?? plan?.next?.loadId ?? null;
  if (!loadId) return { kind: "role", via: "no_load" };
  const userId = await placardApproverFor(admin, orgId, loadId);
  return userId ? { kind: "user", userId, via: "own_dispatcher" } : { kind: "role", via: "no_linked_dispatcher" };
}
