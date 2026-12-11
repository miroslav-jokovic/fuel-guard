import {
  mailGatewayCycleStartSchema,
  type BrokerMailAnswer,
  type BrokerMailEnvelope,
  type MailGatewayCycleCounts,
  type MailGatewayCycleStart,
  type MailGatewayDraftResult,
  type MailGatewayDraftWork,
  mailGatewayDraftWorkSchema,
  type MailGatewayFolderRole,
  type MailGatewayProbeKind,
  type MailGatewayProbeResult,
} from "@silvicom/shared";

/**
 * The gateway's whole database surface: the nine `mailgw_*` functions — six from migration 0643, the
 * two draft functions from 0656, the bill door from 0738 — and nothing else (D-BMR3). The login cannot touch a table, so there is no query here that names one — and no
 * function takes an org, so neither does anything below.
 *
 * `runCycle` depends on the `Door` interface, so its tests run against an in-memory fake; `pgDoor`
 * is the real one, over `postgres` in the Supabase pooler's transaction mode (`prepare: false`, D-BMR2).
 */
export interface Door {
  begin(commit: string): Promise<MailGatewayCycleStart>;
  saveCursor(cycle: string, mailbox: string, folderId: string, role: MailGatewayFolderRole, deltaLink: string | null): Promise<void>;
  recordMessages(cycle: string, envelopes: BrokerMailEnvelope[]): Promise<number>;
  markThreads(cycle: string, answers: BrokerMailAnswer[], checkedMailboxes: string[]): Promise<number>;
  recordProbe(cycle: string, kind: MailGatewayProbeKind, mailbox: string, result: MailGatewayProbeResult): Promise<boolean>;
  end(cycle: string, counts: MailGatewayCycleCounts, states: { mailbox: string; state: "not_connected" | "over_quota" }[]): Promise<void>;
  /** P4 (0656): this run's drafts to create and to remove. */
  claimDrafts(cycle: string): Promise<MailGatewayDraftWork>;
  completeDraft(cycle: string, draftId: string, result: MailGatewayDraftResult, graphDraftId: string | null): Promise<void>;
  /**
   * RW-M2 (0738): one repair bill's file into `mail_attachment_inbox`. The database computes the SHA-256 and
   * answers whether the row is new — the same file of the same message twice stores once. Throws
   * `AttachmentRefused` when the table's CHECKs refuse it (type or size), so one bad file never stalls a page.
   */
  recordAttachment(cycle: string, file: BillFile): Promise<{ sha256: string; stored: boolean }>;
  /**
   * 0771 (lane M, MAIN Q2): one timed-out store of a bill file, keyed by Graph's attachment id. The database counts
   * it and answers `skip: true` from the third timeout of the same file on (the count lives there, stated once), so
   * a file that can never be stored stops holding its mailbox's page. A skipped file is listed on Mail reading.
   */
  noteAttachmentSkip(cycle: string, file: SkippedBillFile): Promise<{ timeouts: number; skip: boolean }>;
}

export type SkippedBillFile = { mailbox: string; internetMessageId: string; attachmentId: string; receivedAt: string; fileName: string | null };

export type BillFile = {
  mailbox: string; internetMessageId: string; receivedAt: string; fileName: string | null; contentType: string; bytes: Uint8Array;
};

/** 57014: the store passed the login's 15 s statement_timeout (0643). The page is read again, until 0771 says skip. */
export class AttachmentTimedOut extends Error {
  constructor() { super("attachment store timed out"); this.name = "AttachmentTimedOut"; }
}

/** 23514: `mail_attachment_inbox`'s CHECKs refused the file. A file's verdict, not the run's. */
export class AttachmentRefused extends Error {
  constructor() { super("attachment refused by the bill inbox"); this.name = "AttachmentRefused"; }
}

/**
 * The schema is not there yet: on staging the code can arrive minutes before its migration (F10),
 * and an unseeded database has no config row. Both end the run quietly (D-BMR3).
 */
export class DoorNotReady extends Error {
  constructor(readonly code: string) { super(`database door not ready (${code})`); this.name = "DoorNotReady"; }
}

/** Postgres error codes that mean "not ready", not "broken": undefined_function, no config row. */
const NOT_READY = new Set(["42883", "P0002"]);

/** The slice of `postgres`'s tagged-template client this file uses — so a test can hand in a fake. */
export type Sql = <T = Record<string, unknown>>(strings: TemplateStringsArray, ...values: unknown[]) => Promise<T[]>;
export type SqlJson = (value: unknown) => unknown;

export function pgDoor(sql: Sql, json: SqlJson): Door {
  async function call<T>(run: () => Promise<T>): Promise<T> {
    try { return await run(); } catch (e) {
      const code = (e as { code?: string }).code;
      if (code && NOT_READY.has(code)) throw new DoorNotReady(code);
      if (code === "23514") throw new AttachmentRefused();
      if (code === "57014") throw new AttachmentTimedOut();
      throw e;
    }
  }
  return {
    begin: (commit) => call(async () => {
      const [row] = await sql<{ r: unknown }>`select mailgw_begin_cycle(${commit}) as r`;
      return mailGatewayCycleStartSchema.parse(row?.r);
    }),
    saveCursor: (cycle, mailbox, folderId, role, deltaLink) => call(async () => {
      await sql`select mailgw_save_cursor(${cycle}, ${mailbox}, ${folderId}, ${role}, ${deltaLink})`;
    }),
    recordMessages: (cycle, envelopes) => call(async () => {
      if (envelopes.length === 0) return 0;
      const [row] = await sql<{ n: number }>`select mailgw_record_messages(${cycle}, ${json(envelopes)}) as n`;
      return Number(row?.n ?? 0);
    }),
    markThreads: (cycle, answers, checked) => call(async () => {
      const [row] = await sql<{ n: number }>`select mailgw_mark_threads(${cycle}, ${json(answers)}, ${checked}) as n`;
      return Number(row?.n ?? 0);
    }),
    recordProbe: (cycle, kind, mailbox, result) => call(async () => {
      const [row] = await sql<{ ok: boolean }>`select mailgw_record_probe(${cycle}, ${kind}, ${mailbox}, ${result}) as ok`;
      return row?.ok === true;
    }),
    end: (cycle, counts, states) => call(async () => {
      await sql`select mailgw_end_cycle(${cycle}, ${json(counts)}, ${json(states)})`;
    }),
    claimDrafts: (cycle) => call(async () => {
      const [row] = await sql<{ w: unknown }>`select mailgw_claim_drafts(${cycle}) as w`;
      return mailGatewayDraftWorkSchema.parse(row?.w);
    }),
    completeDraft: (cycle, draftId, result, graphDraftId) => call(async () => {
      await sql`select mailgw_complete_draft(${cycle}, ${draftId}, ${result}, ${graphDraftId})`;
    }),
    recordAttachment: (cycle, f) => call(async () => {
      // A Buffer is sent as bytea by `postgres`; one file per call keeps each statement inside the login's 15 s.
      const [row] = await sql<{ r: { sha256: string; stored: boolean } }>`select mailgw_record_attachment(${cycle}, ${f.mailbox}, ${f.internetMessageId}, ${f.receivedAt}, ${f.fileName}, ${f.contentType}, ${Buffer.from(f.bytes.buffer, f.bytes.byteOffset, f.bytes.byteLength)}) as r`;
      if (!row) throw new Error("mailgw_record_attachment returned no row");
      return { sha256: row.r.sha256, stored: row.r.stored === true };
    }),
    noteAttachmentSkip: (cycle, f) => call(async () => {
      const [row] = await sql<{ r: { timeouts: number; skip: boolean } }>`select mailgw_note_attachment_skip(${cycle}, ${f.mailbox}, ${f.internetMessageId}, ${f.attachmentId}, ${f.receivedAt}, ${f.fileName}) as r`;
      if (!row) throw new Error("mailgw_note_attachment_skip returned no row");
      return { timeouts: Number(row.r.timeouts), skip: row.r.skip === true };
    }),
  };
}
