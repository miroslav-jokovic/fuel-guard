import { BROKER_MAIL_BODY_MAX, type BrokerMailAnswer, type BrokerMailEnvelope, type MailGatewayCycleStart, type MailGatewayFolderRole } from "@silvicom/shared";
import { answerFrom, askKindsIn, classifyInbox, tokensIn } from "./classify.js";
import { BillPageUnfinished, readBillMessage, type BillCounts } from "./bills.js";
import type { Door } from "./door.js";
import { acceptPagingLink, graphUrl, type FolderRef } from "./graphCalls.js";
import { CursorReset, type GraphGet } from "./graphClient.js";

/**
 * One mailbox, one cycle (§7 steps 2–6).
 *
 * Folders (D-BMR6): Inbox, every folder under it, then Sent Items — never Drafts, Deleted Items or
 * Junk. Only `created` changes are asked for, so filing or deleting a message changes nothing here.
 *
 * Order, per page: record the envelopes → close the threads this page's answers prove → save the
 * cursor. A crash therefore re-reads a page (the record is idempotent) instead of skipping one. After
 * the last folder, every answer seen this cycle is applied once more: an answer can arrive on an
 * earlier page than the message it answers, and the second pass catches it.
 *
 * Sent Items is read only when every Inbox folder reached the end of its changes this cycle, and
 * only then is the mailbox "checked" — the stamp 360's text door trusts (D-BMR10). A mailbox that ran
 * out of time is simply read further next minute.
 *
 * Purposes (0738, D-RW22/23): everything above is the `broker_mail` reading. A `repair_bills` mailbox's
 * Inbox messages also go through `readBillMessage` (bills.ts) — Inbox itself only, never its subfolders or
 * Sent Items, because a bill is what ARRIVES. A mailbox read only for bills therefore reads one folder, and
 * records no envelope and closes no thread: it is nobody's broker mail. Both purposes share the Inbox's one
 * cursor, so the page is read once and saved once, after both have finished with it.
 */

export const FIRST_READ_DAYS = 7;

/**
 * The sender's own words: the text above the quoted history, capped (D-BMW4). Outlook, Gmail and most
 * broker systems quote the thread below a separator. Everything from the first separator on is the earlier
 * thread, which the page does not need and which can hold other people's mail. Lines starting with ">" are
 * quoted too. Null when nothing is left.
 */
const QUOTE_START = [
  /^-{2,}\s*Original Message\s*-{2,}/i,
  /^_{8,}\s*$/,
  /^On .{4,200}wrote:\s*$/i,
  /^From:\s.+$/i,
];
export function ownWords(body: string | null): string | null {
  if (!body) return null;
  const kept: string[] = [];
  for (const line of body.replace(/\r\n?/g, "\n").split("\n")) {
    if (QUOTE_START.some((re) => re.test(line.trim()))) break;
    if (line.trimStart().startsWith(">")) continue;
    kept.push(line.trimEnd());
  }
  const text = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return text ? text.slice(0, BROKER_MAIL_BODY_MAX) : null;
}
const MAX_FOLDERS = 100;

export interface MailboxCounts extends BillCounts {
  messages_in: number; external: number; candidates: number; bodies_read: number; cursor_resets: number;
}

export interface MailboxDeps {
  door: Door;
  graph: GraphGet;
  cycle: string;
  start: MailGatewayCycleStart;
  allowed: ReadonlySet<string>;
  /** The cycle's mailboxes listed for `broker_mail`, and for `repair_bills` (shape 9's only door). */
  brokerMailboxes: ReadonlySet<string>;
  billMailboxes: ReadonlySet<string>;
  now: () => Date;
  /** Epoch ms after which no new page is started. */
  deadline: number;
}

type Folder = { ref: FolderRef; folderId: string; role: MailGatewayFolderRole };

async function inboxFolders(mailbox: string, d: MailboxDeps): Promise<Folder[]> {
  const inboxId = await d.graph.inboxId(graphUrl({ shape: "inbox_probe", mailbox }, d.allowed));
  const parents = new Map<string, string | null>();
  let url: string | null = graphUrl({ shape: "folder_delta", mailbox }, d.allowed);
  while (url && parents.size < 1000) {
    const page = await d.graph.page(url);
    for (const f of page.value) if (typeof f.id === "string") parents.set(f.id, typeof f.parentFolderId === "string" ? f.parentFolderId : null);
    url = page.nextLink ? acceptPagingLink(page.nextLink, { mailbox, shape: "folder_delta" }, d.allowed) : null;
  }
  const under = (id: string): boolean => {
    for (let p = parents.get(id), hops = 0; p && hops < 20; p = parents.get(p), hops++) if (p === inboxId) return true;
    return false;
  };
  const children = [...parents.keys()].filter(under).slice(0, MAX_FOLDERS);
  return [
    { ref: { kind: "inbox" }, folderId: "inbox", role: "inbox" },
    ...children.map((id): Folder => ({ ref: { kind: "id", id }, folderId: id, role: "inbox_child" })),
  ];
}

/** Reads one folder to the end of its changes, or until the deadline. Returns whether it reached the end. */
async function readFolder(mailbox: string, folder: Folder, d: MailboxDeps, out: { answers: BrokerMailAnswer[]; counts: MailboxCounts }): Promise<boolean> {
  const saved = d.start.cursors.find((c) => c.mailbox === mailbox && c.folder_id === folder.folderId);
  const since = new Date(d.now().getTime() - FIRST_READ_DAYS * 86_400_000).toISOString();
  let url: string | null = saved
    ? acceptPagingLink(saved.delta_link, { mailbox, shape: "message_delta" }, d.allowed)
    : graphUrl({ shape: "message_delta", mailbox, folder: folder.ref, receivedSince: since }, d.allowed);
  const known = new Set(d.start.known_sender_domains);
  const broker = d.brokerMailboxes.has(mailbox);
  const bills = folder.role === "inbox" && d.billMailboxes.has(mailbox);
  try {
    while (url) {
      if (d.now().getTime() > d.deadline) return false;
      const page = await d.graph.page(url);
      const envelopes: BrokerMailEnvelope[] = [];
      const answers: BrokerMailAnswer[] = [];
      for (const msg of page.value) {
        out.counts.messages_in++;
        if (bills) await readBillMessage(mailbox, msg, { door: d.door, graph: d.graph, cycle: d.cycle, allowed: d.allowed, billMailboxes: d.billMailboxes, now: d.now, deadline: d.deadline }, out.counts);
        if (!broker) continue;
        if (folder.role === "sent") {
          const a = answerFrom(msg, { mailbox, folder: "sent" });
          if (a) answers.push(a);
          continue;
        }
        const v = classifyInbox(msg, { mailbox, mailDomains: d.start.mail_domains, knownSenderDomains: known });
        if (!v) continue;
        if (!v.external) {
          const a = answerFrom(msg, { mailbox, folder: "inbox" });
          if (a) answers.push(a);
          continue;
        }
        out.counts.external++;
        let bodyWasRead = false;
        let tokens = v.envelope.tokens;
        let body: string | null = null;
        if (v.candidate) out.counts.candidates++;
        // D-BMW4 (owner ruling R3, 2026-12-09, replacing D-BMR6's candidates-only rule): every external
        // message's text is read. The database keeps it only for mail about one of our loads, for 7 days.
        if (d.start.body_reading && v.graphId) {
          body = await d.graph.body(graphUrl({ shape: "message_body", mailbox, messageId: v.graphId }, d.allowed, { bodyReading: true }));
          tokens = [...new Set([...tokens, ...tokensIn(body)])].slice(0, 50);
          bodyWasRead = true;
          out.counts.bodies_read++;
        }
        // Only a broker email has a question worth a draft; the word rules never run on anything else.
        const ask_kinds = v.candidate ? askKindsIn(v.envelope.subject, body) : [];
        envelopes.push({ ...v.envelope, tokens, body_was_read: bodyWasRead, ask_kinds, body_text: ownWords(body) });
      }
      if (broker) await d.door.recordMessages(d.cycle, envelopes);
      if (answers.length) await d.door.markThreads(d.cycle, answers, []);
      out.answers.push(...answers);
      const next = page.nextLink ?? page.deltaLink;
      if (next) await d.door.saveCursor(d.cycle, mailbox, folder.folderId, folder.role, acceptPagingLink(next, { mailbox, shape: "message_delta" }, d.allowed));
      url = page.nextLink ? acceptPagingLink(page.nextLink, { mailbox, shape: "message_delta" }, d.allowed) : null;
    }
    return true;
  } catch (e) {
    // A bill file of this page was not stored (bills.ts): leave the cursor where it was, so the page is read again.
    if (e instanceof BillPageUnfinished) return false;
    if (!(e instanceof CursorReset)) throw e;
    // Graph forgot the position (an old or reset link): forget ours too and start again next minute.
    await d.door.saveCursor(d.cycle, mailbox, folder.folderId, folder.role, null);
    out.counts.cursor_resets++;
    return false;
  }
}

/** Reads the mailbox; resolves true when it was read to the end (the "checked" stamp is then earned). */
export async function readMailbox(mailbox: string, d: MailboxDeps, counts: MailboxCounts): Promise<boolean> {
  const out = { answers: [] as BrokerMailAnswer[], counts };
  if (!d.brokerMailboxes.has(mailbox)) return readFolder(mailbox, { ref: { kind: "inbox" }, folderId: "inbox", role: "inbox" }, d, out);
  let complete = true;
  for (const folder of await inboxFolders(mailbox, d)) {
    if (!(await readFolder(mailbox, folder, d, out))) complete = false;
  }
  if (complete) complete = await readFolder(mailbox, { ref: { kind: "sentitems" }, folderId: "sentitems", role: "sent" }, d, out);
  await d.door.markThreads(d.cycle, out.answers, complete ? [mailbox] : []);
  return complete;
}
