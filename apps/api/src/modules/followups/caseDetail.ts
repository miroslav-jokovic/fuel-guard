/**
 * The case half of one follow-up's drawer (OPERATIONS-ORCHESTRATOR-PLAN ORC-C3): the messages about it, read
 * from the communication ledger through messaging's index (`readCaseCommunications`, D-ARC3) and put into
 * the desk's words. The colour, its reason and the source ride on the line itself (`caseOf`, lines.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { policyActorName, type FollowUpCommunication, type FollowUpLine } from "@silvicom/shared";
import { readCaseCommunications, type CaseCommunication } from "../messaging/index.js";
import type { FollowUpRow } from "./lines.js";

/** Who wrote a message, as the desk names a person on its action record (routes/index.ts `toActionRow`). */
export function authorOf(c: Pick<CaseCommunication, "authorKind" | "authorRef" | "direction" | "counterpartAddress">, line: Pick<FollowUpLine, "driver">, names: ReadonlyMap<string, string>): string {
  if (c.direction === "inbound" || c.authorKind === "counterpart") return line.driver?.name ?? c.counterpartAddress ?? "The driver";
  if (c.authorKind === "policy" && c.authorRef) return policyActorName(c.authorRef);
  if (c.authorKind === "user") return (c.authorRef && names.get(c.authorRef)) ?? "A former member";
  return "Silvicom 360";
}

/** The case's messages for the drawer: tagged with it, or to its roster driver and units since it began. */
export async function readCaseMessages(
  admin: SupabaseClient,
  orgId: string,
  row: Pick<FollowUpRow, "id" | "first_at">,
  line: Pick<FollowUpLine, "driver" | "truck" | "trailer">,
  names: ReadonlyMap<string, string>,
): Promise<FollowUpCommunication[]> {
  const comms = await readCaseCommunications(admin, orgId, {
    caseId: row.id,
    driverIds: line.driver?.id ? [line.driver.id] : [],
    vehicleIds: [line.truck?.id, line.trailer?.id].filter((v): v is string => !!v),
    since: row.first_at,
  });
  return comms.map((c) => ({
    id: c.id,
    channel: c.channel,
    direction: c.direction,
    address: c.counterpartAddress,
    tagged: c.tagged,
    subject: c.subject,
    excerpt: c.excerpt,
    author: authorOf(c, line, names),
    at: c.occurredAt,
    status: c.status,
    statusAt: c.statusAt,
  }));
}
