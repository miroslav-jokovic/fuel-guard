import { z } from "zod";
import { recordId } from "./recordId.js";

/**
 * The broker-mail gateway's wire with the database (docs/plans/dispatch-loads/BROKER-MAIL-READER-PLAN.md).
 *
 * The gateway (apps/mail-gateway, on Lambda) reaches Postgres only as the login `mail_gateway`, which
 * may EXECUTE the `mailgw_*` functions and touch no table (D-BMR3). Every argument it sends and every
 * row it gets back is a shape below, so the gateway, the functions' matrix and (from P2) the API read
 * the same words. The functions are the authority: each refuses what these schemas would refuse, so
 * a gateway that skipped a parse still cannot write a wrong row. The schemas exist so that it fails
 * in the gateway first, where the cycle can say which mailbox and which field.
 *
 * ── WHAT IS NEVER HERE ─────────────────────────────────────────────────────────────────────────
 * No body, no preview, no attachment, no quoted text: an envelope is the eight fields D-BMR6
 * selects, and the subject is cut to 255 characters. Unmatched reference tokens are counted, never
 * kept (D-BMR7). No org id either: no function takes one, and the org comes from the single
 * `mail_gateway_config` row (D-BMR3, A8). A schema with an `org_id` would be the first half of a
 * gateway that names its company.
 *
 * ⚠ Each vocabulary below is restated in a CHECK in migration 0643. The two are compared by
 * `supabase/tests/mail-gateway-door.test.mjs` ("every vocabulary in brokerMailContract equals its
 * CHECK"), so adding a word here without a migration fails CI.
 */

/** How a message's reference tokens matched loads (D-BMR8). `not_tried`: no token to try. */
export const BROKER_MAIL_MATCH_STATES = ["one", "several", "none", "not_tried"] as const;
export type BrokerMailMatchState = (typeof BROKER_MAIL_MATCH_STATES)[number];

/**
 * Whether the owner's mailbox holds proof of an answer (D-BMR9) — or, since 0656, the owner closed it
 * by hand: `closed_not_for_us` / `closed_by_phone` (the mockup's two buttons). Only the API writes the
 * two closes, and the gateway only ever moves a `waiting` row, so a person's close is never undone.
 */
export const BROKER_MAIL_THREAD_STATES = ["waiting", "answered_by_owner", "answered_by_colleague", "closed_not_for_us", "closed_by_phone"] as const;
export type BrokerMailThreadState = (typeof BROKER_MAIL_THREAD_STATES)[number];
export const BROKER_MAIL_PERSON_CLOSES = ["closed_not_for_us", "closed_by_phone"] as const;
export type BrokerMailPersonClose = (typeof BROKER_MAIL_PERSON_CLOSES)[number];

/**
 * What a broker asks (D-BMR11, 0656): found by the gateway's fixed word rules on the subject and, with
 * body reading on, the body in memory. An enum, never text — the draft is composed from 360's own load
 * facts and these words, so nothing a broker wrote reaches the model. `other`: a broker email whose
 * question the rules cannot name; the draft then gives the load's status and leaves a line for the
 * dispatcher (ruled 2026-11-24).
 */
export const BROKER_MAIL_ASK_KINDS = ["eta", "location", "tracking_link", "appointment", "pod", "delay_reason", "other"] as const;
export type BrokerMailAskKind = (typeof BROKER_MAIL_ASK_KINDS)[number];

/**
 * A reply draft's life (0656). `queued` → the gateway `claimed` it → `in_outlook`, or one of the ends:
 * `answered_first` (answered or closed before Outlook had it), `person_draft_found` (a person already
 * started a reply in that conversation — never step on a human), `not_found` (the email left the
 * mailbox), `refused` (Microsoft refused the write: the mail scope has no write permission yet),
 * `failed`, `expired` (no reader run took it in 30 minutes). From `in_outlook`: `removed` (the owner
 * answered in their own words, so 360's draft was deleted) or `sent_or_gone`.
 */
export const BROKER_MAIL_DRAFT_STATES = [
  "queued", "claimed", "in_outlook", "answered_first", "person_draft_found", "not_found",
  "refused", "failed", "expired", "removed", "sent_or_gone",
] as const;
export type BrokerMailDraftState = (typeof BROKER_MAIL_DRAFT_STATES)[number];
/** The load facts a draft may state (0656 `facts_included`) — what P5 compares a sent reply against. */
export const BROKER_MAIL_DRAFT_FACTS = ["status", "accepted", "truck", "trailer", "location", "eta", "miles_left", "appointment", "next_stop"] as const;
export type BrokerMailDraftFact = (typeof BROKER_MAIL_DRAFT_FACTS)[number];
/** `broker_mail_drafts.draft_text`'s CHECK (0656). */
export const BROKER_MAIL_DRAFT_TEXT_MAX = 4000;
export const BROKER_MAIL_COMPOSE_OUTCOMES = ["drafted", "fact_check_refused", "model_refused", "off_schema", "error"] as const;

/**
 * What Graph said about a mailbox (D-BMR14). `still_connected_after_unlink`: it left the derived
 * list but its inbox still opens — IT has not removed it from the mail group yet.
 */
export const MAIL_GATEWAY_MAILBOX_STATES = ["connected", "not_connected", "over_quota", "still_connected_after_unlink"] as const;
export type MailGatewayMailboxState = (typeof MAIL_GATEWAY_MAILBOX_STATES)[number];

/** The daily probes (D-BMR14). A canary that `opened` switches the gateway off in the same call. */
export const MAIL_GATEWAY_PROBE_KINDS = ["canary", "unlinked"] as const;
export const MAIL_GATEWAY_PROBE_RESULTS = ["refused", "opened", "not_found", "error"] as const;
export type MailGatewayProbeKind = (typeof MAIL_GATEWAY_PROBE_KINDS)[number];
export type MailGatewayProbeResult = (typeof MAIL_GATEWAY_PROBE_RESULTS)[number];

/** The folders D-BMR6 reads. Never Drafts (until P4), Deleted Items or Junk. */
export const MAIL_GATEWAY_FOLDER_ROLES = ["inbox", "inbox_child", "sent"] as const;
export type MailGatewayFolderRole = (typeof MAIL_GATEWAY_FOLDER_ROLES)[number];

/**
 * Why a McLeod dispatcher's mailbox is NOT read — `mailgw_mailbox_roster`'s `reason` (0649, P2), in the
 * order an admin fixes them. null = read. The roster is the one home of D-BMR5's rule: the gateway's
 * derived list is its null rows, so the admin's list and the gateway cannot disagree.
 *  · not_linked   — a McLeod login linked to no 360 user (fixed on Settings › McLeod fleets)
 *  · not_member   — linked to a user who is not a member of this company
 *  · suspended    — the member is suspended
 *  · no_email     — the user has no sign-in email
 *  · other_domain — the sign-in email is outside `mail_gateway_config.mail_domains` (Q-BMR10)
 *  · left_out     — an admin left them out on purpose (Q-BMR11); a choice, never a refusal
 *  · not_approved — D-BMR16 WORKAROUND (0741): the owner's approved list is in force and this address is
 *                   not on it; the drift alarm for a new dispatcher or a wrong McLeod link while Exchange
 *                   does not scope the gateway. Fixed only by the owner (`db-login.sh approve`).
 * Compared with the SQL by `mail-gateway-door.test.mjs` ("every roster reason is a word of …").
 */
export const BROKER_MAIL_ROSTER_REASONS = ["not_linked", "not_member", "suspended", "no_email", "other_domain", "left_out", "not_approved"] as const;
export type BrokerMailRosterReason = (typeof BROKER_MAIL_ROSTER_REASONS)[number];

/**
 * What a mailbox on the mail gateway's ONE list is read for (0738, REPAIR-WORKER-PLAN D-RW22). Dispatchers are
 * derived with `broker_mail`; an admin adds any other mailbox with its purposes and removes any mailbox. A later
 * feature adds a word here, never a second list. Each door function refuses a mailbox without its purpose:
 * `mailgw_record_messages` needs `broker_mail`, `mailgw_record_attachment` needs `repair_bills` (D-RW23).
 * Compared with every CHECK that holds them by `mail-reading-list.test.mjs`.
 */
export const MAIL_GATEWAY_PURPOSES = ["broker_mail", "repair_bills"] as const;
export type MailGatewayPurpose = (typeof MAIL_GATEWAY_PURPOSES)[number];
/** `mail_gateway_list.kind` and `mail_gateway_list_events.action` (0738): the admin's edits and their audit words. */
export const MAIL_GATEWAY_LIST_KINDS = ["added", "removed"] as const;
export const MAIL_GATEWAY_LIST_ACTIONS = ["added", "changed", "removed", "restored"] as const;
export type MailGatewayListAction = (typeof MAIL_GATEWAY_LIST_ACTIONS)[number];

/** `broker_mail_messages.subject`'s CHECK. Longer subjects are cut, not refused: a cut subject still dates the row. */
export const BROKER_MAIL_SUBJECT_MAX = 255;
/** At most this many tokens per `mailgw_match_refs` call and per message — more is noise, not a reference. */
export const BROKER_MAIL_MAX_TOKENS = 50;
/**
 * The longest email text the gateway sends, in characters, after the quoted history is cut
 * (BROKER-MAIL-WORKER-PLAN D-BMW4). A broker's own words are rarely more than a few hundred characters.
 * 20,000 keeps a page of 50 envelopes well under a megabyte, and the database CHECK holds the same number.
 */
export const BROKER_MAIL_BODY_MAX = 20_000;

const address = z.string().trim().toLowerCase().max(320).regex(/^[^@\s]+@[^@\s]+$/, "not an address");
const isoInstant = z.iso.datetime({ offset: true });

/** What `mailgw_begin_cycle` returns: the lease and everything the cycle may know (D-BMR3, D-BMR5). */
export const mailGatewayCycleStartSchema = z.object({
  /** null: another run holds the lease, or the gateway is switched off — the run ends quietly. */
  cycle_id: recordId().nullable(),
  enabled: z.boolean(),
  body_reading: z.boolean(),
  /** Q-BMR10: what "internal" means. Empty = no mailbox is derived at all. */
  mail_domains: z.array(z.string()),
  /**
   * The list (0738, D-RW22): each mailbox with what it is read for. `owner_user_id` is null only for an added
   * mailbox without `broker_mail`. A database before 0738 sends no `purposes`; every mailbox there was a derived
   * dispatcher, which is what the default says.
   */
  mailboxes: z.array(z.object({
    mailbox: address,
    owner_user_id: recordId().nullable(),
    purposes: z.array(z.enum(MAIL_GATEWAY_PURPOSES)).min(1).default(["broker_mail"]),
  })),
  /** Folder delta positions this gateway saved, per mailbox (D-BMR6). */
  cursors: z.array(z.object({ mailbox: address, folder_id: z.string(), folder_role: z.enum(MAIL_GATEWAY_FOLDER_ROLES), delta_link: z.string() })),
  /** Mailboxes due a daily probe: the canary is not here (it comes from Parameter Store), only unlinked ones. */
  probe_unlinked: z.array(address),
  /** Sender domains that matched a load in the last 45 days — half of D-BMR6's "candidate" rule. */
  known_sender_domains: z.array(z.string()),
  /** The canary was last probed over a day ago (D-BMR14). */
  canary_due: z.boolean(),
  /**
   * D-BMR16 (0741): the end of the EFS-secret sign-in, or null when it is not in use. A gateway signing in
   * with a secret refuses a cycle without a future date here (runCycle `secretSignIn`). Optional only so a
   * gateway meets a database from before 0741; for a secret-signed gateway, absent is refused like null.
   */
  secret_sign_in_until: z.string().nullable().optional(),
});
export type MailGatewayCycleStart = z.infer<typeof mailGatewayCycleStartSchema>;

/** One envelope for `mailgw_record_messages` (D-BMR7). `mailbox` must be in the cycle's derived list. */
export const brokerMailEnvelopeSchema = z.object({
  mailbox: address,
  internet_message_id: z.string().min(1).max(998),
  conversation_id: z.string().min(1).max(512).nullable(),
  from_address: address.nullable(),
  received_at: isoInstant,
  subject: z.string().transform((s) => s.slice(0, BROKER_MAIL_SUBJECT_MAX)).nullable(),
  /** The mailbox's own address was in To/Cc — false means it came through a list (Q-BMR4). */
  addressed_directly: z.boolean(),
  was_candidate: z.boolean(),
  body_was_read: z.boolean(),
  /** Tokens to match, normalised by the gateway; the function matches and keeps only the ones that hit. */
  tokens: z.array(z.string().min(1).max(64)).max(BROKER_MAIL_MAX_TOKENS),
  /** What the broker asks (0656): the gateway's word rules, never the words themselves. */
  ask_kinds: z.array(z.enum(BROKER_MAIL_ASK_KINDS)).max(BROKER_MAIL_ASK_KINDS.length),
  /**
   * The email's own text, its quoted history cut (D-BMW4, owner ruling R3 2026-12-09). The database keeps it
   * only when the message is about one of our loads, for 7 days, and drops it otherwise. Absent when body
   * reading is off.
   */
  body_text: z.string().min(1).max(BROKER_MAIL_BODY_MAX).nullable().optional(),
});
export type BrokerMailEnvelope = z.infer<typeof brokerMailEnvelopeSchema>;

/**
 * An answer seen in the owner's own mailbox (D-BMR9): a Sent Items message, or an internal arrival
 * (a colleague's reply-all), on the conversation — with the broker among its recipients, because
 * unrelated mail can share a conversation (V6). The function closes only `waiting` rows of that
 * mailbox and conversation received BEFORE `answered_at`.
 */
export const brokerMailAnswerSchema = z.object({
  mailbox: address,
  conversation_id: z.string().min(1).max(512),
  answered_at: isoInstant,
  by: z.enum(["owner", "colleague"]),
  /** Every To/Cc address of the answer; the function checks the waiting row's sender is among them. */
  recipients: z.array(address).max(500),
});
export type BrokerMailAnswer = z.infer<typeof brokerMailAnswerSchema>;

/** One run's draft work from `mailgw_claim_drafts` (0656): drafts to create, and 360's drafts to remove. */
export const mailGatewayDraftWorkSchema = z.object({
  create: z.array(z.object({
    draft_id: recordId(),
    mailbox: address,
    text: z.string().min(1).max(BROKER_MAIL_DRAFT_TEXT_MAX),
    internet_message_id: z.string().min(1).max(998),
    conversation_id: z.string().min(1).max(512).nullable(),
  })),
  remove: z.array(z.object({ draft_id: recordId(), mailbox: address, graph_draft_id: z.string().min(1).max(512) })),
});
export type MailGatewayDraftWork = z.infer<typeof mailGatewayDraftWorkSchema>;
/** What `mailgw_complete_draft` accepts: from `claimed`, and from `in_outlook`. */
export const MAIL_GATEWAY_DRAFT_CREATE_RESULTS = ["in_outlook", "answered_first", "person_draft_found", "not_found", "refused", "failed"] as const;
export const MAIL_GATEWAY_DRAFT_REMOVE_RESULTS = ["removed", "sent_or_gone"] as const;
export type MailGatewayDraftResult = (typeof MAIL_GATEWAY_DRAFT_CREATE_RESULTS)[number] | (typeof MAIL_GATEWAY_DRAFT_REMOVE_RESULTS)[number];

/** `mailgw_end_cycle`'s counts — the heartbeat and the measure week's daily sums (§8). */
export const mailGatewayCycleCountsSchema = z.object({
  mailboxes_read: z.number().int().nonnegative(),
  mailboxes_skipped: z.number().int().nonnegative(),
  messages_in: z.number().int().nonnegative(),
  external: z.number().int().nonnegative(),
  candidates: z.number().int().nonnegative(),
  bodies_read: z.number().int().nonnegative(),
  graph_throttled: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  // P4 (0656): what this run did with reply drafts. Kept with the rest by `mailgw_end_cycle`.
  drafts_created: z.number().int().nonnegative(),
  drafts_stood_back: z.number().int().nonnegative(),
  drafts_refused: z.number().int().nonnegative(),
  drafts_removed: z.number().int().nonnegative(),
  drafts_failed: z.number().int().nonnegative(),
  // RW-M2 (0738): repair bills — Inbox messages of a `repair_bills` mailbox looked at, files handed to the bill
  // inbox, files left out (not a file attachment, inline, not a PDF or image by its bytes, over 25 MB), and files whose
  // store timed out.
  // `mailgw_end_cycle` keeps any numeric key, so a database without these columns needs no change.
  bill_messages_read: z.number().int().nonnegative(),
  bill_files_stored: z.number().int().nonnegative(),
  bill_files_skipped: z.number().int().nonnegative(),
  // A file whose store passed the login's 15 s statement_timeout (57014). Its page ends unsaved and is read again
  // (audit M#1); from the file's third timeout 0771 answers skip, and it is counted in `bill_files_skipped` too.
  bill_files_timed_out: z.number().int().nonnegative(),
});
export type MailGatewayCycleCounts = z.infer<typeof mailGatewayCycleCountsSchema>;

/**
 * A reference token as both sides compare it (D-BMR8, exact match only in P1): upper case, with
 * everything that is not a letter or digit removed, so "PO# 12-345" and "po12345" meet. The SQL side
 * applies `upper(regexp_replace(x, '[^A-Za-z0-9]', '', 'g'))` to the load's columns, and the matrix
 * pins the two to the same answers. Shorter than 4 characters is not a reference.
 */
export function normaliseBrokerMailToken(raw: string): string | null {
  const t = raw.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  return t.length >= 4 && t.length <= 64 ? t : null;
}

/**
 * Reference-shaped tokens in free text: a run of letters, digits and `-#/` at least four long with a
 * digit in it (load numbers, POs, pickup numbers — never an ordinary word). Normalised the way the
 * database compares them, deduplicated, capped (D-BMR8).
 *
 * It lives here, not in the gateway, because two readers must apply the SAME rule: the gateway, to
 * find tokens in a subject and (with body reading on) a body; and the API's measure-week report (§8),
 * which re-reads a stored subject to tell "matched by the subject alone" from "matched only once the
 * body was read". A copy in each would be two rules that drift.
 */
export function brokerMailTokensIn(text: string | null): string[] {
  if (!text) return [];
  const out = new Set<string>();
  const add = (raw: string) => { const t = normaliseBrokerMailToken(raw); if (t && out.size < BROKER_MAIL_MAX_TOKENS) out.add(t); };
  for (const m of text.matchAll(/[A-Za-z0-9][A-Za-z0-9#\-/]{3,}/g)) if (/\d/.test(m[0])) add(m[0]);
  // "PO# 4411" reaches the run above as a bare "4411", but a load may store "PO-4411": a number
  // after one of the reference words is offered in both forms. A form that matches nothing is
  // counted as a miss, never kept (D-BMR7), so the extra token costs nothing.
  for (const m of text.matchAll(/\b(PO|PU|BOL|PRO|REF|ORDER)\s*#?\s*[:-]?\s*([A-Za-z0-9-]*\d[A-Za-z0-9-]*)/gi)) add(`${m[1]}${m[2]}`);
  return [...out];
}
