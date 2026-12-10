import type { MailGatewayCycleCounts, MailGatewayProbeResult } from "@silvicom/shared";
import { DoorNotReady, type Door } from "./door.js";
import { graphUrl } from "./graphCalls.js";
import { GraphThrottled, MailboxOverQuota, MailboxRefused, type GraphGet } from "./graphClient.js";
import { errorClass, type Logger } from "./log.js";
import { readMailbox, type MailboxCounts } from "./mailbox.js";
import { runDrafts } from "./drafts.js";
import type { GraphWrite } from "./graphWrite.js";

/**
 * One minute's run (D-BMR1, §7). All behaviour lives here, with Graph, the database, the clock and
 * the logger passed in, so the tests drive it against fakes and `lambda.ts` only builds the deps.
 *
 * 1. `begin` takes the lease. No cycle (switched off, or another run holds it) ends the run; so does
 *    a database whose door is not there yet (DoorNotReady, D-BMR3).
 * 2. The canary first, when due: if the mailbox that must be refused OPENS, the database switches the
 *    gateway off in the same call, and nothing else is read this minute (D-BMR14).
 * 3. Mailboxes, at most `concurrency` at once. A refused or full mailbox is a state; throttling skips
 *    that mailbox for this minute; nothing one mailbox does stops another.
 * 4. Drafts (P4, 0656): after the reads, so this minute's answers have already closed their emails.
 *    A database without 0656 answers "not ready" and the run simply has no draft work.
 * 5. Unlinked mailboxes due a probe get shape 4 only — no message is read (D-BMR14).
 * 6. `end` always runs, so the lease is released and the heartbeat written, whatever happened above.
 */

export interface CycleDeps {
  door: Door;
  graph: GraphGet;
  /** The two writes (createReply, delete a draft 360 made). Only the draft step uses it. */
  write: GraphWrite;
  log: Logger;
  now: () => Date;
  commit: string;
  canaryMailbox: string;
  /**
   * D-BMR16 WORKAROUND: true when the gateway signs in with the EFS registration's secret (lambda.ts). Then a
   * cycle runs only while the database hands out a future `secret_sign_in_until` (0741) — which the database
   * allows only while the owner's approved list is in force — so neither side alone can keep the secret live.
   */
  secretSignIn?: boolean;
  /**
   * How long the cycle may START new pages, and fetch new bill files, in ms. A page already started still runs
   * to its end — Graph's page and `mailgw_record_messages`, which the login allows 15 s — except that no bill file
   * is fetched after the deadline (bills.ts: the page then ends unsaved and is read again). So the margin to
   * Lambda's 50 s timeout must hold one page, one file's store, drafts and `end`. 40 s did not: the production go-live (2026-12-09)
   * timed out almost every cycle during the 30-day first read. A killed cycle never calls `end`, so the next
   * minute found the lease held or failed, and roughly every other minute was lost. 25 s leaves 25 s.
   */
  budgetMs?: number;
  concurrency?: number;
}

export type CycleOutcome = "skipped" | "done" | "stopped_by_canary";

const probeResult = (status: number): MailGatewayProbeResult =>
  status === 403 ? "refused" : status >= 200 && status < 300 ? "opened" : status === 404 ? "not_found" : "error";

export async function runCycle(deps: CycleDeps): Promise<CycleOutcome> {
  const started = deps.now().getTime();
  let start;
  try { start = await deps.door.begin(deps.commit); } catch (e) {
    if (e instanceof DoorNotReady) { deps.log({ event: "cycle_skipped", reason: "not_ready" }); return "skipped"; }
    throw e;
  }
  if (!start.cycle_id) {
    deps.log({ event: "cycle_skipped", reason: start.enabled ? "lease_held" : "disabled" });
    return "skipped";
  }
  const cycle = start.cycle_id;
  const counts: MailGatewayCycleCounts = { mailboxes_read: 0, mailboxes_skipped: 0, messages_in: 0, external: 0, candidates: 0, bodies_read: 0, graph_throttled: 0, errors: 0,
    drafts_created: 0, drafts_stood_back: 0, drafts_refused: 0, drafts_removed: 0, drafts_failed: 0,
    bill_messages_read: 0, bill_files_stored: 0, bill_files_skipped: 0, bill_files_timed_out: 0 };
  const per: MailboxCounts = { messages_in: 0, external: 0, candidates: 0, bodies_read: 0, cursor_resets: 0,
    bill_messages_read: 0, bill_files_stored: 0, bill_files_skipped: 0, bill_files_timed_out: 0 };
  const states: { mailbox: string; state: "not_connected" | "over_quota" }[] = [];
  const allowed = new Set(start.mailboxes.map((m) => m.mailbox));
  // What each mailbox is read for (0738, D-RW22): the database's list says, and shape 9 is built only for the
  // second set — a broker_mail mailbox's attachments cannot be asked for (graphCalls.ts).
  const brokerMailboxes = new Set(start.mailboxes.filter((m) => m.purposes.includes("broker_mail")).map((m) => m.mailbox));
  const billMailboxes = new Set(start.mailboxes.filter((m) => m.purposes.includes("repair_bills")).map((m) => m.mailbox));
  const probeSet = new Set([deps.canaryMailbox.toLowerCase(), ...start.probe_unlinked]);
  let outcome: CycleOutcome = "done";
  try {
    // Before any Graph call, so the secret is never even read for a cycle outside the owner's window.
    const until = start.secret_sign_in_until ? Date.parse(start.secret_sign_in_until) : NaN;
    if (deps.secretSignIn && !(until > deps.now().getTime())) {
      deps.log({ event: "cycle_skipped", reason: "secret_window_closed" });
      outcome = "skipped";
      return outcome;
    }
    if (start.canary_due) {
      const result = probeResult(await deps.graph.probe(graphUrl({ shape: "inbox_probe", mailbox: deps.canaryMailbox }, probeSet)));
      deps.log({ event: "canary", result });
      if (!(await deps.door.recordProbe(cycle, "canary", "canary", result))) { outcome = "stopped_by_canary"; return outcome; }
    }

    const deadline = started + (deps.budgetMs ?? 25_000);
    const queue = [...allowed];
    const worker = async () => {
      for (let mb = queue.shift(); mb; mb = queue.shift()) {
        try {
          if (await readMailbox(mb, { door: deps.door, graph: deps.graph, cycle, start, allowed, brokerMailboxes, billMailboxes, now: deps.now, deadline }, per)) counts.mailboxes_read++;
          else counts.mailboxes_skipped++;
        } catch (e) {
          counts.mailboxes_skipped++;
          if (e instanceof MailboxRefused) states.push({ mailbox: mb, state: "not_connected" });
          else if (e instanceof MailboxOverQuota) states.push({ mailbox: mb, state: "over_quota" });
          else if (e instanceof GraphThrottled) counts.graph_throttled++;
          else { counts.errors++; deps.log({ event: "mailbox_error", class: errorClass(e) }); }
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(deps.concurrency ?? 4, Math.max(queue.length, 1)) }, worker));

    // Drafts are broker mail's: their mailbox must be listed for it. `mailgw_claim_drafts` re-checks the purpose
    // itself since 0745; this set is the second check, refusing a draft for any other mailbox before a request
    // exists — the draft is completed as `failed`, nothing is written in Outlook.
    try {
      Object.assign(counts, await runDrafts({ door: deps.door, graph: deps.graph, write: deps.write, log: deps.log, cycle, allowed: brokerMailboxes, now: deps.now, deadline }));
    } catch (e) {
      if (!(e instanceof DoorNotReady)) { counts.errors++; deps.log({ event: "draft_error", class: errorClass(e) }); }
    }

    for (const mb of start.probe_unlinked) {
      try {
        await deps.door.recordProbe(cycle, "unlinked", mb, probeResult(await deps.graph.probe(graphUrl({ shape: "inbox_probe", mailbox: mb }, probeSet))));
      } catch (e) { counts.errors++; deps.log({ event: "mailbox_error", class: errorClass(e) }); }
    }
    return outcome;
  } catch (e) {
    counts.errors++;
    deps.log({ event: "cycle_error", class: errorClass(e) });
    throw e;
  } finally {
    Object.assign(counts, { messages_in: per.messages_in, external: per.external, candidates: per.candidates, bodies_read: per.bodies_read,
      bill_messages_read: per.bill_messages_read, bill_files_stored: per.bill_files_stored, bill_files_skipped: per.bill_files_skipped, bill_files_timed_out: per.bill_files_timed_out });
    await deps.door.end(cycle, counts, states);
    deps.log({ event: "cycle_end", counts, ms: deps.now().getTime() - started });
  }
}
