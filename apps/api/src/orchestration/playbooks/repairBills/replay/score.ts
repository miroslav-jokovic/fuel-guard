// The repair-bill read's score against the corpus's answer key (REPAIR-WORKER-PLAN RW-B1, D-RW6). Pure: `scoreReads.ts`
// reads the bills and calls the model; this compares one read with what a person typed into FleetPal from that bill.
//
// The read is anonymised with the corpus's own `makeAnonymiser` before it is compared, because the answer key holds
// pseudonyms (corpus.ts): equal values give equal pseudonyms, so equality survives. Every comparison is EXACT after a
// stated normal form — nothing here forgives a near miss, because the matcher (RW-B2) will act on the value as read:
//   · invoice number — `normalInvoiceNumber` (case, spaces, `#`, dashes), the corpus's own normal form;
//   · invoice date   — `printedDay`: the printed date as a calendar day, US month-first;
//   · total          — `moneyCents` (shared, the arithmetic's own parser) against the typed amount in cents;
//   · unit number    — trimmed and upper-cased only. A bill printing "#848" or "UNIT 848" scores a miss here on
//                      purpose: how far to normalise a printed unit number is RW-B2's ruling, made on these counts.
import { moneyCents, repairBillArithmetic, type RepairBill, type RepairBillArithmeticReason, type RepairBillArithmeticVerdict } from "@silvicom/shared";
import type { Anonymiser, RepairBillAnswer } from "./corpus.js";

export const SCORED_FIELDS = ["invoice_number", "invoice_date", "total", "unit"] as const;
export type ScoredField = (typeof SCORED_FIELDS)[number];
/** Per field: the read matched the answer, read something else, or read nothing. */
export type FieldScore = "match" | "differs" | "not_read";

export interface BillScore {
  fields: Record<ScoredField, FieldScore>;
  arithmetic: RepairBillArithmeticVerdict;
  arithmeticReason: RepairBillArithmeticReason;
  /** The one combination that must be zero before a draft is trusted: "adds up" on a total that is not the person's. */
  addsUpOnWrongTotal: boolean;
  title: string | null;
}

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const MONTH_NAMES = ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"];
/** A printed month word: its three-letter form, `SEPT`, or the whole name; null for any other word. */
const month = (w: string): number | null => {
  const i = MONTHS.indexOf(w.slice(0, 3));
  return i >= 0 && (w.length === 3 || w === "SEPT" || w === MONTH_NAMES[i]) ? i + 1 : null;
};
const pad = (n: number) => String(n).padStart(2, "0");
const day = (y: number, m: number, d: number): string | null => {
  const year = y < 100 ? 2000 + y : y;
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const t = new Date(Date.UTC(year, m - 1, d));
  return t.getUTCMonth() === m - 1 ? `${year}-${pad(m)}-${pad(d)}` : null;
};

/**
 * A printed date as a calendar day (YYYY-MM-DD), or null. US bills: `10/16/2026`, `10-16-26`, `2026-10-16`,
 * `Oct 16, 2026`, `16-Oct-2026`, `October 16 2026`. A time after the date is ignored. Month-first is the US order;
 * a day-first bill reads as a different day or null, and scores as a miss — never silently right.
 */
export function printedDay(printed: string | null | undefined): string | null {
  if (!printed) return null;
  const s = printed.trim().toUpperCase().replace(/\s+/g, " ");
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b/.exec(s);
  if (m) return day(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})\b/.exec(s);
  if (m) return day(Number(m[3]), Number(m[1]), Number(m[2]));
  m = /^([A-Z]{3,9})\.? (\d{1,2}),? (\d{4})\b/.exec(s);
  if (m) { const mo = month(m[1]!); return mo ? day(Number(m[3]), mo, Number(m[2])) : null; }
  m = /^(\d{1,2})[- ]([A-Z]{3,9})[- ,]+(\d{2}|\d{4})\b/.exec(s);
  if (m) { const mo = month(m[2]!); return mo ? day(Number(m[3]), mo, Number(m[1])) : null; }
  return null;
}

const blank = (v: string | null | undefined) => v === null || v === undefined || v.trim() === "";

export function scoreRead(read: RepairBill, answer: RepairBillAnswer, anon: Anonymiser): BillScore {
  const cmp = (printed: string | null | undefined, same: (v: string) => boolean): FieldScore =>
    blank(printed) ? "not_read" : same(printed!) ? "match" : "differs";
  const answerCents = Math.round(answer.amount * 100);
  const total = cmp(read.total, (v) => moneyCents(v) === answerCents);
  const sum = repairBillArithmetic(read);
  const arithmetic = sum.verdict;
  return {
    fields: {
      invoice_number: cmp(read.invoiceNumber, (v) => anon.invoiceNumber(v) === answer.invoice_number),
      invoice_date: cmp(read.invoiceDate, (v) => printedDay(v) === answer.invoice_date),
      total,
      unit: cmp(read.unit?.unitNumber, (v) => anon.unit(v) === answer.unit),
    },
    arithmetic,
    arithmeticReason: sum.reason,
    addsUpOnWrongTotal: arithmetic === "adds_up" && total !== "match",
    title: read.title,
  };
}

export interface ScoreSummary {
  bills: number;
  fields: Record<ScoredField, Record<FieldScore, number> & { rate: number }>;
  arithmetic: Record<RepairBillArithmeticVerdict, number>;
  arithmeticReasons: Partial<Record<RepairBillArithmeticReason, number>>;
  addsUpOnWrongTotal: number;
  /** Bills where the arithmetic adds up AND the total is the person's — the share a draft could stand on. */
  addsUpAndTotalRight: number;
}

/** Counts and per-field exact-match rates (match ÷ bills, so a field read as nothing counts against it). */
export function summarise(scores: readonly BillScore[]): ScoreSummary {
  const fields = Object.fromEntries(SCORED_FIELDS.map((f) => {
    const c = { match: 0, differs: 0, not_read: 0 };
    for (const s of scores) c[s.fields[f]] += 1;
    return [f, { ...c, rate: scores.length ? Number((c.match / scores.length).toFixed(4)) : 0 }];
  })) as ScoreSummary["fields"];
  const arithmetic = { adds_up: 0, does_not_add_up: 0, cannot_tell: 0 };
  const arithmeticReasons: Partial<Record<RepairBillArithmeticReason, number>> = {};
  for (const s of scores) {
    arithmetic[s.arithmetic] += 1;
    arithmeticReasons[s.arithmeticReason] = (arithmeticReasons[s.arithmeticReason] ?? 0) + 1;
  }
  return {
    bills: scores.length,
    fields,
    arithmetic,
    arithmeticReasons,
    addsUpOnWrongTotal: scores.filter((s) => s.addsUpOnWrongTotal).length,
    addsUpAndTotalRight: scores.filter((s) => s.arithmetic === "adds_up" && s.fields.total === "match").length,
  };
}
