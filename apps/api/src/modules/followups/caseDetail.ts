/**
 * The case half of one follow-up's drawer (OPERATIONS-ORCHESTRATOR-PLAN ORC-C3): the messages about it, read
 * from the communication ledger through messaging's index (`readCaseCommunications`, D-ARC3) and put into
 * the desk's words, and the run working it, through ops' index (`readRunsForCases`, `readRunTimeline`,
 * ORC-K4a). The colour, its reason and the source ride on the line itself (`caseOf`, lines.ts).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { opsRunTimelineSchema, policyActorName, type CaseColourRun, type FollowUpCommunication, type FollowUpLine, type OpsRunTimeline } from "@silvicom/shared";
import { readCaseCommunications, type CaseCommunication } from "../messaging/index.js";
import { readRunsForCases, readRunTimeline } from "../ops/index.js";
import type { FollowUpRow } from "./lines.js";

const NO_RUNS: ReadonlyMap<string, CaseColourRun> = new Map();

/**
 * The run behind each listed case, for its colour (D-ORC9). A rule line has no run, so a desk of rule lines
 * asks ops nothing; a run id this org does not own is absent from the map and its case is coloured alone.
 */
export async function readCaseRuns(admin: SupabaseClient, orgId: string, rows: readonly Pick<FollowUpRow, "run_id">[]): Promise<ReadonlyMap<string, CaseColourRun>> {
  const ids = [...new Set(rows.flatMap((r) => (r.run_id ? [r.run_id] : [])))];
  return ids.length > 0 ? readRunsForCases(admin, orgId, ids) : NO_RUNS;
}

/**
 * One case's run history for the drawer, parsed with the one wire contract (`opsRunTimelineSchema`, D-ARC2)
 * so the desk and the Operations page show the same subset of a step's `detail`, never what a later writer
 * happened to put in the row. Null for a rule line and for a run this org does not own.
 */
export async function readCaseTimeline(admin: SupabaseClient, orgId: string, row: Pick<FollowUpRow, "run_id">): Promise<OpsRunTimeline | null> {
  if (!row.run_id) return null;
  const timeline = await readRunTimeline(admin, orgId, row.run_id);
  return timeline ? opsRunTimelineSchema.parse(timeline) : null;
}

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
